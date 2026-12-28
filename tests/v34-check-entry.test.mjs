import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { createTrial, document } from './fixtures/try-read.mjs';

const temp = mkdtempSync(join(tmpdir(), 'kb-v34-check-'));
after(() => rmSync(temp, { recursive: true, force: true }));
let zip;
const name = '设备领用交付原记录';
const revisionRef = ref => ref.slice(ref.indexOf('/') + 1);

async function setup(label, baseline = false, separate = false, goal = '说明' + name) {
  const fixture = createTrial(join(temp, label), zip ??= packageWorkspace(temp));
  const load = path => import(pathToFileURL(join(fixture.w, 'kit', path + '.mjs')).href);
  const { assemble } = await load('api/workspace');
  const api = assemble(fixture.w, { version: 'v34-local-test' });
  const run = (args, body = '') => api(args, typeof body === 'string' ? body : JSON.stringify(body));
  if (baseline) {
    const { renderRecord } = await load('knowledge/format');
    mkdirSync(join(fixture.k, 'kb'));
    writeFileSync(join(fixture.k, 'kb', 'cap.delivery.md'), renderRecord({
      id: 'cap.delivery', type: 'Capability', name, evidence: [],
      identity: { namespace: 'v34-check', key: 'delivery', period: '1' },
      ...(baseline === 'field' ? { fields: [{ id: 'offline', name: '离线补核', value: '下一班', kind: 'observation',
        scope: '交付', text: '离线交付记录由下一班核对。', evidence: [] }] } : {}),
    }));
    fixture.git('add', '--', 'kb');
    fixture.git('commit', '-qm', 'Synthetic baseline for ordinary write');
  }
  const lines = Array.from({ length: 19 }, (_, i) => '交付台按第' + (i + 1) + '个值班区留存设备领用原记录。');
  lines.push('夜班离线时由下一班核对交付台留存的设备领用原记录。');
  lines.push('旧记录查不到时由交付台记录待补核原因。');
  writeFileSync(join(fixture.publicRoot, 'office.txt'), lines.join('\n') + '\n');
  if (separate) for (const [i, text] of lines.entries()) {
    writeFileSync(join(fixture.publicRoot, 'desk-' + i + '.txt'), text + '\n');
  }
  run(['init', '--config-file', '-', '--apply'], {
    format: 1, knowledge: { id: 'shared', root: fixture.k, ref: 'refs/heads/main' },
    sources: [{ id: 'office', kind: 'directory', root: fixture.publicRoot }],
  });
  const start = run(['build', '--source', 'office', '--goal-file', '-'], goal);
  const read = (line, path = 'office.txt') => run(['read', start.task, '--item', start.next.item,
    '--source', 'office', '--path', path, '--lines', line + '-' + line]);
  const check = ['try-read', start.task, '--check'];
  function details(subject, at) {
    const selector = subject && { at, subject };
    const rows = [];
    let cursor;
    do {
      const { review } = run([...check, '--section', '/items', '--page-size', '20',
        ...(cursor ? ['--cursor', cursor] : []), ...(selector ? ['--request-file', '-'] : [])], selector);
      rows.push(...review.records.map(row => row.value));
      cursor = review.nextCursor;
    } while (cursor);
    return rows;
  }
  function submit(originals) {
    const last = originals.at(-1);
    return run(['submit', start.task, '--item', start.next.item, '--file', '-'], {
      workspace: start.workspace, task: start.task, item: start.next.item, input: last.input, revision: last.revision,
      claims: [{ ...document(name, '交付台按值班区留存设备领用原记录。', last.evidence),
        evidence: originals.map(row => row.evidence) }],
    });
  }
  function write(originals) {
    const review = run(['review', start.task, '--summary']);
    const target = review.writeReferences.find(reference => reference.name === name)?.ref;
    assert.ok(target);
    return run(['write', start.task, '--request-file', '-', '--summary'], {
      request: 'save-first', at: review.writeRevision, mode: 'apply',
      intents: [{ id: 'retention', op: 'claim', target, item: start.next.item, scope: '交付', kind: 'observation',
        text: '交付台按值班区留存设备领用原记录。', basis: originals.map(row => row.evidence) }],
    });
  }
  function records() {
    const db = new DatabaseSync(join(fixture.w, '.kb', 'tasks.sqlite'), { readOnly: true });
    try {
      return db.prepare("SELECT count(*) AS n FROM trial_records WHERE task=? AND kind='check'").get(start.task).n;
    } finally { db.close(); }
  }
  function storedQuestions() {
    const db = new DatabaseSync(join(fixture.w, '.kb', 'tasks.sqlite'), { readOnly: true });
    try {
      return db.prepare("SELECT json_extract(data, '$.entry.questions') AS questions FROM trial_records WHERE task=? AND kind='check'")
        .all(start.task).flatMap(row => JSON.parse(row.questions));
    } finally { db.close(); }
  }
  return { run, read, check, start, details, submit, write, records, storedQuestions, load };
}

