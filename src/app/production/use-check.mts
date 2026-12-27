import { advance, type Action, type Coverage, type Obligation, type Reply } from '../../investigation/advance.mjs';
import type { TrialQuestion } from '../../ports/try-read.mjs';
import {
  useCheckProtocol, type UseCheckAdvanceInput, type UseCheckBinding, type UseCheckFeedback, type UseCheckItem,
  type UseCheckPage, type UseCheckRun, type UseCheckSummary,
} from '../../ports/use-check.mjs';
import { canonical, canonicalDigest, Problem } from '../../shared/values.mjs';
import { fitsJson, reviewPage, validateReviewOutput } from './review-output.mjs';

export type UseCheckProgress = {
  capabilities?: readonly Action['kind'][];
  actions?: readonly (Pick<Action, 'kind' | 'reason'> & { id: string })[];
  equivalences?: Readonly<Record<string, string>>;
  groups?: Readonly<Record<string, string>>;
  compared?: readonly string[];
  cursor?: string;
  stop?: 'cancelled' | 'budget';
  coverage?: Coverage;
};

const goalId = 'use-check:scope';
const pendingId = 'use-check:pending';
const notesId = 'use-check:notes';
const shortLimit = 24 * 1024;

function contextId({ workspace, task, subject }: UseCheckBinding) {
  return canonicalDigest([workspace, task, subject]);
}

const limited = (coverage: Coverage, stop: UseCheckSummary['stop'] = 'limited'): UseCheckSummary =>
  ({ v: useCheckProtocol, stop, coverage, more: false });

function itemBasis(item: UseCheckItem) {
  const { id, kind, basis, observation, support, coverage, refs, point, input, position,
    before, after, outcome, questionId } = item;
  return canonical([id, kind, basis, observation, support, coverage, [...new Set(refs)].sort(),
    point, input, position, before, after, outcome, questionId]);
}

function outcomeOf(item: UseCheckItem): Obligation['outcome'] {
  if (item.outcome === 'conflict') return 'conflict';
  const grounded = item.coverage === 'complete' && item.support !== 'unknown' && item.refs.length > 0 &&
    item.observation !== 'incomplete' && item.observation !== 'unobserved';
  return grounded ? item.outcome ?? 'unknown' : 'unknown';
}

function sortByGroup(items: Iterable<UseCheckItem>, groups?: Readonly<Record<string, string>>) {
  const order = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;
  const rows = [...items].map(item => ({ item, group: groups?.[item.id] ??
    canonical([item.kind, item.basis, item.point, item.observation, item.outcome]) }));
  rows.sort((left, right) => order(left.group, right.group) || order(left.item.id, right.item.id));
  const sourceLocations = new Map<string, { location: string; item: UseCheckItem }>();
  let witnesses: UseCheckItem[] = [];
  for (const { group, item } of rows) {
    if (item.kind !== 'source' || item.basis !== 'source' || item.observation !== 'different') continue;
    const { position } = item;
    const location = position ? canonical([position.source, position.path, position.snapshot, position.lines]) : item.refs[0];
    if (!location) continue;
    const first = sourceLocations.get(group);
    if (first && location !== first.location) {
      witnesses = [first.item, item];
      break;
    }
    if (!first) sourceLocations.set(group, { location, item });
  }
  return { ordered: rows.map(row => row.item), witnesses,
    representatives: rows.filter((row, i) => row.group !== rows[i - 1]?.group).map(row => row.item) };
}

function shortValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return value.slice(0, 220);
  if (value === null || typeof value !== 'object') return value;
  if (depth === 5) return undefined;
  if (Array.isArray(value)) return value.slice(0, 3).map(entry => shortValue(entry, depth + 1));
  const entries = Object.entries(value).filter(([key]) => key !== 'original').slice(0, 8);
  if (!entries.length && Object.hasOwn(value, 'original')) entries.push(['original', (value as Record<string, unknown>).original]);
  return Object.fromEntries(entries.map(([key, entry]) => [key, shortValue(entry, depth + 1)]));
}

