import { digest } from '../shared/values.mjs';

export type Step = { item: string; input: string; revision: number };

export type Coverage = 'complete' | 'more' | 'limited' | 'unknown' | 'denied' | 'wrong_version';
export type Observation = { id: string; value: string; coverage: Coverage };
export type Query = Observation & { members: { id: string; value: string }[] };
export type Obligation = {
  id: string;
  claim: string;
  outcome: 'supported' | 'excluded' | 'unknown' | 'conflict';
  evidence?: string[];
  queries?: { id: string; complete?: boolean }[];
  predecessors?: string[];
  reasons?: string[];
};

export type Action = {
  id: string;
  item: string;
  kind: 'read' | 'agent' | 'review' | 'question' | 'receive';
  reason: string;
  equivalence: string;
  resolved?: boolean;
};
export type Intent = Action & { step: Step };
export type Reply = Step & {
  action: string;
  kind: 'observation' | 'suggestion' | 'displayed' | 'choice' | 'approved' | 'received' | 'reviewed';
  value: string;
};
type Event = { reply: Reply; equivalence: string; revision: number };
type Judgment = { id: string; key: string; outcome: Obligation['outcome']; reasons: string[] };
export type Checkpoint = {
  step: Step;
  authority?: string;
  judgments: Judgment[];
  actions: Intent[];
  events: Event[];
};
type Input = {
  step: Step;
  authority?: string;
  pauseQuestions?: boolean;
  deferJudgmentChanges?: boolean;
  /** Something read last time was not looked at again. What rested on it is kept, and neither counts as removed nor as unchanged. */
  partial?: boolean;
  obligations: Obligation[];
  observations?: Observation[];
  queries?: Query[];
  actions?: Action[];
  capabilities?: Action['kind'][];
  replies?: Reply[];
  stop?: 'cancelled' | 'budget';
};

const order = ['read', 'receive', 'review', 'agent', 'question'] as const;
const compatible: Record<Action['kind'], Reply['kind'][]> = {
  read: ['observation'], agent: ['suggestion'], review: ['reviewed'],
  question: ['displayed', 'choice', 'approved'], receive: ['received'],
};

export function classifyStep(current: Step, submitted: Step): 'ready' | 'stale_input' | 'competition' {
  if (submitted.item !== current.item || submitted.input !== current.input || submitted.revision > current.revision) {
    return 'stale_input';
  }
  return submitted.revision === current.revision ? 'ready' : 'competition';
}

const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const ordered = (items: string[]) => [...new Set(items)].sort();
const stepOf = ({ item, input, revision }: Step): Step => ({ item, input, revision });
const replyKey = (row: Reply) => JSON.stringify([row.item, row.input, row.revision, row.action, row.kind, row.value]);

function judgments({ obligations, observations = [], queries = [] }: Input): Judgment[] {
  const items = new Map(obligations.map(row => [row.id, row]));
  const observed = new Map(observations.map(row => [row.id, row]));
  const collected = new Map(queries.map(row => [row.id, row]));
  const done = new Map<string, Judgment>();
  const active = new Set<string>();
  const unavailable = (status?: Coverage) => !status || status === 'denied' || status === 'wrong_version';
  function visit(id: string): Judgment {
    if (done.has(id)) return done.get(id)!;
    const obligation = items.get(id);
    if (!obligation || active.has(id)) return { id, key: '', outcome: 'unknown',
      reasons: [obligation ? '前驱形成循环' : '前驱未取得'] };
    active.add(id);
    const reasons = [...obligation.reasons ?? []];
    const sources = ordered(obligation.evidence ?? []).map(ref => observed.get(ref));
    if (sources.some(row => row?.coverage !== 'complete')) reasons.push('独立依据未取齐');
    const sets = [...obligation.queries ?? []].sort((a, b) => compare(a.id, b.id)).map(dep => {
      const row = collected.get(dep.id);
      if (unavailable(row?.coverage) || dep.complete && row?.coverage !== 'complete') reasons.push('应核集合未取齐');
      return [dep.id, row?.coverage, unavailable(row?.coverage) ? undefined : row?.value,
        unavailable(row?.coverage) ? [] : row?.members.map(member => JSON.stringify([member.id, member.value])).sort()];
    });
    const predecessors = ordered(obligation.predecessors ?? []).map(visit);
    if (predecessors.some(row => row.outcome === 'unknown' || row.outcome === 'conflict')) reasons.push('前驱仍未核实');
    const outcome = reasons.length && obligation.outcome === 'supported' ? 'unknown' : obligation.outcome;
    const key = digest(JSON.stringify([obligation.claim, outcome, ordered(reasons),
      sources.map(row => [row?.id, row?.coverage, unavailable(row?.coverage) ? undefined : row?.value]),
      sets, predecessors.map(row => [row.id, row.key])]));
    const result = { id, key, outcome, reasons: ordered(reasons) };
    active.delete(id);
    done.set(id, result);
    return result;
  }
  return ordered([...items.keys()]).map(visit);
}