function finish(f, first, subject) {
  let summary = first;
  const seen = new Set();
  while (summary.nextCursor) {
    assert.ok(!seen.has(summary.nextCursor), 'each batch advances its computation cursor');
    seen.add(summary.nextCursor);
    const body = { requestId: 'continue-' + summary.nextCursor, at: summary.at, subject, cursor: summary.nextCursor };
    const next = subject ? f.run([...f.check, '--request-file', '-'], body) : f.run(f.check);
    assert.equal(next.result, 'ok');
    assert.equal(next.useCheck.at, first.at);
    summary = next.useCheck;
  }
  assert.equal(summary.counts.remaining, 0);
  const details = f.details(subject, summary.at);
  const original = details.find(item => item.after?.route === 'natural');
  assert.equal(original?.after.level, 'content');
  assert.ok(original.after.fragments.some(fragment => fragment.text === '交付台按值班区留存设备领用原记录。'));
  const selected = new Set(original.refs.map(revisionRef).filter(ref => ref.startsWith('evidence.')));
  const obtained = new Set(details.filter(item => item.kind === 'source' && item.position?.lines)
    .flatMap(item => item.refs.map(revisionRef)));
  assert.deepEqual([...selected].filter(ref => !obtained.has(ref)), []);
  return { summary, selected, batches: seen.size };
}

test('ordinary submit and prepare resume all implicit evidence from their actual original question', async () => {
  const f = await setup('automatic-prepare', false, true);
  const originals = Array.from({ length: 19 }, (_, i) => f.read(1, 'desk-' + i + '.txt'));
  const saved = f.submit(originals);
  assert.equal(saved.result, 'accepted');
  assert.ok(saved.useCheck.nextCursor);
  const additions = [f.read(20), f.read(21)];
  const read = finish(f, saved.useCheck);
  assert.equal(read.selected.size, 19);
  assert.ok(read.batches);
  assert.equal(read.summary.newMaterial, true);
  const reopened = f.run(f.check).useCheck;
  assert.notEqual(reopened.at, read.summary.at, 'newly registered original starts its own selection after the old queue');
  finish(f, reopened);
  const { storedEvidence } = await f.load('knowledge/merge');
  const acquired = f.details().filter(item => item.kind === 'source' && item.support === 'literal');
  for (const addition of additions) {
    const ref = storedEvidence({ id: addition.evidence, ...addition.verified }).id;
    assert.ok(acquired.some(item => item.refs.includes(ref) && item.position?.lines === addition.lines),
      'reopen must account for uncited registered original ' + addition.lines);
  }
  const prepared = f.run(['prepare', f.start.task]);
  assert.equal(prepared.result, 'prepared');
  assert.equal(prepared.useCheck?.subject, 'prepared');
  const adopted = finish(f, prepared.useCheck, { kind: 'prepared', key: prepared.key });
  assert.deepEqual(adopted.selected, read.selected);
});

test('ordinary write preserves implicit evidence and new ordinary questions reopen the same view', async () => {
  const f = await setup('automatic-write', true);
  const originals = Array.from({ length: 12 }, (_, i) => f.read(i + 1));
  const saved = f.write(originals);
  assert.equal(saved.result, 'saved');
  const first = finish(f, saved.useCheck);
  assert.equal(first.selected.size, 12);
  assert.ok(first.batches);
  const count = f.records();
  assert.deepEqual(f.run(f.check).useCheck, first.summary);
  assert.equal(f.records(), count);

  const question = { id: 'later-natural', question: '夜班怎样核对设备领用交付原记录？', role: '交付人员', purpose: 'explain' };
  const ordinary = f.run(['try-read', f.start.task, '--request-file', '-'], { op: 'ask', requestId: 'later', questions: [question] });
  assert.equal(ordinary.status, 'ok');
  const reopened = f.run(f.check).useCheck;
  assert.notEqual(reopened.at, first.summary.at);
  assert.ok(f.details().some(item => item.questionId === question.id && item.after.view === ordinary.revision));
  assert.ok(f.records() > count);
});

test('a same-word explanation records actual material separately from the original entry', async () => {
  const goal = '调查' + name;
  const f = await setup('same-word-explanation', 'field', false, goal);
  const items = f.details();
  const original = items.find(item => item.after?.route === 'natural');
  assert.equal(original?.after.level, 'location');
  assert.equal(original.after.purpose, 'impact');
  const explanation = items.find(item => item.after?.route === 'diagnostic');
  assert.notEqual(explanation?.questionId, original.questionId);
  assert.equal(explanation?.after.level, 'content');
  assert.equal(explanation.after.purpose, 'explain');
  assert.equal(explanation.after.view, original.after.view);
  assert.ok(explanation.after.fragments.some(fragment => fragment.text === '离线交付记录由下一班核对。'));
  assert.deepEqual(f.storedQuestions().map(question => question.question), [goal]);
});
