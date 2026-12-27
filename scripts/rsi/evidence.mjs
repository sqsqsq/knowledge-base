import { isDeepStrictEqual } from 'node:util';

const conditionKeys = [
  'input', 'sources', 'kb', 'method', 'guidance', 'model', 'host', 'configuration', 'permissions', 'tools', 'budget',
];
const traceVerdicts = ['matches', 'differs', 'unclear'];
const outcomes = ['correct', 'incorrect', 'reasonable-unknown', 'unjustified-unknown'];
const origins = ['model', 'neutral-tool', 'tool-alert', 'external-hint', 'manual', 'unknown'];
const costKeys = ['elapsedMs', 'toolCalls', 'modelTokens', 'humanActions'];

export function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}

export function record(value, label) {
  requireThat(value && typeof value === 'object' && !Array.isArray(value), label + ' must be an object');
  return value;
}

export function string(value, label) {
  requireThat(typeof value === 'string' && value.trim(), label + ' must be a nonempty string');
  return value;
}

export function list(value, label) {
  requireThat(Array.isArray(value), label + ' must be an array');
  return value;
}

export function index(values, key, label) {
  const byId = new Map();
  for (const entry of list(values, label)) {
    const id = string(record(entry, label)[key], label + '.' + key);
    requireThat(!byId.has(id), label + ' has duplicate ' + id);
    byId.set(id, entry);
  }
  return byId;
}

export function reference(value, label) {
  record(value, label);
  return { ref: string(value.ref, label + '.ref'), revision: string(value.revision, label + '.revision') };
}

export function readRun(input) {
  requireThat(record(input, 'run').schema === 'kb.rsi.run/1', 'expected kb.rsi.run/1');
  const id = string(input.id, 'run.id');
  const sample = string(input.case, 'run.case');
  const actor = string(input.actor, 'run.actor');
  requireThat(['synthetic', 'replay', 'live'].includes(input.execution), 'invalid run.execution');
  const task = record(input.task, 'run.task');
  const question = string(task.question, 'task.question');
  const commitments = list(task.commitments, 'task.commitments').map(item => string(item, 'commitment'));
  const conditions = record(input.conditions, 'run.conditions');
  for (const key of Object.keys(conditions)) {
    requireThat(conditionKeys.includes(key), 'unknown condition ' + key);
  }
  for (const key of conditionKeys) {
    if (conditions[key] !== null) string(conditions[key], 'conditions.' + key);
  }
  const stages = [...index(input.stages, 'id', 'run.stages').values()].map(stage => {
    const artifact = stage.artifact === null ? null : reference(stage.artifact, stage.id + '.artifact');
    const excerpt = stage.excerpt === undefined ? undefined : string(stage.excerpt, stage.id + '.excerpt');
    requireThat(artifact || excerpt === undefined, stage.id + ' has an excerpt without an artifact');
    return { id: stage.id, artifact, ...(excerpt === undefined ? {} : { excerpt }) };
  });
  const first = stages.findIndex(stage => stage.id === 'first-answer');
  const returned = stages.findIndex(stage => stage.id === 'returned');
  requireThat(first >= 0 && returned > first, 'run requires first-answer followed by returned');
  const costs = record(input.costs ?? {}, 'run.costs');
  for (const [key, value] of Object.entries(costs)) {
    requireThat(costKeys.includes(key) && Number.isSafeInteger(value) && value >= 0, 'invalid cost ' + key);
  }
  return { id, case: sample, actor, execution: input.execution, task: { question, commitments }, conditions, stages, costs };
}

export function brief(run) {
  return {
    schema: 'kb.rsi.brief/1',
    run: run.id,
    case: run.case,
    execution: run.execution,
    task: run.task,
    conditions: run.conditions,
    stages: run.stages,
    missing: run.stages.filter(stage => !stage.artifact).map(stage => stage.id),
    request: '从原任务和实际原件复查哪里可能改变了结果。说明现有证据能判到哪一步、什么观察会推翻你的解释，以及是否需要试改。可以补查或保持原样。',
  };
}

export function readReview(input, run) {
  requireThat(record(input, 'review').schema === 'kb.rsi.review/1', 'expected kb.rsi.review/1');
  requireThat(input.run === run.id, 'review.run does not match ' + run.id);
  const reviewer = string(input.reviewer, 'review.reviewer');
  requireThat(reviewer !== run.actor, 'reviewer must differ from the run actor');
  const stages = index(input.stages ?? [], 'stage', 'review.stages');
  const checks = index(input.checks ?? [], 'id', 'review.checks');
  for (const id of stages.keys()) {
    requireThat(run.stages.some(stage => stage.id === id), 'review names unknown stage ' + id);
  }
  return { reviewer, stages, checks };
}

function readJudgment(observation, stage, accepted) {
  if (!stage.artifact) return { status: 'unobserved', reason: 'artifact-missing' };
  if (!observation) return { status: 'unobserved', reason: 'review-missing', artifact: stage.artifact };
  requireThat(accepted.includes(observation.status), 'invalid observation at ' + stage.id);
  const artifact = reference(observation.artifact, stage.id + ' reviewed artifact');
  if (!isDeepStrictEqual(artifact, stage.artifact)) {
    return { status: 'unobserved', reason: 'artifact-mismatch', artifact: stage.artifact, reviewedArtifact: artifact };
  }
  if (!observation.witness) return { status: 'unobserved', reason: 'witness-missing', artifact };
  const witness = reference(observation.witness, stage.id + ' witness');
  if (isDeepStrictEqual(artifact, witness)) return { status: 'unobserved', reason: 'witness-is-artifact', artifact };
  return { status: observation.status, artifact, witness };
}

export function locate(run, review) {
  const stages = run.stages.map(stage => ({
    id: stage.id, ...readJudgment(review.stages.get(stage.id), stage, traceVerdicts),
  }));
  const first = stages.findIndex(stage => stage.status === 'differs');
  const before = first === -1 ? stages : stages.slice(0, first);
  const gaps = before.filter(stage => ['unobserved', 'unclear'].includes(stage.status));
  const after = before.findLast(stage => stage.status === 'matches')?.id ?? null;
  return {
    run: run.id,
    execution: run.execution,
    stages,
    firstProvenDifference: first === -1 ? null : {
      after,
      at: stages[first].id,
      exact: after !== null && gaps.length === 0,
      earlierGaps: gaps.map(stage => stage.id),
    },
    status: first >= 0 ? 'difference-observed' : gaps.length ? 'incomplete' : 'no-difference-observed',
  };
}

export function readOutcomes(run, review, id) {
  const check = review.checks.get(id);
  const at = id => run.stages.find(stage => stage.id === id);
  const first = readJudgment(check?.first, at('first-answer'), outcomes);
  const returned = readJudgment(check?.returned, at('returned'), outcomes);
  const events = list(check?.events ?? [], 'events for ' + id).map(event => {
    requireThat(origins.includes(record(event, 'event').origin), 'invalid discovery origin');
    return { origin: event.origin, witness: reference(event.witness, 'discovery witness') };
  });
  return { first, returned, firstDiscovery: events[0] ?? null, events };
}
