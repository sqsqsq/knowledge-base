import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { preciseReadback } from '../../../examples/enterprise-reading/readback.mjs';
import { integrationVersion, load } from './workspace.mjs';

export async function publish(sandbox, revision, audience) {
  const { w, root, git } = sandbox;
  const dir = join(root, 'M-' + audience);
  mkdirSync(dir);
  const workspace = await load(w, 'api/workspace');
  const access = await load(w, 'api/access');
  const { assemble } = await load(w, 'access/fragments');
  const { parsePage } = await load(w, 'knowledge/format');
  const id = `test-${audience}`;
  const catalog = new Map();
  const accepted = new Map();
  const file = snapshot => join(dir, snapshot + '.json');
  const fetch = page => accepted.get(page.digest) ?? [];
  const adapter = preciseReadback({ file, catalog, fetch, assemble, open: access.openProjectionFiles,
    project({ view, withdrawn }) {
      return workspace.projectPublished(view, { namespace: 'fixture', lineage: id, semanticVersion: 'kb.reading/1',
        knownAt: '2026-12-05T00:00:00.000Z', policy: audience }, (record, commit) => {
        const path = `kb/${record}.md`;
        const content = git('show', `${commit}:${path}`) + '\n';
        return { ...parsePage(path, content), content, visible: true,
          origin: { namespace: 'fixture', revision: commit, path, blob: git('rev-parse', `${commit}:${path}`) } };
      }, [], withdrawn);
    },
  });
  const authorize = request => request.target === id && request.audience === audience;
  const target = { id, audience, mode: 'copy', authorize, authorizeRead: authorize, fetch, search: () => [], ...adapter,
    send(delivery) {
      for (const [key, pieces] of Map.groupBy(delivery.pieces, row => row.digest)) accepted.set(key, pieces);
      return { id: delivery.id, status: 'accepted' };
    },
  };
  const port = { ledger: workspace.publicationLedger(w), target: name => name === id ? target : undefined };
  const run = workspace.assemble(w, { version: integrationVersion, publication: port });
  const bind = () => workspace.bindPublished(port, id, { tenant: 'fixture', reader: audience }, pin => catalog.get(pin.snapshot)?.view);
  const sent = run(['publish', '--target', id, '--revision', revision]);
  assert.ok(sent.manifest && sent.groups.length, JSON.stringify(sent));
  assert.equal(bind(), undefined, 'transport acceptance cannot be read as an active view');
  const verified = run(['verify', '--target', id, '--manifest', sent.manifest]);
  assert.equal(verified.result, 'verified', JSON.stringify(verified));
  assert.ok(verified.groups.every(row => row.observation.exact === 'visible'));
  assert.equal(bind(), undefined);
  for (const { group } of sent.groups) workspace.activate(port, id, sent.manifest, group);
  const reader = bind();
  assert.equal(reader.views.length, 1);
  assert.deepEqual(reader.views[0].revisions, [revision]);
  assert.equal(reader.views[0].exact, 'verified');
  return {
    snapshot: reader.current,
    deliver(exchange) {
      const name = `${audience}.json`;
      const projection = reader.current + '.json';
      copyFileSync(file(reader.current), join(exchange, projection));
      writeFileSync(join(exchange, name), JSON.stringify({ key: '20'.repeat(32), files: [projection], reader }));
      return name;
    },
  };
}
