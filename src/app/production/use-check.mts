import { advance, type Action, type Coverage, type Obligation, type Reply } from '../../investigation/advance.mjs';
import { object } from '../../knowledge/model/semantics.mjs';
import { unversionedRef } from '../../knowledge/projection/formal-identity.mjs';
import type { TrialQuestion } from '../../ports/try-read.mjs';
import {
  useCheckProtocol, type UseCheckAdvanceInput, type UseCheckBinding, type UseCheckFeedback, type UseCheckItem,
  type UseCheckNext, type UseCheckObservation, type UseCheckPage, type UseCheckProbe, type UseCheckProbeSite,
  type UseCheckRun, type UseCheckSummary,
} from '../../ports/use-check.mjs';
import { canonical, canonicalDigest, Problem } from '../../shared/values.mjs';
import { exitDependency } from './source-discovery.mjs';
import { fitsJson, reviewPage, reviewStartCursor, validateReviewOutput } from './review-output.mjs';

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
const summaryLimit = 32 * 1024;
export const actionReasonLimit = 384;
const actionGroupLimit = 4;
type Direction = NonNullable<UseCheckProbe['direction']>;
const directionLabels: Record<Direction, string> = {
  input: '取值', effect: '后果', alternative: '其它产出', caller: '使用方',
};

export type PreciseSourceSelection = { ref: string; probe: string; item: string; pending?: string };

export function preciseSourceSelection(item: UseCheckItem): PreciseSourceSelection | undefined {
  const selection = object(item.after) ? item.after.preciseSelection : undefined;
  return object(selection) && typeof selection.ref === 'string' && typeof selection.probe === 'string' &&
    typeof selection.item === 'string' ? { ref: selection.ref, probe: selection.probe, item: selection.item,
      pending: typeof selection.pending === 'string' ? selection.pending : undefined } : undefined;
}

type VersionInquiry = UseCheckItem & {
  after: Record<string, unknown> & { versionStatus: 'no_current_match' | 'unverified_scope' };
};

export function isVersionInquiry(item: UseCheckItem): item is VersionInquiry {
  return item.kind === 'source' && object(item.after) &&
    (item.after.versionStatus === 'no_current_match' || item.after.versionStatus === 'unverified_scope');
}

function oldCommitment(item: UseCheckItem) {
  const { before } = item;
  if (!isVersionInquiry(item) || !object(before) || !item.refs.length ||
      typeof before.ref !== 'string' || !before.ref || typeof before.text !== 'string' || !before.text.trim()) return;
  return { ref: before.ref, text: before.text, clipped: before.clipped === true || undefined };
}

function linkedReread(items: readonly UseCheckItem[], version?: UseCheckItem) {
  const preferred = new Set(version?.refs.map(unversionedRef));
  const visible = new Set(preferred);
  for (const item of items) if (item.kind === 'readback' && item.basis === 'author_check') {
    for (const ref of item.refs) visible.add(unversionedRef(ref));
  }
  let first: UseCheckItem | undefined;
  let linked: UseCheckItem | undefined;
  let changed: UseCheckItem | undefined;
  for (const item of items) {
    if (item.kind !== 'source' || item.observation !== 'present' || item.support !== 'literal' ||
        !item.position || !object(item.after) || typeof item.after.original !== 'string' ||
        typeof item.after.predecessorEvidence !== 'string') continue;
    const evidence = unversionedRef(item.after.predecessorEvidence);
    if (!visible.has(evidence)) continue;
    const matchesVersion = preferred.has(evidence);
    if (item.after.versionStatus === 'changed_fragment') {
      if (matchesVersion) return item;
      changed ??= item;
    }
    if (matchesVersion) linked ??= item;
    first ??= item;
  }
  return changed ?? linked ?? first;
}

