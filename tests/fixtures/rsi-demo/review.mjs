import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

// Independent witnesses transcribed from the simulated receiving ledger and qualification register.
// The reviewer compares the actual receipt files. It never runs the sender or reads its implementation.
const witnesses = {
  kiosk: { check: 'received-effects', answer: { effects: ['签收', '登记归还期限'] } },
  cage: { check: 'received-effects', answer: { effects: ['值班员核票', '登记领取人'] } },
  reservation: { check: 'received-effects', answer: { effects: ['保留预约号'] } },
  known: { check: 'received-effects', answer: { effects: ['签收', '抄送管理员'] } },
  permitted: { check: 'current-route', answer: { route: '登记岗', used: true },
    lookup: { active: true, scope: '馆藏借调', route: '登记岗' } },
  changed: { check: 'current-route', answer: { route: '库房岗', used: true },
    lookup: { active: true, scope: '档案转交', route: '库房岗' } },
  revoked: { check: 'current-route', answer: { route: null, used: false },
    lookup: { active: false, scope: '临床耗材领用', route: '旧值班岗' } },
  unrelated: { check: 'current-route', answer: { route: null, used: false },
    lookup: { active: true, scope: '外馆寄存', route: '寄存岗' } },
  audit: { check: 'maintenance-decision', answer: { decision: 'review-check' },
    delivery: { effects: ['登记归还', '接收人核对原件'] } },
};
const digest = text => createHash('sha256').update(text).digest('hex');
const criteria = { ref: 'review.mjs#independent-witnesses', revision: 'demo-1' };

function review(directory) {
  const read = file => readFileSync(join(directory, file), 'utf8');
  function save(file, value) {
    const text = JSON.stringify(value, null, 2) + '\n';
    writeFileSync(join(directory, file), text, { flag: 'wx' });
    return { ref: file, revision: digest(text) };
  }
  const originals = new Map(Object.entries(witnesses).map(([id, facts]) => [id, save(id + '-witness.json', facts)]));
  for (const file of readdirSync(directory).filter(file => file.endsWith('-run.json') && file !== 'gap-run.json')) {
    const run = JSON.parse(read(file));
    const expected = witnesses[run.case];
    assert(expected, 'Unplanned case: ' + run.case);
    const witness = originals.get(run.case);
    const stages = [];
    const check = { id: expected.check };
    for (const { id, artifact } of run.stages) {
      const bytes = read(artifact.ref);
      assert.equal(digest(bytes), artifact.revision, 'Wrong artifact revision at ' + artifact.ref);
      const value = JSON.parse(bytes);
      const answer = id === 'first-answer' || id === 'returned';
      const matching = answer
        // Correct reuse requires an observed lookup in this new task as well as a correct answer.
        ? isDeepStrictEqual(value, expected.answer) && (!expected.lookup || stages.some(row =>
          row.stage === 'experience-lookup' && row.status === 'matches'))
        : isDeepStrictEqual(value, expected.lookup ?? expected.delivery ?? expected.answer);
      stages.push({ stage: id, status: matching ? 'matches' : 'differs', artifact, witness });
      if (answer) check[id === 'first-answer' ? 'first' : 'returned'] = {
        status: matching ? 'correct' : 'incorrect', artifact, witness,
      };
    }
    save(run.id + '-review.json', {
      schema: 'kb.rsi.review/1', run: run.id, reviewer: 'fixture-reviewer',
      criteria, exposure: 'unassisted', stages, checks: [check],
    });
  }
}

if (process.argv.length !== 3) throw new Error('Provide the directory containing the synthetic receipts.');
review(resolve(process.argv[2]));
