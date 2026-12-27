import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { preciseReadback } from '../../../../examples/enterprise-reading/readback.mjs';
import { bindingAcceptance } from './cases.mjs';

export async function publishBinding({ app, w, git, formal, base, load, exchange }) {
  const api = await load(w, 'api/access');
  const { assemble: verifyFragments } = await load(w, 'access/fragments');
  const { parsePage } = await load(w, 'knowledge/format');
  const { projectionFile } = await load(w, 'shared/projection-events');
  const precise = join(base, 'managed-exact');
  const stableRule = formal.ruleId.replace(/@\d+$/, '');
  mkdirSync(precise);
  mkdirSync(exchange);
  const ledger = app.publicationLedger(w);

  function audience(id, name) {
    const catalog = new Map();
    const posted = new Map();
    const file = snapshot => join(precise, snapshot + '.json');
    const fetch = page => posted.get(page.digest) ?? [];
    let fault;
    const readback = preciseReadback({ file, catalog, fetch, assemble: verifyFragments,
      open(paths) {
        const intact = api.openProjectionFiles(paths);
        let incomplete;
        return request => {
          if (fault !== 'load') return intact(request);
          if (!incomplete) {
            const loaded = JSON.parse(readFileSync(paths[0], 'utf8'));
            const events = loaded.events.filter(event => event.kind !== 'edge' ||
              event.value.edge.relation !== 'uses' || event.value.edge.from !== formal.ids.open);
            const damaged = paths[0] + '.omitted';
            writeFileSync(damaged, JSON.stringify(projectionFile(loaded.view, events)));
            incomplete = api.openProjectionFiles([damaged]);
          }
          return incomplete(request);
        };
      },
      read(request, query) {
        const response = query(request);
        if (fault !== 'read' || !response) return response;
        return { ...response, events: response.events.map(event => {
          if (event.kind !== 'rule' || event.value.id !== stableRule) return event;
          const { clause } = event.value.data;
          return { ...event, value: { ...event.value, data: { ...event.value.data,
            clause: { ...clause, effect: { ...clause.effect, sends: [] } } } } };
        }) };
      },
      project({ view, withdrawn }) {
        return app.projectPublished(view, { namespace: 'public-binding', lineage: id, semanticVersion: 'kb.reading/1',
          knownAt: bindingAcceptance.date + 'T00:00:00.000Z', policy: name }, (id, commit) => {
          const path = 'kb/' + id + '.md';
          const content = git('show', commit + ':' + path) + '\n';
          return { ...parsePage(path, content), content, visible: true, origin: { namespace: 'public-binding',
            revision: commit, path, blob: git('rev-parse', commit + ':' + path) } };
        }, [], withdrawn);
      },
    });
    const matches = request => request.target === id && request.audience === name;
    const target = { id, audience: name, mode: 'copy', authorize: matches, authorizeRead: matches, fetch, search: () => [],
      send(delivery) {
        for (const [key, pieces] of Map.groupBy(delivery.pieces, row => row.digest)) posted.set(key, pieces);
        return { id: delivery.id, status: 'accepted' };
      }, ...readback };
    const publication = { ledger, target: key => key === id ? target : undefined };
    const run = app.assemble(w, { version: 'v31-acceptance-publisher', publication });
    const bind = () => app.bindPublished(publication, id, { tenant: 'public-trial', reader: name }, pin => catalog.get(pin.snapshot)?.view);
    return { id, name, catalog, file, publication, bind, run, fault: where => { fault = where; } };
  }

  const views = [audience('binding-design', 'designers'), audience('binding-receive', 'receivers')];
  function publish(view) {
    const sent = view.run(['publish', '--target', view.id, '--revision', formal.approved]);
    assert.ok(sent.manifest && sent.groups.length, JSON.stringify(sent));
    const verify = () => view.run(['verify', '--target', view.id, '--manifest', sent.manifest]);
    assert.equal(view.bind(), undefined);
    return { sent, verify };
  }
  function activate(view, { sent, verify }) {
    const verified = verify();
    assert.equal(verified.result, 'verified', JSON.stringify(verified));
    assert.ok(verified.groups.every(row => row.observation.exact === 'visible'));
    assert.equal(view.bind(), undefined);
    for (const { group } of sent.groups) app.activate(view.publication, view.id, sent.manifest, group);
    const binding = view.bind();
    const checked = ledger.read(JSON.stringify([view.id, view.name]), { activatedReadbacks: true })
      .activatedReadbacks.find(row => row.snapshot === binding.current);
    assert.equal(checked.observation.projectionDigest, view.catalog.get(binding.current).digest);
    return binding;
  }

  const design = publish(views[0]);
  const receive = publish(views[1]);
  views[0].fault('load');
  const missingLoad = design.verify();
  assert.ok(missingLoad.groups.some(row => !row.checked));
  views[0].fault('read');
  const fault = design.verify();
  assert.ok(fault.groups.some(row => !row.checked));
  assert.ok([...views[0].catalog.values()].some(projection => projection.events.some(event =>
    event.kind === 'rule' && event.value.id === stableRule && event.value.data.clause.effect.sends.includes('grant.requested.v1'))));
  const recipient = activate(views[1], receive);
  assert.equal(views[0].bind(), undefined);
  views[0].fault(undefined);
  const designer = activate(views[0], design);
  assert.notEqual(designer.current, recipient.current);

  // The read subprocess gets only the actually authorized current bindings and current projection files.
  for (const [index, binding] of [designer, recipient].entries()) {
    assert.equal(binding.views.length, 1);
    const name = binding.current + '.json';
    copyFileSync(views[index].file(binding.current), join(exchange, name));
    writeFileSync(join(exchange, views[index].name + '.json'), JSON.stringify({ key: '20'.repeat(32), files: [name], reader: binding }));
  }
  return { designer: designer.current, recipient: recipient.current, precise, loadFault: missingLoad.result, exactFault: fault.result };
}