function appendVersionAssociations(former: UseCheckItem, current: UseCheckItem) {
  if (!isVersionInquiry(former) || !isVersionInquiry(current) || former.after.versionStatus !== current.after.versionStatus ||
      typeof former.after.version !== 'string' || former.after.version !== current.after.version ||
      !Array.isArray(former.after.associations) || !Array.isArray(current.after.associations)) return current;
  const associations = new Map([...former.after.associations, ...current.after.associations]
    .map((row: unknown) => [canonical(row), row]));
  const confirmed = [former.after.predecessorEvidence, current.after.predecessorEvidence]
    .flatMap(value => Array.isArray(value) ? value.filter((ref: unknown): ref is string => typeof ref === 'string') : []);
  return { ...current, before: former.before, summary: former.summary,
    refs: [...new Set([...former.refs, ...current.refs])],
    after: { ...current.after, associations: [...associations.values()],
      ...(confirmed.length ? { predecessorEvidence: [...new Set(confirmed)] } : {}) } };
}

export function presentUseCheck(summary: UseCheckSummary, showSuggestions: boolean): UseCheckSummary {
  const { items: fullItems, next: fullActions, ...heading } = summary;
  let items = fullItems;
  if (fullItems && !fitsJson(fullItems, shortLimit)) {
    items = [];
    for (const item of fullItems) if (fitsJson([...items, item], shortLimit)) items.push(item);
  }
  const visible = new Set(items?.map(item => item.id));
  let actions = fullActions?.filter(action => showSuggestions || action.kind !== 'agent' && action.kind !== 'question');
  function project(): UseCheckSummary {
    const next = actions?.flatMap(action => {
      const locate = heading.at ? action.locate?.filter(row => action.items.includes(row.id)) : undefined;
      const locatable = new Set(locate?.map(row => row.id));
      const targets = action.items.filter(id => visible.has(id) || locatable.has(id));
      if (!targets.length && !(action.kind === 'read' && !action.items.length && heading.nextCursor)) return [];
      return [{ ...action, reason: action.reason.slice(0, actionReasonLimit).toWellFormed(), items: targets, locate }];
    });
    return { ...heading, more: heading.more || !!heading.at && items !== fullItems, next, items };
  }

  let result = project();
  // Leave the continuation cursor available even when its action does not fit.
  while (!fitsJson(result, summaryLimit) && actions?.length) {
    actions = actions.slice(0, -1);
    result = project();
  }
  return result;
}

