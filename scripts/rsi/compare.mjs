import { isDeepStrictEqual } from 'node:util';
import { index, list, readOutcomes, readReview, readRun, record, reference, requireThat, string } from './evidence.mjs';

const axes = ['kb', 'method', 'model', 'guidance', 'configuration'];
const outcomeIsGood = status => status === 'correct' || status === 'reasonable-unknown';
const outcomeIsBad = status => status === 'incorrect' || status === 'unjustified-unknown';
const assistedOrigins = new Set(['tool-alert', 'external-hint', 'manual']);
const range = values => ({ min: Math.min(...values), max: Math.max(...values) });

function criteria(input) {
  const cases = index(input.cases, 'id', 'study.cases');
  requireThat(cases.size > 0, 'study requires at least one case');
  return [...cases.values()].map(sample => {
    const group = string(sample.group, 'case.group');
    requireThat(['used', 'held-out'].includes(sample.partition), 'invalid partition for ' + sample.id);
    const checks = [...index(sample.checks, 'id', 'case.checks').values()].map(check => {
      const root = string(check.root, 'check.root');
      requireThat(['ordinary', 'serious'].includes(check.severity), 'invalid severity for ' + check.id);
      return { id: check.id, root, severity: check.severity };
    });
    requireThat(checks.length > 0, 'case requires checks: ' + sample.id);
    return { id: sample.id, group, partition: sample.partition, checks };
  });
}

function readTrials(study, side, cases, readJson, seen) {
  const trials = list(study[side], side);
  requireThat(trials.length > 0, side + ' requires at least one trial');
  return trials.map(pairs => {
    const results = new Map();
    for (const pair of list(pairs, 'trial')) {
      record(pair, 'trial entry');
      const run = readRun(readJson(string(pair.run, 'trial run file')));
      requireThat(!seen.ids.has(run.id), 'run cannot be counted twice: ' + run.id);
      seen.ids.add(run.id);
      const receipts = run.stages.filter(stage => ['first-answer', 'returned'].includes(stage.id))
        .map(stage => stage.artifact);
      if (receipts.every(Boolean)) {
        const key = JSON.stringify(receipts);
        requireThat(!seen.receipts.has(key), 'duplicate receipts for ' + run.id + ' and ' + seen.receipts.get(key));
        seen.receipts.set(key, run.id);
      }
      const sample = cases.find(sample => sample.id === run.case);
      requireThat(sample, 'run refers to unknown case ' + run.case);
      requireThat(!results.has(run.case), 'case repeated within one trial: ' + run.case);
      const raw = readJson(string(pair.review, 'trial review file'));
      const review = readReview(raw, run);
      const rubric = reference(raw.criteria, 'review.criteria');
      requireThat(isDeepStrictEqual(rubric, study.criteria), 'review criteria changed for ' + run.id);
      requireThat(['unassisted', 'assisted', 'unknown'].includes(raw.exposure), 'invalid review.exposure for ' + run.id);
      const checks = sample.checks.map(check => ({ ...check, ...readOutcomes(run, review, check.id) }));
      const additionalChecks = [...review.checks.keys()].filter(id => !sample.checks.some(check => check.id === id))
        .map(id => ({ id, ...readOutcomes(run, review, id) }));
      const assisted = raw.exposure === 'assisted'
        || [...checks, ...additionalChecks].some(check => check.events.some(event => assistedOrigins.has(event.origin)));
      results.set(run.case, { run, checks, additionalChecks, exposure: assisted ? 'assisted' : raw.exposure });
    }
    return results;
  });
}

function changes(first, returned) {
  if (first === 'unobserved' || returned === 'unobserved') return 'unobserved';
  if (outcomeIsBad(first) && outcomeIsGood(returned)) return 'fixed';
  if (outcomeIsGood(first) && outcomeIsBad(returned)) return 'regressed';
  return outcomeIsGood(returned) ? 'kept-acceptable' : 'still-wrong';
}

function rootChanges(checks) {
  const rootsFor = labels => [...new Set(checks.filter(check => labels.includes(check.change)).map(check => check.root))];
  const repairedCases = rootsFor(['fixed']);
  const remaining = new Set(checks.filter(check => {
    const statuses = check.candidate ?? [check.returned.status];
    return statuses.some(status => !outcomeIsGood(status));
  }).map(check => check.root));
  const fixed = repairedCases.filter(root => !remaining.has(root));
  const regressed = rootsFor(['regressed']);
  return {
    fixed,
    partialFixes: repairedCases.filter(root => remaining.has(root)),
    regressed,
    seriousRegressions: [...new Set(checks.filter(check => check.change === 'regressed' && check.severity === 'serious')
      .map(check => check.root))],
    net: fixed.length - regressed.length,
  };
}