function shortItems(ordered: UseCheckItem[], representatives: UseCheckItem[], witnesses: UseCheckItem[], notes?: UseCheckItem) {
  const perItem = Math.floor((shortLimit - 128) / 6);
  const isDifference = (item: UseCheckItem) => item.observation === 'different' || item.observation === 'missing';
  const authorRead = (item: UseCheckItem) => item.basis === 'author_check' && item.kind === 'readback';
  const natural = (item: UseCheckItem) => authorRead(item) &&
    typeof item.after === 'object' && item.after !== null && 'route' in item.after && item.after.route === 'natural';
  const first = [
    ordered.find(item => item.kind !== 'source' && isDifference(item)) ?? ordered.find(isDifference),
    ...witnesses,
    ordered.find(item => item.outcome === 'supported' && item.observation === 'present') ??
      ordered.find(item => item.kind === 'contract' && item.observation === 'present' && item.support === 'literal' &&
        item.before !== undefined && item.after !== undefined),
    ordered.find(natural) ?? ordered.find(item => authorRead(item) && !!item.questionId && !item.point) ??
      ordered.find(authorRead),
    notes,
    ordered.find(item => item.kind === 'source'),
  ];
  const result: UseCheckItem[] = [];
  const indices = new Map(ordered.map((item, i) => [item.id, i]));
  for (const item of new Set([...first, ...representatives])) {
    if (!item) continue;
    const { id, kind, basis, observation, support, summary, refs, questionId, coverage, outcome } = item;
    const short: UseCheckItem = { id, kind, basis, observation, support, summary: summary.slice(0, 420), refs: [],
      questionId, coverage, outcome };
    const add = <K extends keyof UseCheckItem>(key: K, value: UseCheckItem[K]) => {
      if (value !== undefined && fitsJson({ ...short, [key]: value }, perItem)) short[key] = value;
    };
    add('position', item.position);
    for (const ref of refs.slice(0, 2)) add('refs', [...short.refs, ref]);
    add('point', item.point);
    if (!short.position && !short.refs.length && (item.position || refs.length)) {
      short.summary += ' 可到 /items/' + indices.get(id) + ' 查看本条的完整定位。';
    }
    const before = shortValue(item.before);
    const after = shortValue(item.after);
    if (fitsJson([before, after], 1400)) {
      add('before', before);
      add('after', after);
    } else {
      for (const [key, value] of [['before', before], ['after', after]] as const) {
        if (fitsJson(value, 700)) add(key, value);
        else if (value && typeof value === 'object' && !Array.isArray(value)) {
          const small: Record<string, unknown> = {};
          for (const [field, entry] of Object.entries(value)) {
            if (fitsJson({ ...small, [field]: entry }, 700)) small[field] = entry;
          }
          if (Object.keys(small).length) add(key, small);
        }
      }
    }
    add('input', item.input);
    if (fitsJson([...result, short], shortLimit)) result.push(short);
    if (result.length >= 6) break;
  }
  return result;
}