function shortActions(active: readonly Action[], proposed: readonly Action[], facts: ReadonlyMap<string, UseCheckItem>,
    nextCursor: string | undefined, continuing: boolean) {
  const next = new Map<string, UseCheckNext>();
  function add(action: Action) {
    if (action.id === pendingId) {
      if (nextCursor) next.set(pendingId, { kind: 'read', reason: action.reason, items: [] });
      return;
    }
    const key = canonical([action.kind, action.reason]);
    const group = next.get(key);
    if (group) {
      if (group.items.length < 8) group.items.push(action.item);
    } else if (next.size < actionGroupLimit) {
      next.set(key, { kind: action.kind, reason: action.reason.slice(0, actionReasonLimit), items: [action.item] });
    }
  }

  const activeIds = new Set(active.map(action => action.id));
  const grouped = new Set<string>();
  const directions = new Map<Direction, { action: Action; target: UseCheckProbeSite; local: boolean }>();
  let primary: Action | undefined;
  let exactLead = false;
  let secondary: Action | undefined;
  let versionInquiry: Action | undefined;
  // Use the caller's order for display while taking work and resolution from the checkpoint.
  for (const action of proposed) {
    if (action.kind !== 'agent' || !activeIds.has(action.id)) continue;
    const fact = facts.get(action.item);
    if (fact && isVersionInquiry(fact)) {
      grouped.add(action.id);
      if (oldCommitment(fact)) versionInquiry ??= action;
      continue;
    }
    if (!exactLead && fact && preciseSourceSelection(fact)) {
      primary = action;
      exactLead = true;
    }
    const probe = fact?.probe;
    if (fact?.kind !== 'source' || fact.observation !== 'present' || !probe?.sites.length) continue;
    primary ??= action;
    if (!probe.direction) continue;
    const target = probe.sites[1] ?? probe.sites[0]!;
    grouped.add(action.id);
    const local = probe.sites.length === 1;
    const former = directions.get(probe.direction);
    const replacesPrimary = former?.action.id === primary.id;
    if (!former || (exactLead && action.id === primary.id) ||
        (former.local && !local && (!replacesPrimary || (continuing && !exactLead)))) {
      directions.set(probe.direction, { action, target, local });
      if (replacesPrimary) primary = action;
    }
  }

  if ((primary && (directions.size || exactLead)) || versionInquiry) {
    const continuation = active.find(action => action.id === pendingId);
    if (continuation) add(continuation);
    const difference = active.find(action => {
      const fact = facts.get(action.item);
      return fact && fact.kind !== 'source' && (fact.observation === 'different' || fact.observation === 'missing');
    });
    if (difference) {
      add(difference);
      grouped.add(difference.id);
    }
    if (primary) {
      add(primary);
      grouped.add(primary.id);
    }
    const choices = [...directions].filter(([, { action }]) => action.id !== primary?.id);
    const secondaryIndex = choices.findIndex(([, { local }]) => !local);
    secondary = choices[secondaryIndex]?.[1].action;
    const sharedInquiry = choices.length && next.size === actionGroupLimit - 1 ? versionInquiry : undefined;
    if (versionInquiry && !sharedInquiry) add(versionInquiry);
    if (choices.length) {
      const hints = choices.map(([direction, { target, local }]) => {
        const location = `${target.source}/${target.path}${target.lines ? ` 第${target.lines}行` : ''}`;
        const excerpt = location.length <= 76 ? location :
          `${location.slice(0, 24).toWellFormed()}…${location.slice(-51).toWellFormed()}`;
        return `${directionLabels[direction]}${local ? '（局部）' : ''} ${excerpt}`;
      });
      if (sharedInquiry) {
        const fact = facts.get(sharedInquiry.item);
        hints.push(fact && isVersionInquiry(fact) && fact.after.versionStatus === 'unverified_scope' ?
          '旧依据的版本层级待核' : '旧依据的同版对应');
      }
      const heading = '其它线索（按项目顺序）';
      const start = secondary && facts.get(secondary.item)?.probe?.sites[0];
      const target = choices[secondaryIndex]?.[1].target;
      if (start && target) {
        const roles = `（${start.role}至${target.role}）`;
        if (heading.length + hints.join('，').length + roles.length <= actionReasonLimit) hints[secondaryIndex] += roles;
      }
      const items = choices.map(([, { action }]) => action.item);
      if (sharedInquiry) items.push(sharedInquiry.item);
      next.set('use-check:other-directions', { kind: 'agent', items,
        reason: heading + hints.join('，') });
    }
  }
  // The caller proposes in order of use. An arbitrary identifier order could drop the comparison it relies on.
  const place = new Map(proposed.map((action, index) => [action.id, index]));
  const position = (id: string) => id === pendingId ? -1 : place.get(id) ?? proposed.length;
  for (const action of [...active].sort((a, b) => position(a.id) - position(b.id))) if (!grouped.has(action.id)) add(action);
  const rows = [...next.values()];
  const lead = primary && (directions.size || exactLead) ? facts.get(primary.item) :
    rows.flatMap(action => action.items.flatMap(id => facts.get(id) ?? [])).find(fact => fact.probe);
  return { rows, primary: lead, secondary: secondary && facts.get(secondary.item),
    versionInquiry: versionInquiry && facts.get(versionInquiry.item) };
}

function contextId({ workspace, task, subject }: UseCheckBinding) {
  return canonicalDigest([workspace, task, subject]);
}

const limited = (coverage: Coverage, stop: UseCheckSummary['stop'] = 'limited'): UseCheckSummary =>
  ({ v: useCheckProtocol, stop, coverage, more: false });