function summarizeRun(result) {
  if (!result) return null;
  const checks = result.checks.map(check => {
    const change = changes(check.first.status, check.returned.status);
    // Later explicit assistance also matters when the model was first to notice a symptom.
    const origin = result.exposure === 'unassisted' ? check.firstDiscovery?.origin ?? 'unknown' : result.exposure;
    return { ...check, change, origin };
  });
  return {
    run: result.run.id,
    execution: result.run.execution,
    exposure: result.exposure,
    costs: result.run.costs,
    ...rootChanges(checks),
    unassistedFixes: [...new Set(checks.filter(check => check.change === 'fixed'
      && ['model', 'neutral-tool'].includes(check.origin)).map(check => check.root))],
    checks,
    additionalChecks: result.additionalChecks,
  };
}

function differingConditions(left, right) {
  const keys = new Set([...Object.keys(left.conditions), ...Object.keys(right.conditions)]);
  return [...keys].filter(key => left.conditions[key] !== right.conditions[key]);
}

function controlDifferences(before, after, axis) {
  const differences = [];
  const old = before.find(Boolean)?.run;
  const updated = after.find(Boolean)?.run;
  if (!old || !updated) return differences;
  for (const [runs, reference] of [[before, old], [after, updated]]) {
    for (const result of runs.filter(Boolean)) {
      const run = result.run;
      const unexpected = differingConditions(reference, run);
      if (!isDeepStrictEqual(reference.task, run.task)) unexpected.push('task');
      if (reference.execution !== run.execution) unexpected.push('execution');
      if (unexpected.length) differences.push({ runs: [reference.id, run.id], unexpected });
    }
  }
  const changed = differingConditions(old, updated);
  const unexpected = changed.filter(key => key !== axis);
  const unknown = [...new Set([...Object.keys(old.conditions), ...Object.keys(updated.conditions)])]
    .filter(key => old.conditions[key] === null || updated.conditions[key] === null);
  if (!isDeepStrictEqual(old.task, updated.task)) unexpected.push('task');
  if (old.execution !== updated.execution) unexpected.push('execution');
  if (unexpected.length || unknown.length || !changed.includes(axis)) {
    differences.push({ runs: [old.id, updated.id], unexpected, unknown, axisChanged: changed.includes(axis) });
  }
  return differences;
}

function acrossVersions(sample, before, after) {
  return sample.checks.map((check, i) => {
    const baseline = before.map(run => run?.checks[i].returned.status ?? 'unobserved');
    const candidate = after.map(run => run?.checks[i].returned.status ?? 'unobserved');
    const outcomes = [...baseline, ...candidate];
    let change;
    if (baseline.every(outcomeIsGood) && candidate.some(outcomeIsBad)) change = 'regressed';
    else if (outcomes.includes('unobserved')) change = 'unobserved';
    else if (baseline.every(outcomeIsBad) && candidate.every(outcomeIsGood)) change = 'fixed';
    else if (outcomes.every(outcomeIsGood)) change = 'kept-acceptable';
    else if (outcomes.every(outcomeIsBad)) change = 'still-wrong';
    else change = 'varied';
    return { ...check, baseline, candidate, change };
  });
}

function badRoots(trials, cases) {
  return trials.map(trial => new Set(cases.flatMap(sample => trial.get(sample.id).checks
    .filter(check => outcomeIsBad(check.returned.status)).map(check => check.root))).size);
}

function costRanges(baseline, candidate, cases) {
  const arms = [baseline, candidate].map(trials => trials.map(trial => cases.map(sample => trial.get(sample.id).run.costs)));
  return Object.fromEntries(['elapsedMs', 'toolCalls', 'modelTokens', 'humanActions'].map(key => {
    const totals = arms.map(trials => trials.map(runs => runs.every(costs => Object.hasOwn(costs, key))
      ? runs.reduce((sum, costs) => sum + costs[key], 0) : null));
    const [old, updated] = totals.map(arm => arm.includes(null) ? null : range(arm));
    return [key, {
      baseline: old,
      candidate: updated,
      change: !old || !updated ? 'unobserved'
        : updated.max < old.min ? 'lower' : updated.min > old.max ? 'higher' : 'overlapping',
    }];
  }));
}

function assessment({ eligible, controls, complete, roots, baseline, candidate, comparableCases, stableOutcomes }) {
  if (controls.length) return { status: 'conditions-differ' };
  if (roots.regressed.length) return { status: 'regression-observed' };
  if (!eligible.length) return { status: 'no-independent-holdout' };
  if (!complete) return { status: 'evidence-incomplete' };
  const old = range(badRoots(baseline, comparableCases));
  const updated = range(badRoots(candidate, comparableCases));
  const costs = costRanges(baseline, candidate, comparableCases);
  const result = { badRoots: { baseline: old, candidate: updated }, costs };
  if (baseline.length < 2 || candidate.length < 2) return { ...result, status: 'repeats-insufficient' };
  const spread = Math.max(old.max - old.min, updated.max - updated.min);
  if (old.min - updated.max > spread && roots.fixed.length) return { ...result, status: 'quality-gain-observed' };
  if (stableOutcomes && Object.values(costs).some(cost => cost.change === 'lower')
    && !Object.values(costs).some(cost => cost.change === 'higher')) {
    return { ...result, status: 'lower-measured-cost-at-same-outcomes' };
  }
  return { ...result, status: 'gain-unestablished' };
}