export function advanceUseCheck(input: UseCheckAdvanceInput & UseCheckProgress): UseCheckRun {
  if (input.coverage === 'denied' || input.coverage === 'wrong_version') {
    return { summary: limited(input.coverage, input.coverage === 'wrong_version' ? 'stale_input' : 'limited'), items: [] };
  }
  const { binding, at, remaining, sourceCursor, pendingQuestions, feedback, pendingSources } = input;
  const feedbackQueue = feedback && (feedback.pending.length || feedback.nextCursor) ? feedback : undefined;
  const work = {
    sourceCursor,
    pendingQuestions: pendingQuestions?.length ? pendingQuestions : undefined,
    pendingSources: pendingSources?.length ? pendingSources : undefined,
    feedback: feedbackQueue && { version: feedbackQueue.version, pending: feedbackQueue.pending, nextCursor: feedbackQueue.nextCursor },
  };
  const resumable = Object.values(work).some(value => value !== undefined);
  const item = contextId(binding);
  const fingerprint = canonicalDigest([binding.revision, input.input]);
  const successor = resumable ? canonicalDigest(['use-check:continue', item, binding.scope, at, fingerprint, remaining, work]) : undefined;
  const canContinue = !!successor && successor !== input.cursor;
  const { previous } = input;
  const prior = previous?.checkpoint?.step.item === item && previous.checkpoint.authority === binding.scope
    ? previous : undefined;
  const previousStep = prior?.checkpoint?.step;
  if (input.cursor !== undefined && (!prior?.summary.nextCursor || input.cursor !== prior.summary.nextCursor ||
      prior.summary.at !== at || previousStep?.input !== fingerprint)) {
    throw new Problem('stale_input', '复核输入或权限已变化，请从当前版本接续');
  }

  const facts = new Map<string, UseCheckItem>();
  const equivalents: Record<string, string> = Object.create(null);
  const priorComparisons = new Set(prior?.comparisons);
  const compared = new Set(input.compared);
  const sameInput = previousStep?.input === fingerprint;
  for (const fact of prior?.items ?? []) {
    if (fact.id === notesId) continue;
    const currentKey = input.equivalences?.[fact.id];
    if (sameInput || prior?.view === binding.revision && currentKey !== undefined &&
        currentKey === prior.equivalents?.[fact.id]) {
      facts.set(fact.id, fact);
      if (priorComparisons.has(fact.id)) compared.add(fact.id);
      if (prior?.equivalents?.[fact.id] !== undefined) equivalents[fact.id] = prior.equivalents[fact.id]!;
    }
  }
  let clipped = false;
  for (const fact of input.items) {
    if (fact.coverage === 'denied' || fact.coverage === 'wrong_version') {
      facts.delete(fact.id);
      delete equivalents[fact.id];
      compared.delete(fact.id);
      clipped = true;
      continue;
    }
    const key = input.equivalences?.[fact.id];
    if (key === undefined) delete equivalents[fact.id];
    else equivalents[fact.id] = key;
    const currentFact = { ...fact, outcome: outcomeOf(fact) };
    const former = facts.get(fact.id);
    if (former && itemBasis(former) !== itemBasis(currentFact) && !input.compared?.includes(fact.id)) {
      compared.delete(fact.id);
    }
    facts.set(fact.id, currentFact);
  }

  const obligations: Obligation[] = [];
  const observations = [];
  const effective = new Map<string, string>();
  for (const fact of facts.values()) {
    const outcome = outcomeOf(fact);
    const claim = itemBasis(fact);
    const equivalence = canonicalDigest([binding.scope, equivalents[fact.id] ?? fingerprint, claim]);
    effective.set(fact.id, equivalence);
    if (fact.coverage && fact.support !== 'unknown' && fact.refs.length) {
      observations.push({ id: fact.id, value: claim, coverage: fact.coverage });
    }
    obligations.push({ id: fact.id, claim: equivalence, outcome,
      ...(fact.coverage && fact.support !== 'unknown' && fact.refs.length ? { evidence: [fact.id] } : {}) });
  }
  if (!obligations.length) obligations.push({ id: goalId, claim: goalId, outcome: 'unknown',
    reasons: ['当前目标尚无可核的使用范围'] });
  if (clipped || input.coverage && input.coverage !== 'complete' ||
      remaining === null || remaining > 0 || resumable) {
    obligations.push({ id: pendingId, claim: pendingId, outcome: 'unknown',
      reasons: [resumable && !canContinue ? '续批没有推进剩余范围' : '还有范围未核'] });
  }

  const actions: Action[] = (input.actions ?? []).filter(action => effective.has(action.id)).map(action => ({
    ...action, item: action.id, equivalence: effective.get(action.id)!,
  }));
  if (canContinue) actions.push({ id: pendingId, item: pendingId, kind: 'read', reason: '继续核对本次未取齐的材料',
    equivalence: canonicalDigest([fingerprint, work, remaining]) });

  const replies: Reply[] = [];
  if (sameInput) for (const note of input.notes ?? []) {
    const action = prior?.checkpoint?.actions.find(action => action.id === note.id && action.kind === 'agent');
    if (action && actions.some(next => next.id === action.id && next.equivalence === action.equivalence)) {
      replies.push({ ...action.step, action: action.id, kind: 'suggestion',
        value: canonical([note.judgment, note.reason, note.refs]) });
    }
  }
  const step = { item, input: fingerprint, revision: previousStep?.revision ?? 0 };
  const progress = advance(prior?.checkpoint, { step, authority: binding.scope, obligations, observations, actions,
    capabilities: [...new Set([...(input.capabilities ?? []), ...canContinue ? ['read' as const] : []])],
    replies, stop: input.stop });

  const { ordered, representatives, witnesses } = sortByGroup(facts.values(), input.groups);
  const comparisons = ordered.filter(fact => fact.observation !== 'incomplete' && fact.observation !== 'unobserved' &&
    fact.support !== 'unknown' && fact.refs.length > 0 &&
    (compared.has(fact.id) || fact.before !== undefined && fact.after !== undefined)).map(fact => fact.id);
  const notes = input.notes?.map(note => {
    const receipt = progress.receipts.find(row => row.action === note.id);
    const applied = receipt?.state === 'accepted' || receipt?.state === 'replay';
    return { id: note.id, judgment: note.judgment, status: applied ? 'suggestion' : 'not_applied',
      reason: applied ? undefined : !sameInput ? '复核输入已变化' :
        receipt?.state === 'competition' ? '同一动作已收过说明' : '当前没有可接续的对应动作' };
  });
  const notesItem: UseCheckItem | undefined = notes?.length ? {
    id: notesId, kind: 'task', basis: 'author_check', observation: 'present', support: 'unknown', refs: [],
    summary: notes.some(note => note.status === 'not_applied') ?
      '部分说明未进入本次判断，原因见本项明细。说明不改变事实和覆盖。' :
      '说明作为建议保留，原判断仍按事实和覆盖核对。',
    after: { notes },
  } : undefined;
  const details = notesItem ? [...ordered, notesItem] : ordered;
  const next = new Map<string, NonNullable<UseCheckSummary['next']>[number]>();
  for (const action of progress.next) {
    const key = canonical([action.kind, action.reason]);
    const group = next.get(key);
    if (group) {
      if (group.items.length < 8) group.items.push(action.item);
    } else if (next.size < 4) next.set(key, { kind: action.kind, reason: action.reason.slice(0, 384), items: [action.item] });
  }
  const nextCursor = canContinue && progress.stop !== 'cancelled' ? successor : undefined;
  const shortlist = shortItems(details, representatives, witnesses, notesItem);
  const detail = new Map(details.map(fact => [fact.id, fact]));
  const moreDetails = shortlist.length < details.length ||
    shortlist.some(fact => canonical(fact) !== canonical(detail.get(fact.id)));
  const coverage: Coverage = progress.stop === 'complete' ? 'complete' :
    nextCursor ? 'more' : ordered.length ? 'limited' : 'unknown';
  const result: UseCheckRun = {
    summary: {
      v: useCheckProtocol, subject: binding.subject.kind, at, stop: progress.stop as UseCheckSummary['stop'], coverage,
      counts: {
        observed: ordered.length,
        compared: comparisons.length,
        unresolved: progress.checkpoint.judgments.filter(row => row.outcome === 'unknown' || row.outcome === 'conflict').length,
        remaining,
      },
      items: shortlist, next: [...next.values()], more: !!nextCursor || moreDetails, nextCursor,
    },
    items: details, checkpoint: progress.checkpoint, sourceCursor, pendingQuestions, feedback: feedbackQueue, pendingSources,
    view: binding.revision, equivalents, comparisons,
  };
  return result;
}

