import assert from 'node:assert/strict';
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { author, integrationVersion, json, launch, manage, mergePatch, unpackProducts } from './fixtures/v32/workspace.mjs';

const sourceId = 'material';

function sources(sandbox, input) {
  const files = Object.fromEntries(Object.entries(input).map(([name, text]) => {
    const path = join(sandbox.root, name);
    writeFileSync(path, text + '\n');
    return [name, path];
  }));
  return sandbox.source(sourceId, files);
}

function build(run, goal) {
  const start = run(['build', '--source', sourceId, '--goal-file', '-'], goal);
  const { task } = start;
  const item = start.next?.item;
  assert.ok(task && item, JSON.stringify(start));
  const read = (path, lines, code = 0, source = sourceId) => run(['read', task, '--item', item, '--source', source,
    '--path', path, ...(lines ? ['--lines', lines] : [])], undefined, code);
  const checkArgs = ['try-read', task, '--check'];
  const focus = (ref, code = 0) => run([...checkArgs, '--evidence', ref], undefined, code);
  const full = body => run([...checkArgs, '--request-file', '-'], body);
  return { task, item, read, checkArgs, focus, full, ...author(run, task) };
}

function feedback(run, task, check) {
  assert.equal(check?.v, 'kb.use-check/1');
  const items = new Map(check.items?.map(row => [row.id, row]));
  const actions = [];
  for (const action of check.next ?? []) for (const id of action.items) {
    if (actions.includes(id)) continue;
    actions.push(id);
    const location = action.locate?.find(row => row.id === id);
    if (location) {
      const response = run(['try-read', task, '--check', '--section', location.section, '--cursor', location.cursor,
        '--request-file', '-'], { at: check.at });
      const item = Object.fromEntries(response.review.records.map(({ key, value }) => [key, value]));
      assert.equal(item.id, id);
      items.set(id, item);
    }
    assert.ok(items.has(id), 'each advertised action has a visible item or an exact locator');
  }
  return { items, actions: actions.map(id => items.get(id)) };
}

function primaryEffect(run, task, check, read) {
  const { actions } = feedback(run, task, check);
  const probe = actions.find(row => row.probe?.direction === 'effect' && row.probe.sites.length > 1)?.probe;
  assert.ok(probe, JSON.stringify(actions));
  assert.equal(probe.sites[0].path, read.current.at.path, JSON.stringify(probe.sites));
  assert.equal(probe.sites[0].version, read.version);
  return probe;
}

function visibleClaims(result, revision) {
  const clauses = [...result.findings.flatMap(row => row.rule?.text ? [row.rule] : []),
    ...result.materials.flatMap(row => row.record?.claims ?? [])];
  return new Set(clauses.filter(row => row.evidence?.some(ref => ref.startsWith(revision + '/'))).map(row => row.text));
}