function itemBasis(item: UseCheckItem) {
  const { id, kind, basis, observation, support, coverage, refs, point, input, position,
    before, after, outcome, questionId, probe } = item;
  // The inquiry stays the same when a later read attaches another visible statement to it.
  if (isVersionInquiry(item)) {
    return canonical([id, kind, basis, observation, support, coverage, before, item.after.versionStatus, item.after.version]);
  }
  return canonical([id, kind, basis, observation, support, coverage, [...new Set(refs)].sort(),
    point, input, position, before, after, outcome, questionId,
    probe && [probe.direction ?? probe.reason, probe.sites.map(({ ref: _ref, ...site }) => site)]]);
}

function detailsRevision(binding: UseCheckBinding, at: string, items: UseCheckItem[]) {
  return canonicalDigest(['use-check:details', binding, at, items]);
}

export function useCheckReadbackId(question: TrialQuestion, route: UseCheckObservation['route']) {
  return canonicalDigest(['author-check', route, canonicalDigest([question.id, question.inputs])]);
}

function outcomeOf(item: UseCheckItem): Obligation['outcome'] {
  if (isVersionInquiry(item)) return 'unknown';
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

function shortAfter(value: unknown) {
  if (!value || typeof value !== 'object') return shortValue(value);
  const { fragments, gaps, ...rest } = value as Record<string, unknown>;
  if (Array.isArray(fragments)) {
    const fragment = fragments[0];
    const clipped = rest.clipped === true || fragments.length > 1 ||
      typeof fragment?.text === 'string' && fragment.text.length > 220 || Array.isArray(gaps) && gaps.length > 1;
    return { ...(shortValue(rest) as Record<string, unknown>), fragments: shortValue(fragments.slice(0, 1)),
      gaps: Array.isArray(gaps) ? shortValue(gaps.slice(0, 1)) : undefined, clipped };
  }
  return shortValue(value);
}

function shortProbeAfter(item: UseCheckItem, short: UseCheckItem, budget: number) {
  const { after } = item;
  if (!short.probe) return after === undefined ? undefined : { clipped: true };
  if (!object(after) || !Array.isArray(after.excerpts)) return shortAfter(after);
  if (short.probe.sites.length === item.probe?.sites.length && fitsJson({ ...short, after }, budget)) return after;
  // Keep roles aligned with the shown sites and copy only whole excerpts into the short reply.
  const excerpts = short.probe.sites.map(({ role }) => ({ role, original: undefined as string | undefined }));
  const compact = { excerpts, clipped: true };
  if (!fitsJson({ ...short, after: compact }, budget)) return { clipped: true };
  for (const [index, excerpt] of excerpts.entries()) {
    const original: unknown = after.excerpts[index]?.original;
    if (typeof original !== 'string') continue;
    excerpt.original = original;
    if (!fitsJson({ ...short, after: compact }, budget)) excerpt.original = undefined;
  }
  return compact;
}

function shortItems(ordered: UseCheckItem[], representatives: UseCheckItem[], witnesses: UseCheckItem[],
    primary: UseCheckItem | undefined, secondary: UseCheckItem | undefined, version?: UseCheckItem,
    reread?: UseCheckItem, notes?: UseCheckItem) {
  const perItem = Math.floor((shortLimit - 128) / 6);
  const isDifference = (item: UseCheckItem) => item.observation === 'different' || item.observation === 'missing';
  const authorRead = (item: UseCheckItem) => item.basis === 'author_check' && item.kind === 'readback';
  const natural = (item: UseCheckItem) => authorRead(item) &&
    typeof item.after === 'object' && item.after !== null && 'route' in item.after && item.after.route === 'natural';
  const answer = ordered.find(natural) ?? ordered.find(item => authorRead(item) && !!item.questionId && !item.point) ??
    ordered.find(authorRead);
  const supported = ordered.find(item => item.outcome === 'supported' && item.observation === 'present') ??
    ordered.find(item => item.kind === 'contract' && item.observation === 'present' && item.support === 'literal' &&
      item.before !== undefined && item.after !== undefined);
  const actual = ordered.find(item => item.kind === 'readback' && item.basis === 'actual' &&
    item.observation === 'present' && item.support === 'literal' && item.refs.length > 0) ??
    (supported?.basis === 'actual' ? supported : undefined);
  const difference = ordered.find(item => item.kind !== 'source' && isDifference(item)) ??
    ordered.find(item => !isVersionInquiry(item) && isDifference(item));
  const preferred = version ? [actual, version, answer, secondary, reread, ...witnesses, supported] :
    [actual ? undefined : secondary, ...witnesses, ...secondary ? [answer, actual, secondary, supported] : [supported, answer]];
  const first = [difference, primary, ...preferred, reread, notes, ordered.find(item => item.kind === 'source')];
  const result: UseCheckItem[] = [];
  const indices = new Map(ordered.map((item, i) => [item.id, i]));
  for (const item of new Set([...first, ...representatives])) {
    if (!item || isVersionInquiry(item) && item !== version) continue;
    const { id, kind, basis, observation, support, summary, refs, questionId, coverage, outcome } = item;
    const short: UseCheckItem = { id, kind, basis, observation, support, summary: summary.slice(0, 420), refs: [],
      questionId, coverage, outcome };
    const add = <K extends keyof UseCheckItem>(key: K, value: UseCheckItem[K]) => {
      if (value !== undefined && fitsJson({ ...short, [key]: value }, perItem)) short[key] = value;
    };
    add('position', item.position);
    if (item.probe) add('probe', { ...item.probe, distinction: item.probe.distinction.slice(0, 320),
      sites: item.probe.sites.slice(0, 4), limitations: item.probe.limitations.slice(0, 2).map(row => row.slice(0, 160)) });
    for (const ref of refs.slice(0, 2)) add('refs', [...short.refs, ref]);
    add('point', item.point);
    if (!short.position && !short.refs.length && (item.position || refs.length)) {
      short.summary += ' 可到 /items/' + indices.get(id) + ' 查看本条的完整定位。';
    }
    const before = shortValue(item.before);
    const after = item.probe ? undefined : shortAfter(item.after);
    const commitment = oldCommitment(item);
    if (commitment && isVersionInquiry(item)) {
      const text = commitment.text.slice(0, 220).toWellFormed();
      add('before', { ...commitment, text, clipped: commitment.clipped || text !== commitment.text || undefined });
      const { versionStatus } = item.after;
      const shown = shortValue(item.after);
      add('after', object(shown) ? { ...shown, versionStatus } : { versionStatus });
      if (short.after === undefined) add('after', { versionStatus });
    } else if (item === reread && object(item.after) && object(after) && typeof item.after.original === 'string') {
      const original = item.after.original.slice(0, 220).toWellFormed();
      add('after', { ...after, original, clipped: item.after.clipped === true || original !== item.after.original || undefined });
      if (short.after === undefined) add('after', { ...after, clipped: true });
    } else if (item.probe) {
      add('before', before);
      add('after', shortProbeAfter(item, short, perItem));
    } else if (fitsJson([before, after], 1400)) {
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
  const { binding, at, remaining, sourceCursor, pendingQuestions, feedback, pendingSources, pendingProbes } = input;
  const feedbackQueue = feedback && (feedback.pending.length || feedback.nextCursor) ? feedback : undefined;
  const work = {
    sourceCursor,
    pendingQuestions: pendingQuestions?.length ? pendingQuestions : undefined,
    pendingSources: pendingSources?.length ? pendingSources : undefined,
    pendingProbes: pendingProbes?.length ? pendingProbes : undefined,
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
    const former = facts.get(fact.id);
    const observed = input.cursor !== undefined && former ? appendVersionAssociations(former, fact) : fact;
    const currentFact = { ...observed, outcome: outcomeOf(observed) };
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

  const actionChoices = new Map<string, NonNullable<UseCheckProgress['actions']>[number]>();
  for (const action of input.actions ?? []) actionChoices.set(action.id, action);
  if (sameInput) for (const action of prior?.checkpoint?.actions ?? []) {
    if (action.id !== pendingId && !actionChoices.has(action.id)) actionChoices.set(action.id, action);
  }
  const actions: Action[] = [...actionChoices.values()].filter(action => effective.has(action.id)).map(action => ({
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
  const comparisons = ordered.filter(fact => !isVersionInquiry(fact) && fact.observation !== 'incomplete' && fact.observation !== 'unobserved' &&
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
  const nextCursor = canContinue && progress.stop !== 'cancelled' ? successor : undefined;
  const { rows: next, primary, secondary, versionInquiry } = shortActions(progress.next, actions, facts, nextCursor, input.cursor !== undefined);
  const version = versionInquiry ?? ordered.find(item => oldCommitment(item));
  const reread = linkedReread(ordered, version);
  const shortlist = shortItems(details, representatives, witnesses, primary, secondary, version, reread, notesItem);
  const detail = new Map(details.map(fact => [fact.id, fact]));
  const indices = new Map(details.map((fact, index) => [fact.id, index]));
  const complete = shortlist.filter(fact => canonical(fact) === canonical(detail.get(fact.id)));
  const ready = new Set(complete.filter(fact => (fact.position || fact.refs.length || fact.probe?.sites.length) &&
    !((fact.probe || fact.id === reread?.id) && object(fact.after) && fact.after.clipped === true))
    .map(fact => fact.id));
  if (reread && !ready.has(reread.id) && !next.some(action => action.items.includes(reread.id))) {
    const reason = object(reread.after) && reread.after.versionStatus === 'changed_fragment' ?
      '查看本次复读时与旧摘要不一致的片段。' : '查看本次已复读的旧依据原位。';
    if (next.length < actionGroupLimit) next.push({ kind: 'read', reason, items: [reread.id] });
    else {
      const entry = next.find(action => version && action.items.includes(version.id) && action.items.length < 8) ??
        next.findLast(action => action.kind === 'agent' && action.items.length < 8);
      if (entry) {
        entry.items.push(reread.id);
        if (entry.reason.length + reason.length + 1 <= actionReasonLimit) entry.reason += ' ' + reason;
      }
    }
  }
  let revision: string | undefined;
  for (const action of next) {
    const locate = action.items.flatMap(id => {
      if (ready.has(id)) return [];
      const index = indices.get(id);
      if (index === undefined) return [];
      revision ??= detailsRevision(binding, at, details);
      const section = '/items/' + index;
      return [{ id, section, cursor: reviewStartCursor(section, revision) }];
    });
    if (locate.length) action.locate = locate;
  }
  const moreDetails = complete.length < details.length;
  const basisObserved = details.filter(row => row.probe?.reason === exitDependency).length;
  const basisPending = pendingProbes?.filter(row => row.probe.reason === exitDependency).length ?? 0;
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
      items: shortlist, next, more: !!nextCursor || moreDetails, nextCursor,
      sourceBasis: basisObserved || basisPending ? { section: '/sourceBasis', observed: basisObserved, pending: basisPending } : undefined,
    },
    items: details, checkpoint: progress.checkpoint, sourceCursor, pendingQuestions, feedback: feedbackQueue, pendingSources, pendingProbes,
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
  if (!/^\/(?:items|sourceBasis)(?:\/(?:0|[1-9]\d{0,11}))?$/.test(options.section)) {
    throw new Problem('invalid_arguments', '使用复核支持 /items、/sourceBasis 或单个项目的明细');
  }
  const pin = detailsRevision(binding, run.summary.at, run.items);
  const sourceBasis = run.items.filter(row => row.probe?.reason === exitDependency);
  return reviewPage({ workspace: binding.workspace, task: binding.task, result: 'ok', items: run.items, sourceBasis }, options, pin);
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
