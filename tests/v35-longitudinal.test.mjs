import assert from 'node:assert/strict';
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { author, integrationVersion, json, launch, mergePatch, unpackProducts } from './fixtures/v32/workspace.mjs';

const fixture = name => new URL(`./fixtures/v35/${name}`, import.meta.url);
const sourceId = 'materials';

function files(names) {
  return Object.fromEntries(names.map(name => [name, fixture(name)]));
}

function start(sandbox, goal) {
  const { run } = sandbox;
  const built = run(['build', '--source', sourceId, '--goal-file', '-'], goal);
  const task = built.task;
  const item = built.next?.item;
  assert.ok(task && item, JSON.stringify({ result: built.result, next: built.next }));
  const read = (path, lines, code = 0, source = sourceId) => run(['read', task, '--item', item,
    '--source', source, '--path', path, ...(lines ? ['--lines', lines] : [])], undefined, code);
  return { task, item, read, ...author(run, task) };
}

// Only follow item locators advertised by the same author check response.
function feedback(run, task, check, subject) {
  assert.equal(check?.v, 'kb.use-check/1');
  const items = new Map(check.items?.map(row => [row.id, row]));
  const resolved = new Set();
  for (const action of check.next ?? []) for (const location of action.locate ?? []) {
    if (resolved.has(location.id)) continue;
    const page = run(['try-read', task, '--check', '--section', location.section, '--cursor', location.cursor,
      '--request-file', '-'], { at: check.at, subject });
    assert.equal(page.review.section, location.section);
    const row = Object.fromEntries(page.review.records.map(({ key, value }) => [key, value]));
    assert.equal(row.id, location.id);
    items.set(row.id, row);
    resolved.add(row.id);
  }
  return [...items.values()];
}

function follow(read, sites) {
  assert.ok(sites.length, 'feedback must supply a new source position');
  const unique = new Map(sites.map(site => [[site.source, site.path, site.lines].join('\0'), site]));
  return Array.from(unique.values(), site => {
    assert.ok(site.lines && site.version && site.snapshot && site.role, JSON.stringify(site));
    const actual = read(site.path, site.lines, 0, site.source);
    assert.ok(actual.evidence && actual.content);
    assert.equal(actual.current.at.snapshot, site.snapshot);
    assert.equal(actual.version, site.version);
    assert.equal(actual.current.at.lines, site.lines);
    if (site.digest) assert.equal(actual.digest, site.digest);
    return { site, actual };
  });
}

function visibleClaims(result, revision) {
  const claims = [...result.findings.flatMap(row => row.rule?.text ? [row.rule] : []),
    ...result.materials.flatMap(row => row.record?.claims ?? [])];
  return new Set(claims.filter(claim => claim.evidence?.some(ref => ref.startsWith(revision + '/')))
    .map(({ text }) => text));
}

function saved(reply, id) {
  const result = reply.items.find(row => row.id === id);
  assert.equal(result?.status, 'saved', JSON.stringify({ result, gaps: reply.gaps?.slice(0, 6) }));
  return result.ref;
}