test('v3.6 archives focus discovery on a chosen original and carry the correction to the independent read package', async t => {
  const products = unpackProducts(t);

  await t.test('select either actual starting point and repair the incomplete draft', async () => {
    const sandbox = products.sandbox('proofing');
    const { run, w, k } = sandbox;
    const workspaceRelease = json(join(w, 'kit/version.json'));
    const accessRelease = json(join(products.access, 'release.json'));
    const manifest = json(new URL('../package.json', import.meta.url));
    assert.equal(workspaceRelease.version, manifest.version);
    assert.equal(accessRelease.version, workspaceRelease.version);
    assert.deepEqual(accessRelease.source, workspaceRelease.source);
    const source = sources(sandbox, {
      'dispatch.mjs': `import { take } from './pool.mjs';
// 校样移交
export function accept(job, choices) {
  const selected = take(choices);
  if (!selected) return null;
  job.line = selected.code;
  return job;
}`,
      'pool.mjs': `export function take(choices) {
  const ready = choices.filter(queue => queue.open && !queue.retired);
  return ready.length ? ready[0] : null;
}`,
      'preview.mjs': `import { choose } from './palette.mjs';
export function preview(view, palettes) {
  const theme = choose(palettes);
  if (!theme) return null;
  if (view.print) view.printColor = theme.dark;
  else view.screenColor = theme.light;
  return view;
}`,
      'palette.mjs': `export function choose(palettes) {
  return palettes.find(theme => theme.active && !theme.mirror) ?? null;
}`,
    });
    sandbox.init([source]);
    const goal = '校样移交时何时会写入工序号？';
    const officialRequest = { v: 1, op: 'context', target: sandbox.label, requestId: 'official', question: goal };
    const emptyK = sandbox.git('rev-parse', 'HEAD');
    assert.equal(run(['ask', '--request-file', '-'], officialRequest).status, 'no_match');

    const { task, item, read, checkArgs, focus, full, form, write, trial } = build(run, goal);
    const entry = read('dispatch.mjs', '2-7');
    const distractor = read('preview.mjs', '2-7');
    assert.ok(entry.evidence && distractor.evidence);
    assert.match(entry.content, /if \(!selected\) return null/);
    assert.ok(entry.useCheck?.next.some(action => action.reason.includes(`--check --evidence ${entry.evidence}`)));
    const firstFocus = focus(entry.evidence).useCheck;
    const initial = primaryEffect(run, task, firstFocus, entry);
    const otherFocus = focus(distractor.evidence).useCheck;
    const unrelated = primaryEffect(run, task, otherFocus, distractor);
    assert.ok(unrelated.sites.some(site => !initial.sites.some(previous => previous.path === site.path)));
    primaryEffect(run, task, focus(entry.evidence).useCheck, entry);

    const explicit = { requestId: 'full-source-selection', at: otherFocus.at, sources: [distractor.evidence] };
    const selected = full(explicit).useCheck;
    primaryEffect(run, task, selected, distractor);
    assert.equal(focus(entry.evidence).result, 'ok');
    assert.deepEqual(full(explicit).useCheck, selected);

    const args = [...checkArgs, '--evidence', entry.evidence];
    for (const invalid of [args.filter(arg => arg !== '--check'), [...args, '--request-file', '-'],
      [...args, '--section', '/items'], [...args, '--cursor', 'prior-page'], [...args, '--page-size', '1'],
      [...args, '--evidence', distractor.evidence]]) {
      assert.equal(run(invalid, undefined, 2).result, 'invalid_arguments');
    }
    await assert.rejects((await manage(sandbox)).run(args), /Invalid trial request or author check/);
    const different = build(run, '校样移交另一次核对');
    assert.equal(different.focus(entry.evidence, 3).result, 'out_of_scope');
    assert.equal(focus('dispatch.mjs', 3).result, 'out_of_scope');
    const interim = feedback(run, task, firstFocus).actions.find(row => row.probe?.direction === 'effect');
    assert.equal(focus(interim.id, 3).result, 'out_of_scope');

    const ordinary = '校样移交取得可用工序后写入工序号。';
    const corrected = '校样移交只选择开放且未停用的工序，只有停用工序时返回空结果，不写入工序号。';
    const first = write(form('first-draft', [
      ['proofing', 'object', { item, name: '校样移交', type: 'Capability', anchor: '校样移交', basis: entry.evidence }],
      ['ordinary', 'claim', { item, target: '@proofing', kind: 'observation', text: ordinary, basis: entry.evidence }],
    ]));
    const target = first.items.find(row => row.id === 'proofing' && row.status === 'saved')?.ref;
    assert.ok(target && first.items.some(row => row.id === 'ordinary' && row.status === 'saved'));
    assert.equal(first.useCheck?.subject, 'candidate');
    const proof = primaryEffect(run, task, first.useCheck, entry);

    const question = { id: 'original', question: goal, role: '校样处理者', purpose: 'impact' };
    const ask = (requestId, questions = [question]) => trial({ op: 'ask', requestId, questions });
    const before = ask('before-correction');
    assert.deepEqual(visibleClaims(before.results[0], before.revision), new Set([ordinary]));
    // The test plays the author. Target paths and ranges come only from feedback on the actual first write.
    const targets = new Map(proof.sites.filter(site => site.path !== entry.current.at.path)
      .map(site => [[site.source, site.path, site.lines].join('\0'), site]));
    const originals = [...targets.values()].map(site => {
      assert.ok(site.lines && site.version && site.snapshot, JSON.stringify(site));
      const actual = read(site.path, site.lines, 0, site.source);
      assert.ok(actual.evidence && actual.content);
      for (const field of ['source', 'path', 'lines', 'snapshot', 'version', 'digest']) {
        if (site[field] !== undefined) assert.equal(actual.current.at[field], site[field], field);
      }
      return actual;
    });
    const terms = originals.map(row => row.content).join('\n');
    assert.match(terms, /queue.open && !queue.retired/);
    assert.match(terms, /ready.length \? ready\[0\] : null/);

    const updated = write(form('add-retirement-condition', [['retirement', 'claim', { item, target, kind: 'implementation',
      text: corrected, basis: [...originals.map(row => row.evidence), entry.evidence] }]]));
    assert.ok(updated.items.some(row => row.id === 'retirement' && row.status === 'saved'), JSON.stringify(updated.items));
    const after = ask('after-correction', [question,
      { ...question, id: 'retired', question: '校样移交只有开放但停用的工序时会写入工序号吗？' },
      { ...question, id: 'available', question: '校样移交选择到未停用的可用工序时会写入工序号吗？' },
    ]);
    assert.notEqual(after.revision, before.revision);
    const readback = new Map(after.results.map(row => [row.questionId, visibleClaims(row, after.revision)]));
    assert.deepEqual(readback.get(question.id), new Set([ordinary, corrected]));
    assert.ok(readback.get('retired')?.has(corrected));
    assert.ok(readback.get('available')?.has(ordinary));

    const prepared = run(['prepare', task]);
    assert.equal(prepared.result, 'prepared');
    assert.equal(prepared.useCheck?.subject, 'prepared');
    const page = prepared.changes.added.find(row => row.after.name === '校样移交');
    assert.ok(prepared.preparation.eligible.includes(page?.id));
    assert.deepEqual(new Set(page.after.claims.map(({ text }) => text)), new Set([ordinary, corrected]));
    const sourcePages = originals.map(original => prepared.changes.added.find(({ after }) =>
      after.type === 'Evidence' && after.version === original.version && after.digest === original.digest)?.after);
    assert.ok(sourcePages.every(row => row?.location));
    assert.equal(sandbox.git('rev-parse', 'HEAD'), emptyK);
    const adopted = await mergePatch(sandbox, task, prepared);
    assert.notEqual(adopted, emptyK);
    const official = run(['ask', '--request-file', '-'], officialRequest);
    assert.equal(official.snapshot, adopted);

    renameSync(w, join(sandbox.root, 'closed-workspace'));
    renameSync(source.root, join(sandbox.root, 'closed-sources'));
    writeFileSync(join(products.access, 'kb.targets.json'), JSON.stringify({ format: 1,
      targets: [{ id: sandbox.label, root: k, ref: 'refs/heads/main' }] }));
    const receive = (snapshot, question = goal) => launch(products.base, join(products.access, 'kb-access.cmd'), [],
      JSON.stringify({ ...officialRequest, snapshot, question }));
    const recipient = receive(adopted);
    assert.equal(recipient.code, 0);
    assert.equal(recipient.body.snapshot, adopted);
    assert.deepEqual(recipient.body.items, official.items);
    const delivered = recipient.body.items.find(row => row.object === page.id);
    for (const clause of [ordinary, corrected]) assert.ok(delivered?.content.includes(clause));
    for (const row of sourcePages) assert.ok(delivered.evidence.some(found => found.ref === adopted + '/' + row.id &&
      found.locator === row.location && found.supports === corrected));
    const neighbor = receive(adopted, '校样移交选择到可用工序时会写入工序号吗？');
    assert.equal(neighbor.code, 0);
    assert.equal(neighbor.body.snapshot, adopted);
    assert.ok(neighbor.body.items.some(row => row.object === page.id && row.content.includes(ordinary)));
    const historical = receive(emptyK);
    assert.equal(historical.code, 0);
    assert.equal(historical.body.snapshot, emptyK);
    assert.equal(historical.body.status, 'no_match');
  });

  await t.test('an authorized document span can be focused, while an ungranted annex and stale reference cannot', () => {
    const sandbox = products.sandbox('microfilm');
    const { run, k, w } = sandbox;
    const policy = '停电时先登记待发，恢复电源并核对柜号后方可发片，例外见[核对时限](time.tsv)。';
    const source = sources(sandbox, {
      'manual.md': '# 缩微片发放\n\n' + policy,
      'time.tsv': '情形\t限制\n跨班停电\t须在复电后由先前登记人复核',
      'draft.md': '# 缩微片发放征询稿\n\n可不核对柜号。尚未生效。',
    });
    writeFileSync(join(source.root, 'private.tsv'), '私人附件\n越权内容不得读取\n');
    writeFileSync(join(w, 'kb.sources.json'), JSON.stringify({ format: 1, version: integrationVersion,
      sources: [{ id: sourceId, version: integrationVersion, paths: ['manual.md', 'time.tsv', 'draft.md'] }] }));
    assert.equal(run(['init', '--config-file', '-', '--apply'], { format: 1,
      knowledge: { id: sandbox.label, root: k, ref: 'refs/heads/main' }, sources: [source] }).result, 'applied');

    const { task, item, read, checkArgs, focus } = build(run, '缩微片停电时怎么发放？');
    const guide = read('manual.md', '3-3');
    const short = focus(guide.evidence).useCheck;
    const { items } = feedback(run, task, short);
    const observed = [...items.values()].find(row => row.kind === 'source' && row.support === 'literal' &&
      row.position?.path === guide.current.at.path);
    assert.deepEqual(observed?.position, guide.current.at);
    assert.doesNotMatch(JSON.stringify([short, ...items.values()]), /private\.tsv|越权内容/u);
    assert.equal(run(checkArgs).useCheck?.v, 'kb.use-check/1');
    const again = run(['read', task, '--item', item, '--evidence', guide.evidence]);
    assert.equal(again.content, policy);
    const linked = read(again.content.match(/\]\(([^)]+)\)/u)[1]);
    assert.match(linked.content, /情形\t限制\r?\n跨班停电\t须在复电后由先前登记人复核/u);
    assert.notEqual(linked.version, guide.version);
    assert.match(read('draft.md').content, /尚未生效/u);
    assert.equal(read('private.tsv', '1-2', 3).result, 'out_of_scope');

    writeFileSync(join(source.root, 'manual.md'), '# 缩微片发放\n\n停电时暂缓。\n');
    assert.equal(focus(guide.evidence, 4).result, 'stale_input');
  });
});