export function useCheckPage(binding: UseCheckBinding, run: UseCheckRun, options: UseCheckPage) {
  if (!run.summary.at || run.checkpoint?.step.item !== contextId(binding) || run.checkpoint.authority !== binding.scope) {
    throw new Problem('out_of_scope', '当前未获准读取此使用复核');
  }
  if (run.view !== binding.revision) throw new Problem('stale_input', '复核输入已变化，请从当前版本接续');
  validateReviewOutput(options);
  if (!/^\/items(?:\/(?:0|[1-9]\d*))?$/.test(options.section)) {
    throw new Problem('invalid_arguments', '使用复核只支持 /items 或单个项目的明细');
  }
  const pin = canonicalDigest(['use-check:details', binding, run.summary.at, run.items]);
  return reviewPage({ workspace: binding.workspace, task: binding.task, result: 'ok', items: run.items }, options, pin);
}

export function actualUseCheckItems(binding: UseCheckBinding, feedback: readonly UseCheckFeedback[]): UseCheckItem[] {
  return feedback.flatMap(row => {
    if (row.coverage === 'denied' || row.coverage === 'wrong_version' || !row.receipt) return [];
    const { projection, input, point } = row;
    const observed = row.version && row.location && projection && projection.state !== 'unobserved';
    const observation = !observed ? 'unobserved' : projection.state === 'missing' && row.coverage !== 'complete'
      ? 'incomplete' : projection.state;
    return [{
      id: canonicalDigest(['use-check:actual', contextId(binding), binding.scope, row.id, row.receipt, row.version, point, input, row.location,
        row.knownAt, row.eventAt, projection?.slot]),
      kind: 'readback', basis: 'actual', observation, support: observed ? 'literal' : 'unknown',
      summary: observation === 'present' ? '实际回执记录了该值已在读取位置出现' :
        observation === 'missing' ? '实际回执在已核读取位置未取得值' : '实际回执仅支持局部观察，还需核实版本、位置或取值',
      refs: [...new Set([row.receipt, ...row.refs ?? []])], point, input, coverage: row.coverage ?? 'unknown',
      after: { version: row.version, knownAt: row.knownAt, eventAt: row.eventAt, location: row.location, projection },
    } satisfies UseCheckItem];
  });
}

type Predecessor = { workspace: string; task: string; questions: readonly TrialQuestion[] };

export function predecessorUseCheckQuestions(binding: Pick<UseCheckBinding, 'workspace' | 'task'>, previous: string | undefined,
    source: Predecessor | undefined, applicable: (question: TrialQuestion) => boolean): TrialQuestion[] {
  if (!previous || !source || binding.workspace !== source.workspace || source.task !== previous || source.task === binding.task) return [];
  return source.questions.filter(applicable).map(({ id, question, role, purpose, inputs }) => ({
    id, question, role, purpose, ...(inputs === undefined ? {} : { inputs: structuredClone(inputs) }),
  }));
}
