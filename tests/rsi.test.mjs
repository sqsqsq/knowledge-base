import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../scripts/rsi.mjs', import.meta.url));
const fixture = name => fileURLToPath(new URL('./fixtures/rsi-demo/' + name, import.meta.url));
const parent = realpathSync(tmpdir());
let directory;

before(() => {
  directory = mkdtempSync(join(parent, 'kb-rsi-'));
  for (const name of ['replay.mjs', 'review.mjs']) execFileSync(process.execPath, [fixture(name), directory]);
});

after(() => {
  if (!directory) return;
  assert.equal(dirname(realpathSync(directory)), parent);
  rmSync(directory, { recursive: true });
});

const read = name => JSON.parse(readFileSync(join(directory, name), 'utf8'));
const write = (name, value) => writeFileSync(join(directory, name), JSON.stringify(value) + '\n', { flag: 'wx' });
const rsi = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args], { cwd: directory, encoding: 'utf8' }));
const originalRun = 'transmission-kiosk-baseline-1-run.json';
const originalReview = 'transmission-kiosk-baseline-1-review.json';
const studyFile = 'transmission-study.json';

test('the brief uses only contemporaneous material and tracing respects missing or stale input', () => {
  const run = read(originalRun);
  write('incident-with-private-keys.json', { ...run, evaluation: 'hidden', expected: 'secret', solution: 'later fix' });
  const brief = rsi('brief', 'incident-with-private-keys.json');
  assert.deepEqual(brief.task, run.task);
  assert.deepEqual(brief.stages, run.stages);
  assert.doesNotMatch(JSON.stringify(brief), /hidden|secret|later fix/);
  assert.equal(brief.stages.find(stage => stage.id === 'returned').artifact.ref,
    'transmission-kiosk-baseline-1-returned.json');

  const located = rsi('locate', originalRun, originalReview);
  assert.deepEqual(located.firstProvenDifference,
    { after: 'reading-return', at: 'visible-input', exact: true, earlierGaps: [] });
  const gap = rsi('locate', 'gap-run.json', originalReview);
  assert.deepEqual(gap.firstProvenDifference,
    { after: 'reading-return', at: 'first-answer', exact: false, earlierGaps: ['visible-input'] });

  const review = read(originalReview);
  const answerStages = ['first-answer', 'returned'];
  write('answer-only-run.json', { ...run, stages: run.stages.filter(stage => answerStages.includes(stage.id)) });
  write('answer-only-review.json', { ...review, stages: review.stages.filter(row => answerStages.includes(row.stage)) });
  const answerOnly = rsi('locate', 'answer-only-run.json', 'answer-only-review.json');
  assert.deepEqual(answerOnly.firstProvenDifference,
    { after: null, at: 'first-answer', exact: false, earlierGaps: [] });

  review.stages[1].artifact.revision = 'other';
  write('old-visible-input-review.json', review);
  const stale = rsi('locate', originalRun, 'old-visible-input-review.json');
  assert.equal(stale.stages[1].reason, 'artifact-mismatch');
  assert.deepEqual(stale.firstProvenDifference, gap.firstProvenDifference);
});

test('same-condition repeats, reused groups, ordinary negatives and changed control variables are observable', () => {
  const example = rsi('compare', studyFile);
  assert.equal(example.status, 'quality-gain-observed');
  assert.deepEqual(example.coverage, { cases: 4, independentHoldout: 3, complete: true });
  assert.deepEqual(example.trials, { baseline: 2, candidate: 2 });
  assert.deepEqual(example.holdoutChanges,
    { fixed: ['receipt-truncation'], partialFixes: [], regressed: [], seriousRegressions: [], net: 1 });
  assert.deepEqual(example.badRoots, { baseline: { min: 1, max: 1 }, candidate: { min: 0, max: 0 } });
  assert.equal(example.cases.find(sample => sample.id === 'reservation').contrast[0].change, 'kept-acceptable');
  assert.equal(example.cases.find(sample => sample.id === 'known').partition, 'used');
  assert.deepEqual(example.execution, ['synthetic']);

  const study = read(studyFile);
  const changed = read(study.candidate[0][0].run);
  changed.conditions.model = 'different-model';
  write('changed-model-run.json', changed);
  study.candidate[0][0].run = 'changed-model-run.json';
  write('confounded-study.json', study);
  const confounded = rsi('compare', 'confounded-study.json');
  assert.equal(confounded.status, 'conditions-differ');
  assert(confounded.conditionDifferences.some(entry => entry.unexpected?.includes('model')));
  changed.conditions.model = null;
  write('unseen-model-run.json', changed);
  study.candidate[0][0].run = 'unseen-model-run.json';
  write('unseen-model-study.json', study);
  const unseen = rsi('compare', 'unseen-model-study.json');
  assert(unseen.conditionDifferences.some(entry => entry.unknown?.includes('model')));
});

