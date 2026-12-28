import assert from 'node:assert/strict';
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { author, integrationVersion, json, launch, mergePatch, unpackProducts } from './fixtures/v32/workspace.mjs';

const sourceId = 'materials';

function material(sandbox, files) {
  return sandbox.source(sourceId, Object.fromEntries(Object.entries(files).map(([name, lines]) => {
    const path = join(sandbox.root, name);
    writeFileSync(path, lines.join('\n') + '\n');
    return [name, path];
  })));
}

function start(run, goal) {
  const opened = run(['build', '--source', sourceId, '--goal-file', '-'], goal);
  const { task } = opened;
  const item = opened.next?.item;
  assert.ok(task && item, JSON.stringify(opened));
  const read = (path, range, code = 0) => run(['read', task, '--item', item, '--source', sourceId, '--path', path,
    ...(range ? ['--lines', range] : [])], undefined, code);
  return { task, item, read, ...author(run, task) };
}

function firstItems(run, task, check) {
  assert.equal(check?.v, 'kb.use-check/1');
  const items = new Map(check.items?.map(row => [row.id, row]));
  const resolved = new Set();
  for (const action of check.next ?? []) for (const id of action.items) {
    const location = action.locate?.find(row => row.id === id);
    if (location && !resolved.has(id)) {
      const page = run(['try-read', task, '--check', '--section', location.section, '--cursor', location.cursor,
        '--request-file', '-'], { at: check.at });
      assert.equal(page.review.section, location.section);
      const item = Object.fromEntries(page.review.records.map(({ key, value }) => [key, value]));
      assert.equal(item.id, id);
      items.set(id, item);
      resolved.add(id);
    }
    assert.ok(items.has(id), 'each action must be visible or reachable from the first reply');
  }
  return [...items.values()];
}

function contains(parts, markers) {
  const text = parts.join('\n');
  return markers.every(marker => text.includes(marker));
}

function covers(original, site) {
  if (site.source !== original.source || site.path !== original.path || site.version !== original.version ||
      site.snapshot !== original.snapshot) return false;
  if (!original.lines) return true;
  if (!site.lines) return false;
  const [start, end] = original.lines.split('-').map(Number);
  const [from, to] = site.lines.split('-').map(Number);
  return start <= from && to <= end;
}

function readPart(read, site) {
  if (!covers(read.current.at, site)) return '';
  if (!site.lines) return read.content;
  const start = Number(read.current.at.lines?.split('-')[0] ?? 1);
  const [first, last] = site.lines.split('-').map(Number);
  return read.content.split(/\r?\n/u).slice(first - start, last - start + 1).join('\n');
}

function sameOriginal(actual, position) {
  assert.ok(actual.evidence && position.snapshot && position.version && position.digest, JSON.stringify(position));
  for (const key of ['source', 'path', 'lines', 'snapshot', 'version', 'digest']) {
    if (position[key] !== undefined) assert.equal(actual.current.at[key], position[key], key);
  }
}

function clauses(result, revision) {
  return new Set([...result.findings.flatMap(row => row.rule?.text ? [row.rule] : []),
    ...result.materials.flatMap(row => row.record?.claims ?? [])]
    .filter(row => row.evidence?.some(ref => ref.startsWith(revision + '/'))).map(row => row.text));
}