function readPrevious(value, cases) {
  if (value === undefined) return null;
  record(value, 'previous');
  const roots = list(value.roots, 'previous.roots').map(root => string(root, 'previous root'));
  const groups = list(value.groups, 'previous.groups').map(group => string(group, 'previous group'));
  requireThat(roots.length && groups.length, 'previous requires its roots and sample groups');
  const overlap = cases.filter(sample => groups.includes(sample.group) || sample.checks.some(check => roots.includes(check.root)));
  return {
    study: string(value.study, 'previous.study'),
    adoption: reference(value.adoption, 'previous adoption receipt'),
    overlappingCases: overlap.map(sample => sample.id),
    status: overlap.length ? 'task-not-distinct' : 'participation-and-effect-require-independent-review',
  };
}

export function compare(input, readJson) {
  requireThat(record(input, 'study').schema === 'kb.rsi.study/1', 'expected kb.rsi.study/1');
  requireThat(axes.includes(input.axis), 'invalid study.axis');
  const study = { ...input, criteria: reference(input.criteria, 'study.criteria') };
  const cases = criteria(study);
  const followup = readPrevious(study.previous, cases);
  const seen = { ids: new Set(), receipts: new Map() };
  const baseline = readTrials(study, 'baseline', cases, readJson, seen);
  const candidate = readTrials(study, 'candidate', cases, readJson, seen);
  const usedGroups = new Set(study.previous?.groups ?? []);
  for (const sample of cases) {
    if (sample.partition === 'used') usedGroups.add(sample.group);
  }
  const exposedGroups = new Set();
  for (const trial of [...baseline, ...candidate]) {
    for (const sample of cases) {
      if (trial.get(sample.id)?.exposure === 'assisted') exposedGroups.add(sample.group);
    }
  }

  const reports = cases.map(sample => {
    const old = baseline.map(trial => trial.get(sample.id));
    const updated = candidate.map(trial => trial.get(sample.id));
    const partition = usedGroups.has(sample.group) ? 'used'
      : exposedGroups.has(sample.group) ? 'assisted' : 'held-out';
    const controls = controlDifferences(old, updated, study.axis);
    const outcomesComplete = [...old, ...updated].every(result => result
      && result.checks.every(check => check.returned.status !== 'unobserved'));
    const coverageComplete = outcomesComplete && [...old, ...updated].every(result => result.exposure !== 'unknown');
    return {
      id: sample.id, group: sample.group, partition, controls, coverageComplete, outcomesComplete,
      baseline: old.map(summarizeRun), candidate: updated.map(summarizeRun),
      contrast: controls.length ? [] : acrossVersions(sample, old, updated),
    };
  });
  const eligible = reports.filter(sample => sample.partition === 'held-out');
  const complete = eligible.length > 0 && eligible.every(sample => sample.coverageComplete)
    && reports.every(sample => sample.outcomesComplete);
  const controls = reports.flatMap(sample => sample.controls);
  for (const [side, trials] of [['baseline', baseline], ['candidate', candidate]]) {
    const axisValues = new Set(trials.flatMap(trial => [...trial.values()]
      .map(result => result.run.conditions[study.axis])));
    if (axisValues.size > 1) controls.push({ side, axisValues: [...axisValues] });
  }
  const roots = rootChanges(eligible.flatMap(sample => sample.contrast));
  const guard = rootChanges(reports.flatMap(sample => sample.contrast));
  const stableOutcomes = eligible.every(sample => sample.contrast.every(check => {
    const statuses = [...check.baseline, ...check.candidate];
    return outcomeIsGood(statuses[0]) && statuses.every(status => status === statuses[0]);
  }));
  const measured = assessment({
    eligible, controls, complete, roots: { ...roots, regressed: guard.regressed },
    baseline, candidate, comparableCases: eligible, stableOutcomes,
  });
  const deployment = input.deployment === undefined ? null : reference(input.deployment, 'candidate deployment receipt');
  return {
    schema: 'kb.rsi.comparison/1',
    study: string(study.id, 'study.id'),
    axis: study.axis,
    trials: { baseline: baseline.length, candidate: candidate.length },
    execution: [...new Set(reports.flatMap(sample => [...sample.baseline, ...sample.candidate]
      .filter(Boolean).map(run => run.execution)))],
    coverage: { cases: reports.length, independentHoldout: eligible.length, complete },
    conditionDifferences: controls,
    ...measured,
    holdoutChanges: roots,
    observedRegressions: { roots: guard.regressed, serious: guard.seriousRegressions },
    deployment,
    followup,
    cases: reports,
  };
}