test('re-exporting the same first answer and returned receipt with a new run ID is rejected', () => {
  const study = read(studyFile);
  const first = study.baseline[0][0];
  const original = read(first.run);
  const independent = read(study.baseline[1][0].run);
  for (const stage of ['first-answer', 'returned']) {
    const before = original.stages.find(row => row.id === stage).artifact;
    const repeated = independent.stages.find(row => row.id === stage).artifact;
    assert.equal(repeated.revision, before.revision);
    assert.notEqual(repeated.ref, before.ref);
  }
  const renamed = { ...original, id: 're-exported-run' };
  write('re-exported-run.json', renamed);
  write('re-exported-review.json', { ...read(first.review), run: renamed.id });
  study.baseline[1][0] = { run: 're-exported-run.json', review: 're-exported-review.json' };
  write('duplicate-receipts-study.json', study);
  const refused = spawnSync(process.execPath, [cli, 'compare', 'duplicate-receipts-study.json'],
    { cwd: directory, encoding: 'utf8' });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /duplicate receipts.*re-exported-run/);
});

test('an externally prompted fix and a serious regression remain visible even on reused cases', () => {
  const study = read(studyFile);
  const trial = study.candidate[0];
  const assistedReview = read(trial[0].review);
  const check = assistedReview.checks[0];
  check.first.status = 'incorrect';
  check.events = [{ origin: 'model', witness: { ref: 'first-notice', revision: '1' } }];
  assistedReview.checks.push({
    id: 'independent-finding',
    events: [{ origin: 'external-hint', witness: { ref: 'later-supplied-solution', revision: '2' } }],
  });
  write('assisted-review.json', assistedReview);
  trial[0].review = 'assisted-review.json';
  study.cases[1].group = study.cases[0].group;
  const guardReview = read(trial[2].review);
  guardReview.checks[0].returned.status = 'unjustified-unknown';
  write('regression-review.json', guardReview);
  trial[2].review = 'regression-review.json';
  study.cases[2].partition = 'used';
  study.cases[2].checks[0].severity = 'serious';
  write('contaminated-study.json', study);
  const comparison = rsi('compare', 'contaminated-study.json');
  assert.equal(comparison.status, 'regression-observed');
  assert.deepEqual(comparison.observedRegressions.serious, ['receipt-truncation']);
  assert.deepEqual(comparison.cases.slice(0, 2).map(sample => sample.partition), ['assisted', 'assisted']);
  const run = comparison.cases[0].candidate[0];
  assert.deepEqual(run.fixed, ['receipt-truncation']);
  assert.deepEqual(run.unassistedFixes, []);
  assert.equal(run.checks[0].firstDiscovery.origin, 'model');
  assert.equal(run.additionalChecks[0].firstDiscovery.origin, 'external-hint');
});