test('v3.7 installed products expose both first-write distinctions and deliver the corrected claims', async t => {
  const products = unpackProducts(t);

  await t.test('first write carries parallel values and an independently useful unread original', async () => {
    const sandbox = products.sandbox('paper');
    const { run, k, w } = sandbox;
    const manifest = json(new URL('../package.json', import.meta.url));
    const work = json(join(w, 'kit/version.json'));
    const access = json(join(products.access, 'release.json'));
    assert.equal(work.version, manifest.version);
    assert.equal(access.version, manifest.version);
    assert.deepEqual(access.source, work.source);
    const inputs = {
      'racks.mjs': ["import { placeOnRack } from './place.mjs';", '// 纸页晾放', 'export function stage(sheet) {',
        '  let holder, spacing;', '  if (sheet.damp) {', "    holder = 'mesh';", "    spacing = 'wide';", '  } else {',
        "    holder = 'board';", "    spacing = 'normal';", '  }', '  return placeOnRack(sheet, holder, spacing);', '}'],
      'place.mjs': ['export function placeOnRack(sheet, holder, spacing) {', '  if (sheet.marked) return { sheet, holder, spacing };',
        '  return null;', '}'],
      'window.mjs': ['export class Window {', '  accept(record) {', '    const permit = this.permit;', '    if (!permit) return null;',
        '    record.desk = permit.desk;', '    return record;', '  }', '  update(sign) {',
        '    this.permit = sign.dry && sign.checked ? sign : null;', '  }', '}'],
      'labels.txt': Array.from({ length: 11 }, (_, index) => `整理标签第 ${index + 1} 格记录制作编号。`),
    };
    const source = material(sandbox, inputs);
    sandbox.init([source]);
    const goal = '纸页晾放怎样选承托物和间距，何时交接？';
    const ask = { v: 1, op: 'context', target: sandbox.label, requestId: 'official', question: goal };
    const official = () => run(['ask', '--request-file', '-'], ask);
    const emptyK = sandbox.git('rev-parse', 'HEAD');
    assert.equal(official().status, 'no_match');
    const { task, item, read, form, write, trial } = start(run, goal);
    const main = read('racks.mjs', '1-13');
    const intake = read('window.mjs', '2-7');
    assert.ok(main.evidence && intake.evidence);
    assert.doesNotMatch(intake.content, /sign\.dry|sign\.checked/u);
    assert.ok((intake.current.probes ?? []).every(({ probe }) => probe.sites.every(site => covers(intake.current.at, site))));
    for (const [index, text] of inputs['labels.txt'].entries()) {
      const line = index + 1;
      const row = read('labels.txt', `${line}-${line}`);
      assert.ok(row.evidence && row.content === text);
    }

    const ordinary = '纸页晾放时，湿纸页放在网托上，干纸页放在平板上。';
    const fixed = '纸页晾放的同一次摆放调用里，湿纸页用网托并传宽间距，干纸页用平板并传标准间距。';
    const handoff = '纸页晾放交接更新许可时，签记必须已干且已核对。接收时没有许可就返回空结果。';
    const first = write(form('first-draft', [
      ['paper', 'object', { item, name: '纸页晾放', type: 'Capability', anchor: '纸页晾放', basis: main.evidence }],
      ['carrier', 'claim', { item, target: '@paper', kind: 'observation', text: ordinary, basis: main.evidence }],
    ]));
    assert.ok(first.items.every(row => row.status === 'saved'), JSON.stringify(first.items));
    const target = first.items.find(row => row.id === 'paper')?.ref;
    assert.ok(target);
    const feedback = firstItems(run, task, first.useCheck);
    const natural = feedback.find(row => row.after?.route === 'natural');
    assert.equal(natural?.after.level, 'content');
    assert.deepEqual(natural.after.fragments.map(row => row.text), [ordinary]);
    const aligned = ['if (sheet.damp)', "holder = 'mesh'", "spacing = 'wide'", "holder = 'board'", "spacing = 'normal'",
      'placeOnRack(sheet, holder, spacing)'];
    const local = main.current.probes?.find(({ probe }) => contains(probe.sites.map(site => readPart(main, site)), aligned));
    assert.ok(local?.probe.sites.every(site => covers(main.current.at, site)), JSON.stringify(main.current.probes));
    const excerpts = row => row.after?.excerpts?.map(part => part.original) ?? [];
    const distinct = feedback.find(row => row.observation === 'present' && contains(excerpts(row), aligned));
    const different = feedback.find(row => row.observation === 'present' && contains(excerpts(row),
      ['const permit = this.permit', 'if (!permit) return null', 'this.permit = sign.dry && sign.checked ? sign : null']));
    assert.ok(distinct && different, JSON.stringify(feedback.map(({ summary, probe }) => ({ summary, probe }))));
    assert.notEqual(distinct.id, different.id);
    assert.ok(distinct.probe.sites.some(site => covers(main.current.at, site)));
    const permit = different.after.excerpts.find(part => part.original.includes('sign.dry && sign.checked'));
    const site = different.probe.sites.find(row => row.role === permit.role);
    assert.ok(site?.path === intake.path && !covers(intake.current.at, site));

    const question = { id: 'original', question: goal, role: '管理者', purpose: 'impact' };
    const before = trial({ op: 'ask', requestId: 'before', questions: [question] });
    const initial = before.results.find(row => row.questionId === question.id);
    assert.deepEqual(clauses(initial, before.revision), new Set([ordinary]));
    const firstRef = initial.findings.find(row => row.rule?.text === ordinary)?.rule.ref;
    assert.ok(firstRef?.startsWith(before.revision + '/'));
    const answer = { op: 'answer', requestId: 'first-answer', questionId: question.id, revision: before.revision,
      answer: ordinary, refs: [firstRef], unresolved: ['摆放间距和交接许可待核。'] };
    const recorded = trial(answer);
    assert.equal(recorded.independence, 'author_check');
    assert.equal(recorded.revision, before.revision);
    const [receipt] = recorded.results;
    assert.equal(receipt.questionId, question.id);
    assert.equal(receipt.result, 'saved');
    assert.equal(receipt.references, 'returned_for_question');
    assert.equal(receipt.delivery, 'unobserved');
    assert.ok(receipt.receipt);
    assert.deepEqual(trial(answer).results, recorded.results);

    // The script plays the author. All follow-up ranges come from the first write's advertised materials.
    const placements = distinct.probe.sites.map(position => {
      assert.ok(covers(main.current.at, position));
      const original = read(position.path, position.lines);
      sameOriginal(original, position);
      const shown = distinct.after.excerpts.find(part => part.role === position.role);
      assert.equal(shown?.original, original.content);
      return original;
    });
    assert.ok(contains(placements.map(original => original.content), aligned));
    const supply = read(site.path, site.lines);
    sameOriginal(supply, site);
    assert.equal(supply.content, permit.original);
    assert.match(supply.content, /this\.permit = sign\.dry && sign\.checked \? sign : null/u);
    const repaired = write(form('clarify-values', [
      ['spacing', 'claim', { item, target, kind: 'implementation', text: fixed, basis: placements.map(original => original.evidence) }],
      ['handoff', 'claim', { item, target, kind: 'implementation', text: handoff, basis: [intake.evidence, supply.evidence] }],
    ]));
    assert.ok(repaired.items.every(row => row.status === 'saved'), JSON.stringify(repaired.items));
    const questions = [question,
      { ...question, id: 'damp', question: '纸页晾放只有湿纸页，为什么不能用标准间距？' },
      { ...question, id: 'dry', question: '纸页晾放遇到干纸页仍用平板吗？' },
    ];
    const after = trial({ op: 'ask', requestId: 'after', questions });
    assert.notEqual(after.revision, before.revision);
    const results = new Map(after.results.map(row => [row.questionId, clauses(row, after.revision)]));
    assert.deepEqual(results.get(question.id), new Set([ordinary, fixed, handoff]));
    assert.ok(results.get('damp')?.has(fixed));
    assert.ok(results.get('dry')?.has(ordinary));

    const prepared = run(['prepare', task]);
    assert.equal(prepared.result, 'prepared', JSON.stringify(prepared.gaps));
    assert.equal(prepared.useCheck?.subject, 'prepared');
    const page = prepared.changes.added.find(row => row.after.name === '纸页晾放');
    assert.ok(prepared.preparation.eligible.includes(page?.id));
    assert.deepEqual(new Set(page.after.claims.map(row => row.text)), new Set([ordinary, fixed, handoff]));
    const proofs = [[fixed, placements], [handoff, [supply]]].flatMap(([text, originals]) => originals.map(original => {
      const proof = prepared.changes.added.find(({ after }) => after.type === 'Evidence' &&
        after.version === original.version && after.digest === original.digest)?.after;
      assert.ok(proof?.location, text);
      return { text, proof };
    }));
    assert.equal(sandbox.git('rev-parse', 'HEAD'), emptyK);
    const adopted = await mergePatch(sandbox, task, prepared);
    const officialRead = official();
    assert.notEqual(adopted, emptyK);
    assert.equal(officialRead.snapshot, adopted);

    renameSync(w, join(sandbox.root, 'closed-workspace'));
    renameSync(source.root, join(sandbox.root, 'closed-source'));
    writeFileSync(join(products.access, 'kb.targets.json'), JSON.stringify({ format: 1,
      targets: [{ id: sandbox.label, root: k, ref: 'refs/heads/main' }] }));
    const receive = (snapshot, question = goal) => launch(products.base, join(products.access, 'kb-access.cmd'), [],
      JSON.stringify({ ...ask, snapshot, question }));
    const adoptedRead = receive(adopted);
    assert.equal(adoptedRead.code, 0);
    assert.equal(adoptedRead.body.snapshot, adopted);
    assert.deepEqual(adoptedRead.body.items, officialRead.items);
    const received = adoptedRead.body.items.find(row => row.object === page.id);
    for (const claim of [ordinary, fixed, handoff]) assert.ok(received?.content.includes(claim), claim);
    for (const { text, proof } of proofs) assert.ok(received.evidence.some(row =>
      row.ref === adopted + '/' + proof.id && row.locator === proof.location && row.supports === text), text);
    const neighbor = receive(adopted, questions.at(-1).question);
    assert.equal(neighbor.code, 0);
    assert.equal(neighbor.body.snapshot, adopted);
    assert.ok(neighbor.body.items.some(row => row.object === page.id && row.content.includes(ordinary)));
    const historical = receive(emptyK);
    assert.equal(historical.code, 0);
    assert.equal(historical.body.snapshot, emptyK);
    assert.equal(historical.body.status, 'no_match');
  });

  await t.test('local saving without identity, candidate visibility, and source permission remain distinct', () => {
    const sandbox = products.sandbox('deposit');
    const { run, k, w } = sandbox;
    const document = '夜间寄存断电时先登记，再按附表[交接例外](limits.tsv)处理。';
    const files = { 'manual.md': ['# 夜间寄存', '', document],
      'limits.tsv': ['情形\t交接限制', '夜间断电\t下一班核对后交付'] };
    const source = material(sandbox, files);
    writeFileSync(join(source.root, 'private.tsv'), '资料未授权\n不应读取的登记\n');
    writeFileSync(join(w, 'kb.sources.json'), JSON.stringify({ format: 1, version: integrationVersion,
      sources: [{ id: source.id, version: integrationVersion, paths: Object.keys(files) }] }));
    assert.equal(run(['init', '--config-file', '-', '--apply'], { format: 1,
      knowledge: { id: sandbox.label, root: k, ref: 'refs/heads/main' }, sources: [source] }).result, 'applied');
    assert.equal(run(['doctor']).authoring.identity, null);
    const goal = '夜间寄存遇到断电怎样交付？';
    const { task, item, read, form, write, trial } = start(run, goal);
    const guide = read('manual.md');
    const annex = read(guide.content.match(/\]\(([^)]+)\)/u)[1]);
    assert.match(annex.content, /情形\t交接限制\r?\n夜间断电\t下一班核对后交付/u);
    const local = write(form('save-local', [
      ['deposit', 'object', { item, name: '夜间寄存', type: 'Capability', basis: guide.evidence }],
    ]));
    assert.ok(local.items.every(row => row.status === 'saved'), JSON.stringify(local.items));
    assert.match(local.items.find(row => row.id === 'deposit')?.reason ?? '', /没有可用身份登记策略/u);
    const recovered = run(['write', task, '--recover', 'save-local']);
    assert.deepEqual(recovered.items, local.items);
    const attempted = trial({ op: 'ask', requestId: 'local-try', questions: [{ id: 'initial', question: goal,
      role: '当班人员', purpose: 'impact' }] }, 5);
    assert.equal(attempted.results[0].status, 'unavailable');
    assert.ok(attempted.results[0].gaps.length);
    assert.equal(run(['ask', '--request-file', '-'], { v: 1, op: 'context', target: sandbox.label,
      requestId: 'official', question: goal }).status, 'no_match');
    const denied = read('private.tsv', '1-2', 3);
    assert.equal(denied.result, 'out_of_scope');
    assert.doesNotMatch(JSON.stringify([local.useCheck, attempted, denied]), /不应读取的登记/u);
  });
});
