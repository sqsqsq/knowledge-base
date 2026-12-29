import type { AuthoringContext, WriteIntent, WriteItem, WriteReference, WriteRequest } from '../../ports/authoring.mjs';
import { canonicalDigest } from '../../shared/values.mjs';
import { sourcePosition } from './authoring-form.mjs';
import { selections } from './authoring-references.mjs';
import type { Observation } from './item.mjs';

type Basis = Pick<Observation, 'id' | 'source' | 'path' | 'lines' | 'version' | 'digest'>;

/** A question that later work still needs and that no saved statement can restore. It is never evidence. */
export type Carry = {
  issue: string; change: string; question: string; scope?: string; reason?: string;
  members: Pick<WriteReference, 'ref' | 'item' | 'name'>[];
  basis: Basis[];
  replaces?: string;
};
export type CarryResult = {
  id: string; group: string; status: 'recorded' | 'preview' | 'stale_input' | 'needs_evidence' | 'blocked';
  reason?: string; carry?: Carry;
};
type Receipt = { request: string; input: string; from?: string;
  groups: readonly { id: string; items: readonly WriteItem[]; carries?: readonly CarryResult[] }[] };
type Known = { request: string; from?: string; carry: Carry };

const recorded = (receipts: readonly Receipt[]): Known[] => receipts.flatMap(({ request, from, groups }) =>
  groups.flatMap(group => (group.carries ?? []).flatMap(row => row.status === 'recorded' && row.carry ? [{ request, ...(from ? { from } : {}), carry: row.carry }] : [])));

/** Changes that a later one has taken over. Kept over every receipt, including those hidden from this reader. */
export const superseded = (receipts: readonly Receipt[]) => new Set(recorded(receipts).flatMap(({ carry }) => carry.replaces ?? []));

export function compileCarries(context: AuthoringContext, request: WriteRequest, intents: readonly WriteIntent[],
    items: readonly WriteItem[], visible: readonly Receipt[], replaced: ReadonlySet<string>): CarryResult[] {
  if (!intents.length) return [];
  const available = selections(context);
  const { task } = context.histories[0]!.task;
  const known = new Map(recorded(visible).map(({ carry }) => [carry.change, carry]));
  return intents.map((intent): CarryResult => {
    const group = intent.group ?? intent.id;
    const stop = (status: CarryResult['status'], reason: string): CarryResult => ({ id: intent.id, group, status, reason });
    if (request.at !== context.revision) return stop('stale_input', '编写前版已变化，请回读当前修订和业务指向');
    if (!intent.text) return stop('blocked', '请用 text 写明要留下的问题或反例');
    const prior = intent.prior ? known.get(intent.prior) : undefined;
    if (intent.prior && (!prior || replaced.has(intent.prior))) {
      return stop('stale_input', '所接续的问题已有更新或不在当前可见范围，请重新查看 /working');
    }
    const members: Carry['members'] = [];
    if (intent.target?.startsWith('@')) {
      const made = items.find(item => item.id === intent.target!.slice(1) && item.group === group);
      if (!made?.ref || !['saved', 'unchanged', 'preview'].includes(made.status)) return stop('blocked', '同组前序意图尚无可用结果：' + intent.target);
      members.push({ ref: made.ref, item: made.item, name: made.after ?? made.id });
    } else if (intent.target) {
      const found = available.find(row => row.view.ref === intent.target);
      if (!found || found.view.kind === 'evidence') return stop('stale_input', '所指成员不在当前可见范围：' + intent.target);
      members.push({ ref: found.view.ref, item: found.view.item, name: found.view.name });
    }
    const basis: Basis[] = [];
    for (const value of intent.basis ?? []) {
      const position = sourcePosition(value);
      const history = context.histories.find(row => row.task.item === (intent.item ?? context.item)) ?? context.histories[0]!;
      const found = position ? context.locate?.(history, position) :
        available.find(row => row.view.kind === 'evidence' && (row.view.ref === value || row.observation?.id === value))?.observation;
      if (!found || typeof found === 'string') return stop('needs_evidence', found || '依据不在当前可见范围：' + value);
      const { id, source, path, lines, version, digest } = found;
      basis.push({ id, source, path, lines, version, digest });
    }
    const change = canonicalDigest(['kb.carry/1', task, request.request, group, intent.id]);
    return { id: intent.id, group, status: 'recorded', carry: { issue: prior ? prior.issue : change, change, question: intent.text,
      ...(intent.scope ?? prior?.scope ? { scope: intent.scope ?? prior?.scope } : {}), ...(intent.reason ? { reason: intent.reason } : {}),
      members: members.length ? members : prior?.members ?? [], basis: basis.length ? basis : prior?.basis ?? [],
      ...(prior ? { replaces: prior.change } : {}) } };
  });
}

/** What a later session cannot restore from the draft alone: open questions, and wording that was corrected and why. */
export function workingView(context: AuthoringContext, visible: readonly Receipt[], replaced: ReadonlySet<string>) {
  const current = new Map(selections(context).map(({ view }) => [view.ref, view]));
  const followed = new Map<string, string>();
  const corrections = visible.flatMap(receipt => {
    const { intents } = JSON.parse(receipt.input) as WriteRequest;
    const results = new Map(receipt.groups.flatMap(group => group.items).map(item => [item.id, item]));
    return intents.flatMap(intent => {
      const result = results.get(intent.id);
      const prior = intent.op === 'replace' ? intent.target : intent.op === 'select' ? intent.prior : undefined;
      if (!prior && intent.op !== 'withdraw' || result?.status !== 'saved') return [];
      if (prior && result.ref) followed.set(prior, result.ref);
      return [{ request: receipt.request, ...(receipt.from ? { from: receipt.from } : {}), id: intent.id, op: intent.op, before: result.before, after: result.after, reason: intent.reason, ref: result.ref }];
    });
  });
  const latest = (ref: string) => {
    const seen = new Set<string>();
    while (followed.has(ref) && !seen.has(ref)) { seen.add(ref); ref = followed.get(ref)!; }
    return ref;
  };
  const place = ({ source, path, lines }: Basis) => source + '/' + path + (lines ? ':' + lines : '');
  return {
    questions: recorded(visible).filter(({ carry }) => !replaced.has(carry.change)).map(({ request, from, carry }) => {
      const members = carry.members.map(member => {
        const now = latest(member.ref);
        const state = !current.has(now) ? 'missing' as const : now === member.ref ? 'current' as const : 'changed' as const;
        return { ...member, state, ...(state === 'changed' ? { now, text: current.get(now)!.name } : {}) };
      });
      return { ...carry, request, ...(from ? { from } : {}), members, basis: carry.basis.map(place),
        // An answer saved before its wording changed has to be checked again. It is not carried over.
        state: from || members.some(member => member.state !== 'current') ? 'recheck' as const : 'open' as const };
    }),
    corrections: corrections.map(({ ref, ...row }) => ({ ...row,
      state: row.from ? 'recheck' as const : row.op === 'withdraw' ? 'withdrawn' as const : ref && current.has(ref) ? 'current' as const : 'revised' as const })),
  };
}