test('a serious regression remains visible when another candidate attempt times out', () => {
  const study = read(studyFile);
  const first = study.candidate[0][2];
  const review = read(first.review);
  review.checks[0].returned.status = 'incorrect';
  write('serious-regression-review.json', review);
  first.review = 'serious-regression-review.json';
  study.cases[2].checks[0].severity = 'serious';

  const second = study.candidate[1][2];
  const run = read(second.run);
  run.stages = run.stages.map(stage => stage.id === 'returned' ? { id: stage.id, artifact: null } : stage);
  write('timed-out-run.json', run);
  second.run = 'timed-out-run.json';
  write('regression-with-timeout-study.json', study);

  const result = rsi('compare', 'regression-with-timeout-study.json');
  assert.equal(result.status, 'regression-observed');
  assert.equal(result.coverage.complete, false);
  assert.deepEqual(result.observedRegressions.serious, ['receipt-truncation']);
  assert.deepEqual(result.cases[2].contrast[0].candidate, ['incorrect', 'unobserved']);
});

test('repeat variability, missing observations and reviewer identities do not certify a gain', () => {
  const study = read(studyFile);
  for (const pair of study.baseline[1].slice(0, 2)) {
    const review = read(pair.review);
    review.checks[0].returned.status = 'correct';
    pair.review = 'varying-' + pair.review;
    write(pair.review, review);
  }
  write('varying-study.json', study);
  const varying = rsi('compare', 'varying-study.json');
  assert.equal(varying.status, 'gain-unestablished');
  assert.deepEqual(varying.badRoots.baseline, { min: 0, max: 1 });

  study.candidate[0].pop();
  write('incomplete-study.json', study);
  assert.equal(rsi('compare', 'incomplete-study.json').status, 'evidence-incomplete');

  const partialStudy = read(studyFile);
  for (const trial of partialStudy.candidate) {
    const pair = trial[1];
    const review = read(pair.review);
    review.checks[0].returned.status = 'incorrect';
    pair.review = 'partial-' + pair.review;
    write(pair.review, review);
  }
  write('partial-study.json', partialStudy);
  const partial = rsi('compare', 'partial-study.json');
  assert.equal(partial.status, 'gain-unestablished');
  assert.deepEqual(partial.holdoutChanges.fixed, []);
  assert.deepEqual(partial.holdoutChanges.partialFixes, ['receipt-truncation']);

  const self = { ...read(originalReview), reviewer: read(originalRun).actor };
  write('self-review.json', self);
  const refused = spawnSync(process.execPath, [cli, 'locate', originalRun, 'self-review.json'],
    { cwd: directory, encoding: 'utf8' });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /reviewer must differ/);
});

test('new tasks can verify current reuse and guidance cost, and keep a second improvement distinct', () => {
  const guidance = rsi('compare', 'guidance-study.json');
  assert.equal(guidance.status, 'lower-measured-cost-at-same-outcomes');
  assert.equal(guidance.coverage.independentHoldout, 4);
  assert.deepEqual(guidance.costs.toolCalls, {
    baseline: { min: 8, max: 8 }, candidate: { min: 4, max: 4 }, change: 'lower',
  });
  assert.equal(guidance.costs.elapsedMs.change, 'unobserved');
  for (const sample of guidance.cases) assert.equal(sample.contrast[0].change, 'kept-acceptable');

  const later = rsi('compare', 'next-task-study.json');
  assert.equal(later.status, 'quality-gain-observed');
  assert.deepEqual(later.holdoutChanges.fixed, ['wrong-check-predicate']);
  assert.equal(later.followup.study, 'transmission');
  assert.equal(later.followup.status, 'participation-and-effect-require-independent-review');
  assert.equal(later.deployment, null);
  assert.deepEqual(later.execution, ['synthetic']);

  const reusedStudy = read('next-task-study.json');
  reusedStudy.previous.groups.push(reusedStudy.cases[0].group);
  write('overlapping-next-task-study.json', reusedStudy);
  const reused = rsi('compare', 'overlapping-next-task-study.json');
  assert.equal(reused.followup.status, 'task-not-distinct');
  assert.equal(reused.coverage.independentHoldout, 0);
  assert.equal(reused.status, 'no-independent-holdout');
  assert.equal(reused.cases[0].partition, 'used');
  assert.deepEqual(reused.holdoutChanges.fixed, []);
});