test('installed v3.5 products follow new source evidence and preserve it through independent K readback', async t => {
  const products = unpackProducts(t);

  await t.test('a normal first write leads to selection and then to a different caller', async () => {
    const sandbox = products.sandbox('specimen');
    const { run, k, w } = sandbox;
    assert.deepEqual(json(join(w, 'kit/version.json')).source, json(join(products.access, 'release.json')).source);
    const notes = join(sandbox.root, 'supplies.txt');
    const fillers = Array.from({ length: 17 }, (_, index) => `耗材架第 ${index + 1} 格留存清洁棉布。`);
    writeFileSync(notes, fillers.join('\n') + '\n');
    const source = sandbox.source(sourceId, { ...files(['intake.mjs', 'allocation.mjs', 'redirect.mjs', 'intake-guide.md']),
      'supplies.txt': notes });
    sandbox.init([source]);
    const goal = '样品移交时，何时写入台位？';
    const kRequest = { v: 1, op: 'context', target: sandbox.label, requestId: 'official', question: goal };
    const official = () => run(['ask', '--request-file', '-'], kRequest);
    const emptyK = sandbox.git('rev-parse', 'HEAD');
    assert.equal(official().status, 'no_match');

    const { task, item, read, form, write, trial } = start(sandbox, goal);
    const registerFiller = (filler, index) => {
      const line = index + 1;
      const proof = read('supplies.txt', `${line}-${line}`);
      assert.ok(proof.evidence && proof.content === filler);
    };
    fillers.forEach((filler, index) => { if (index < 9) registerFiller(filler, index); });
    const guide = read('intake-guide.md');
    const entry = read('intake.mjs', '3-8');
    assert.ok(guide.evidence && entry.evidence);
    assert.match(entry.content, /allocate\(benches\)[\s\S]+if \(!destination\) return null/);
    assert.ok(entry.current.probes?.some(({ probe }) => probe.sites.every(site => site.path === entry.current.at.path)),
      JSON.stringify(entry.current));
    fillers.forEach((filler, index) => { if (index >= 9) registerFiller(filler, index); });

    const retained = '样品移交在取得台位时写入台位号。';
    const exception = '样品移交只选择开放且未隔离的台位；没有符合条件的台位时，不写台位号。';
    const reuse = '样品重定向时，已发出的沿用原台位；未发出的重新分配，未取得台位时返回空结果。';
    // The script plays the author. Only the guide and the entry support this deliberately incomplete first draft.
    const first = write(form('first-draft', [
      ['transfer', 'object', { item, name: '样品移交', type: 'Capability', anchor: '样品移交', basis: guide.evidence }],
      ['write-bench', 'claim', { item, target: '@transfer', kind: 'observation', text: retained, basis: entry.evidence }],
    ]));
    const target = saved(first, 'transfer');
    saved(first, 'write-bench');
    const formal = first.changes.added.find(row => row.after.name === '样品移交')?.id;
    assert.ok(target && formal);
    const firstFeedback = feedback(run, task, first.useCheck);
    const original = firstFeedback.find(row => row.after?.route === 'natural');
    assert.equal(original?.after.level, 'content');
    assert.deepEqual(original.after.fragments.map(({ text }) => text), [retained]);
    const question = { id: 'original', question: goal, role: '办理人员', purpose: 'impact' };

    const selection = firstFeedback.find(({ probe }) => ['input', 'effect'].includes(probe?.direction) &&
      probe.sites.some(site => site.path === entry.current.at.path) &&
      probe.sites.some(site => site.path !== entry.current.at.path));
    assert.ok(selection, JSON.stringify(firstFeedback.map(({ summary, probe }) => ({ summary, probe }))));
    // Paths and ranges for both follow-up reads come exclusively from the CLI response.
    const production = follow(read, selection.probe.sites.filter(site => site.path !== entry.current.at.path));
    const selectionText = production.map(({ actual }) => actual.content).join('\n');
    assert.match(selectionText, /bench.open && !bench.isolated/);
    assert.match(selectionText, /return ready.length \? ready\[0\] : null/);

    // An explicit check starts selection on the new observations without supplying a new question or source list.
    const check = run(['try-read', task, '--check', '--request-file', '-'], {
      requestId: 'after-reading-selection', at: first.useCheck.at,
    }).useCheck;
    assert.notEqual(check?.at, first.useCheck.at);
    const known = new Set([entry.current.at.path, ...production.map(({ site }) => site.path)]);
    const secondFeedback = feedback(run, task, check);
    const caller = secondFeedback.find(({ probe }) => probe?.direction === 'caller' &&
      probe.sites.some(site => production.some(({ site: original }) => site.path === original.path)) &&
      probe.sites.some(site => !known.has(site.path)));
    assert.ok(caller, JSON.stringify(secondFeedback.map(({ summary, probe }) => ({ summary, probe }))));
    const use = follow(read, caller.probe.sites.filter(site => !known.has(site.path)));
    const useText = use.map(({ actual }) => actual.content).join('\n');
    assert.match(useText, /if \(sample.sent\) return sample.bench/);
    assert.match(useText, /const bench = allocate\(benches\)/);
    assert.match(useText, /if \(!bench\) return null/);

    const firstTrial = trial({ op: 'ask', requestId: 'before-repair', questions: [question] });
    assert.deepEqual(visibleClaims(firstTrial.results[0], firstTrial.revision), new Set([retained]));
    const fixed = write(form('repair', [
      ['restriction', 'claim', { item, target, kind: 'implementation', text: exception,
        basis: [entry.evidence, ...production.map(({ actual }) => actual.evidence)] }],
      ['reuse', 'claim', { item, target, kind: 'implementation', text: reuse,
        basis: use.map(({ actual }) => actual.evidence) }],
    ]));
    saved(fixed, 'restriction');
    saved(fixed, 'reuse');
    const neighbors = [
      ['isolated', '样品移交时，只有一个开放但隔离的台位，会写入台位号吗？', exception],
      ['ready', '样品移交取得开放且未隔离的台位后，会写入台位号吗？', retained],
      ['sent', '样品移交已发出后，重定向怎样处理原台位？', reuse],
    ];
    const nextTrial = trial({ op: 'ask', requestId: 'after-repair', questions: [question,
      ...neighbors.map(([id, text]) => ({ ...question, id, question: text }))] });
    assert.notEqual(nextTrial.revision, firstTrial.revision);
    const readback = new Map(nextTrial.results.map(row => [row.questionId, visibleClaims(row, nextTrial.revision)]));
    assert.deepEqual(readback.get(question.id), new Set([retained, exception, reuse]));
    for (const [id, , required] of neighbors) assert.ok(readback.get(id)?.has(required), id);

    const prepared = run(['prepare', task]);
    assert.equal(prepared.result, 'prepared');
    assert.equal(prepared.useCheck?.subject, 'prepared');
    assert.ok(prepared.preparation.eligible.includes(formal));
    const page = prepared.changes.added.find(row => row.id === formal)?.after;
    assert.deepEqual(new Set(page?.claims.map(({ text }) => text)), new Set([retained, exception, reuse]));
    const preparedProofs = [[exception, production], [reuse, use]].flatMap(([text, reads]) =>
      reads.map(({ actual }) => ({ text, proof: prepared.changes.added.find(({ after }) =>
        after.type === 'Evidence' && after.version === actual.version && after.digest === actual.digest)?.after })));
    assert.ok(preparedProofs.every(({ proof }) => proof?.location));
    assert.equal(sandbox.git('rev-parse', 'HEAD'), emptyK);
    const adopted = await mergePatch(sandbox, task, prepared);
    assert.notEqual(adopted, emptyK);
    const actualK = official();
    assert.equal(actualK.snapshot, adopted);

    renameSync(w, join(sandbox.root, 'closed-workspace'));
    renameSync(source.root, join(sandbox.root, 'closed-materials'));
    writeFileSync(join(products.access, 'kb.targets.json'), JSON.stringify({ format: 1,
      targets: [{ id: sandbox.label, root: k, ref: 'refs/heads/main' }] }));
    const receive = snapshot => launch(products.base, join(products.access, 'kb-access.cmd'), [],
      JSON.stringify({ ...kRequest, snapshot }));
    const recipient = receive(adopted);
    assert.equal(recipient.code, 0);
    assert.equal(recipient.body.snapshot, adopted);
    assert.deepEqual(recipient.body.items, actualK.items);
    const received = recipient.body.items.find(row => row.object === formal);
    for (const text of [retained, exception, reuse]) assert.ok(received?.content.includes(text), text);
    for (const { text, proof } of preparedProofs) assert.ok(received.evidence.some(row => row.ref === adopted + '/' + proof.id &&
      row.locator === proof.location && row.supports === text), JSON.stringify(received.evidence));
    const old = receive(emptyK);
    assert.equal(old.code, 0);
    assert.equal(old.body.snapshot, emptyK);
    assert.equal(old.body.status, 'no_match');
    assert.deepEqual(old.body.items, []);
  });

  await t.test('a workspace without an author identity can read a document annex within its source grant', () => {
    const sandbox = products.sandbox('deposit');
    const { run, w, k } = sandbox;
    const documents = ['register.md', 'annex.tsv', 'draft.md'];
    const source = sandbox.source(sourceId, files(documents));
    writeFileSync(join(source.root, 'restricted.tsv'), '内部附表\n条目\t值\n跳过核对\t保密原件\n');
    writeFileSync(join(w, 'kb.sources.json'), JSON.stringify({ format: 1, version: integrationVersion,
      sources: [{ id: source.id, version: integrationVersion, paths: documents }] }));
    const init = run(['init', '--config-file', '-', '--apply'], { format: 1,
      knowledge: { id: sandbox.label, root: k, ref: 'refs/heads/main' }, sources: [source] });
    assert.equal(init.result, 'applied');
    assert.equal(run(['doctor']).authoring.identity, null);

    const { task, read } = start(sandbox, '夜场寄存停电时怎样登记和交付？');
    const guide = read('register.md');
    const attachment = guide.content.match(/停电时按附表\[([^\]]+)\]\(([^)]+)\)/u);
    assert.ok(guide.evidence && attachment);
    const check = run(['try-read', task, '--check']).useCheck;
    const rows = feedback(run, task, check);
    const registered = rows.find(row => row.kind === 'source' && row.support === 'literal' &&
      row.position?.path === guide.current.at.path);
    assert.deepEqual(registered?.position, guide.current.at, 'the check must locate the authorized original just read');
    assert.doesNotMatch(JSON.stringify([check, rows]), /restricted\.tsv|保密原件/u);
    const original = read(attachment[2]);
    assert.ok(original.evidence && original.content.startsWith(attachment[1]));
    assert.equal(original.current.at.snapshot, guide.current.at.snapshot);
    assert.match(original.content, /夜场寄存停电例外\r?\n适用情形\t登记方式\t交付限制\r?\n夜场寄存停电\t先记纸质编号\t来电核对后再交付/u);
    const draft = read('draft.md');
    assert.match(draft.content, /尚未确认生效/u);
    assert.notEqual(draft.version, original.version);
    const denied = read('restricted.tsv', '1-3', 3);
    assert.equal(denied.result, 'out_of_scope');
    assert.doesNotMatch(JSON.stringify(denied), /保密原件/u);
  });
});