export function advance(previous: Checkpoint | undefined, input: Input) {
  if (previous?.step.item !== input.step.item || previous.authority !== input.authority) previous = undefined;
  const current = judgments(input);
  const prior = new Map(previous?.judgments.map(row => [row.id, row]));
  const reopened = input.deferJudgmentChanges ? [] : current
    .filter(row => prior.has(row.id) && prior.get(row.id)?.key !== row.key)
    .map(row => ({ id: row.id, reasons: row.reasons.length ? row.reasons : ['依据、集合、前驱或结果变化'] }));
  const missing = [...prior.values()].filter(row => !current.some(now => now.id === row.id));
  const removed = input.deferJudgmentChanges || input.partial ? [] : missing.map(row => row.id);
  const actions = (input.actions ?? []).filter(row => (input.capabilities ?? []).includes(row.kind))
    .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || compare(a.id, b.id));
  const scope = new Map(actions.map(row => [row.id, row]));
  const suspended = input.pauseQuestions ? (previous?.actions ?? []).filter(row =>
    row.kind === 'question' && !scope.has(row.id)).map(row => ({ ...row, reason: '' })) : [];
  const retained = new Map([...actions, ...suspended].map(row => [row.id, row.equivalence]));
  const events = previous?.events.filter(event => retained.get(event.reply.action) === event.equivalence) ?? [];
  const results = [];
  let step = stepOf(input.step);
  for (const reply of input.replies ?? []) {
    const action = previous?.actions.find(row => row.id === reply.action);
    const questionReply = action?.kind === 'question' && compatible.question.includes(reply.kind);
    const currentInput = questionReply || reply.input === step.input;
    const replay = currentInput && events.find(event => replyKey(event.reply) === replyKey(reply));
    if (replay) {
      results.push({ action: reply.action, kind: reply.kind, state: 'replay', revision: replay.revision });
      continue;
    }
    const validity = currentInput ? classifyStep(action?.step ?? step, reply) : 'stale_input';
    if (validity !== 'ready' || !action || action.equivalence !== scope.get(reply.action)?.equivalence) {
      results.push({ action: reply.action, kind: reply.kind, state: validity === 'competition' ? validity : 'stale_input' });
      continue;
    }
    if (events.some(event => event.reply.action === reply.action && event.reply.kind === reply.kind)) {
      results.push({ action: reply.action, kind: reply.kind, state: 'competition' });
      continue;
    }
    if (!compatible[action.kind].includes(reply.kind)) {
      results.push({ action: reply.action, kind: reply.kind, state: 'rejected' });
      continue;
    }
    step = { ...step, revision: step.revision + 1 };
    events.push({ reply, equivalence: action.equivalence, revision: step.revision });
    results.push({ action: reply.action, kind: reply.kind, state: 'accepted', revision: step.revision });
  }
  const intents = actions.map(action => {
    const prior = previous?.actions.find(row => row.id === action.id && row.equivalence === action.equivalence);
    return { ...action, step: prior && (action.kind === 'question' || prior.step.input === step.input) ? prior.step : step };
  });
  const remaining = intents.filter(action => !action.resolved && !events.some(({ reply }) => reply.action === action.id &&
    (action.kind !== 'question' || ['displayed', 'choice', 'approved'].includes(reply.kind))));
  const waiting = intents.some(action => action.kind === 'question' && !action.resolved &&
    events.some(({ reply }) => reply.action === action.id && reply.kind === 'displayed') &&
    !events.some(({ reply }) => reply.action === action.id && ['choice', 'approved'].includes(reply.kind)));
  const stop = input.stop ?? (remaining.length ? 'actionable' : waiting ? 'waiting_decision' :
    current.some(row => row.outcome === 'conflict') ? 'conflict' :
    current.some(row => row.outcome === 'unknown') ? 'limited' : 'complete');
  const checkpoint: Checkpoint = {
    step, authority: input.authority,
    judgments: input.deferJudgmentChanges ? previous?.judgments ?? [] : input.partial ? [...current, ...missing] : current,
    actions: [...intents, ...suspended], events,
  };
  return { checkpoint, reopened, removed, receipts: results, next: input.stop ? [] : remaining, stop };
}
