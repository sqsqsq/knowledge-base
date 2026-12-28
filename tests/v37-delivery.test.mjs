import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { createTrial } from './fixtures/try-read.mjs';
import { load } from './fixtures/v32/workspace.mjs';

const temp = mkdtempSync(join(tmpdir(), 'kb-v37-delivery-'));
after(() => rmSync(temp, { recursive: true, force: true }));
const archive = packageWorkspace(temp);

test('preparation compares formal wording and evidence against the combination it actually retained', async t => {
  for (const [title, changeText, changeEvidence] of [
    ['evidence alone', false, true], ['wording alone', true, false], ['wording and evidence', true, true],
  ]) await t.test(title, async () => {
    const fixture = createTrial(join(temp, title.replaceAll(' ', '-')), archive);
    const { run, git } = fixture;
    const { renderRecord } = await load(fixture.w, 'knowledge/format');
    const { storedEvidence } = await load(fixture.w, 'knowledge/merge');
    const { digest } = await load(fixture.w, 'shared/values');
    const name = '清点封套';
    const oldText = '清点封套时登记箱号。';
    const text = changeText ? '清点封套时登记箱号和封口签字。' : oldText;
    const neighbor = '退回时核清交接人。';
    const record = 'object.sleeve';
    const contents = `# ${name}\n${text}\n${neighbor}\n`;
    const originalProof = changeEvidence ?
      { id: 'evidence.receiving', name: '已采用清点办法', type: 'Evidence', evidence: [], source: 'office', version: 'accepted', location: '原清点办法' } :
      storedEvidence({ id: 'fixture', source: 'office', path: 'office.txt', lines: '2-2', version: digest(contents), digest: digest(text) });
    const original = originalProof.id;
    const folder = join(fixture.k, 'kb');
    mkdirSync(folder);
    const clause = (id, text) => ({ id, label: id, kind: 'observation', scope: '封套', text, evidence: [original] });
    for (const page of [
      originalProof,
      { id: record, name, type: 'Capability', evidence: [original], claims: [clause('receipt', oldText), clause('neighbor', neighbor)] },
    ]) writeFileSync(join(folder, page.id + '.md'), renderRecord(page));
    git('add', '--', 'kb');
    git('commit', '-qm', 'Adopt the synthetic sleeve procedure');
    const formalRevision = git('rev-parse', 'HEAD').toString().trim();
    writeFileSync(join(fixture.publicRoot, 'office.txt'), contents);
    const started = fixture.init();
    const { task, next: { item } } = started;
    const source = fixture.observation(started, 'office', '2-2');
    const evidence = storedEvidence({ id: source.evidence, ...source.verified }).id;
    assert.equal(evidence !== original, changeEvidence);
    const review = run(['review', task, '--summary']);
    const target = review.writeReferences.find(row => row.kind === 'claim' && row.name === oldText)?.ref;
    assert.ok(target);
    const saved = run(['write', task, '--request-file', '-'], { request: 'update', at: review.writeRevision, mode: 'apply', intents: [
      { id: 'receipt', op: 'replace', item, target, text, basis: [source.evidence] },
    ] });
    assert.equal(saved.result, 'saved', JSON.stringify(saved));
    const old = saved.delta.find(row => row.before?.id === record);
    assert.ok(old?.before.claims.find(row => row.id === 'receipt')?.evidence.includes(original));
    const id = record + '/receipt';
    const candidate = run(['try-read', task, '--check', '--section', '/items']).review.records.map(row => row.value);
    const revised = candidate.find(row => row.before?.stage === 'formal' && row.before?.id === id);
    assert.equal(revised?.after.textChanged, changeText);
    assert.equal(revised?.after.evidenceChanged, changeEvidence);

    const prepared = run(['prepare', task]);
    assert.equal(prepared.result, 'prepared', JSON.stringify(prepared));
    const adopted = prepared.changes.modified.find(row => row.id === record)?.after;
    const claim = adopted?.claims.find(row => row.text === text);
    assert.deepEqual(claim?.evidence, [evidence]);
    const selector = { at: prepared.useCheck.at, subject: { kind: 'prepared', key: prepared.key } };
    const details = run(['try-read', task, '--check', '--section', '/items', '--request-file', '-'], selector);
    const rows = details.review.records.map(row => row.value);
    const changes = rows.filter(row => row.before?.stage === 'formal' && row.before.id === id);
    assert.equal(changes.length, 1, JSON.stringify(rows.filter(row => row.kind === 'contract')));
    const [difference] = changes;
    assert.equal(difference.basis, 'prepared');
    assert.equal(difference.after.stage, 'prepared');
    assert.equal(difference.after.textChanged, changeText);
    assert.equal(difference.after.evidenceChanged, changeEvidence);
    assert.equal(difference.before.text, oldText);
    assert.equal(difference.after.text, text);
    assert.equal(difference.outcome, 'unknown');
    assert.ok(difference.before.ref.startsWith(formalRevision + '/'));
    assert.deepEqual(difference.before.evidence.map(row => row.ref.split('/').at(-1)), [original]);
    assert.deepEqual(difference.after.evidence.map(row => row.ref.split('/').at(-1)), [evidence]);
    assert.ok(!rows.some(row => row.before?.id === `${record}/neighbor` && row.observation === 'different'));
    assert.ok(!rows.some(row => row.before?.stage === 'readable' && row.after?.id === difference.after.id));
  });
});
