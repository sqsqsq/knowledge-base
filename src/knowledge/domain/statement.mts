import { canonical, digest } from '../../shared/values.mjs';
import { validKnownAt } from '../../shared/reading-time.mjs';
import { object, type Predicate } from '../model/semantics.mjs';
import { supported } from '../judgment/conditions.mjs';
import type { Clause, Identity, RecordPage } from '../records.mjs';

export const statementFormat = 'kb.domain-statement/1';
export const statementFolder = 'kb-domain';
export const statementKinds = ['label', 'source', 'facet', 'is_a', 'evolution'] as const;
export const changeKinds = ['duplicate', 'move', 'replace', 'split', 'merge', 'retire'] as const;

/** An object as its definition stood when the statement was accepted. One without a definition is pinned by who it is, and `definition` repeats its id. */
export type Endpoint = { id: string; definition: string; digest: string };
export type MemberPin = { member: string; digest: string };
export type Span = { from: string | null; until: string | null };
type Common = {
  format: typeof statementFormat; id: string; space: string; valid: Span;
  basis: (MemberPin | { receipt: string; digest: string })[]; reason: string; decision: string; state?: 'active' | 'withdrawn';
};
export type Label = Common & { kind: 'label'; subject: Endpoint; label: string; language?: string };
export type Source = Common & { kind: 'source'; subject: Endpoint; external: Identity };
export type Facet = Common & { kind: 'facet'; axis: string; subject: Endpoint; group: Endpoint };
export type IsA = Common & { kind: 'is_a'; axis: string; subject: Endpoint; target: Endpoint };
export type Destination = { when: Predicate; members: MemberPin[] };
export type Evolution = Common & { kind: 'evolution'; change: typeof changeKinds[number]; sources: { ref: string; digest: string }[]; destinations: Destination[] };
export type Statement = Label | Source | Facet | IsA | Evolution;

const text = (value: unknown, limit = 2000): value is string => typeof value === 'string' && !!value.trim() && value.length <= limit;
/** Scope and axis keys are compared letter by letter, so nothing that merely looks alike may enter. */
export const registered = (value: unknown): value is string => text(value, 200) && /^[\p{L}\p{N}][\p{L}\p{N}_.:/-]*$/u.test(value) && value === value.normalize('NFC');
const member = (value: unknown): value is string => text(value, 500) && !/[\0@\s]/.test(value);
const sha = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const statementId = (value: unknown): value is string => typeof value === 'string' && /^ds\.[A-Za-z0-9_-]{1,80}$/.test(value);
export const exactRef = /^([a-f0-9]{40}|[a-f0-9]{64})\/([^@]+?)(?:@(\d+))?$/;

const keys = (value: object, ...names: string[]) => Object.keys(value).every(key => names.includes(key));
const pin = (value: unknown): value is MemberPin => object(value) && keys(value, 'member', 'digest') && member(value.member) && sha(value.digest);
const endpoint = (value: unknown): value is Endpoint => object(value) && keys(value, 'id', 'definition', 'digest') &&
  member(value.id) && member(value.definition) && (value.definition === value.id || value.definition.startsWith(value.id + '/')) && sha(value.digest);
/** A moment with its zone. A bare day belongs to some business calendar, which has to be resolved before it gets here. */
export const moment = (value: unknown): value is string => validKnownAt(value) && value.includes('T') && /(?:Z|[+-]\d{2}:\d{2})$/.test(value);
export const starts = ({ from }: Span) => from === null ? -Infinity : Date.parse(from);
export const ends = ({ until }: Span) => until === null ? Infinity : Date.parse(until);

const common = ['format', 'id', 'kind', 'space', 'valid', 'basis', 'reason', 'decision', 'state'];

/** Reads one formal statement. Whatever is not understood is refused, never passed over. */
export function parseStatement(value: unknown): { statement?: Statement; problem?: string } {
  const no = (problem: string) => ({ problem });
  if (!object(value) || value.format !== statementFormat) return no('格式不是 ' + statementFormat);
  if (!statementId(value.id)) return no('声明编号无效');
  if (!registered(value.space)) return no('缺少有效的业务范围 space');
  const { valid } = value;
  if (!object(valid) || !keys(valid, 'from', 'until') || ![valid.from, valid.until].every(at => at === null || moment(at)) ||
      starts(valid as Span) >= ends(valid as Span)) return no('valid 须写明带时区的起止，开放端写 null');
  if (!Array.isArray(value.basis) || !value.basis.length || !value.basis.every(row => pin(row) ||
      object(row) && keys(row, 'receipt', 'digest') && text(row.receipt, 500) && sha(row.digest))) return no('缺少可核的依据');
  if (!text(value.reason) || !text(value.decision, 500)) return no('缺少理由或接纳决定');
  if (value.state !== undefined && value.state !== 'active' && value.state !== 'withdrawn') return no('state 只能是 active 或 withdrawn');
  const only = (...names: string[]) => keys(value, ...common, ...names);
  switch (value.kind) {
    case 'label': return only('subject', 'label', 'language') && endpoint(value.subject) && text(value.label, 200) &&
      (value.language === undefined || text(value.language, 40)) ? { statement: value as unknown as Label } : no('称呼声明的字段有误');
    case 'source': {
      const { external } = value;
      return only('subject', 'external') && endpoint(value.subject) && object(external) && keys(external, 'namespace', 'key', 'period') &&
        [external.namespace, external.key, external.period].every(part => text(part, 200)) ? { statement: value as unknown as Source } : no('来源对应的字段有误');
    }
    case 'facet': return only('axis', 'subject', 'group') && registered(value.axis) && endpoint(value.subject) && endpoint(value.group) && value.subject.id !== value.group.id
      ? { statement: value as unknown as Facet } : no('分组声明的字段有误');
    case 'is_a': return only('axis', 'subject', 'target') && registered(value.axis) && endpoint(value.subject) && endpoint(value.target) &&
      value.subject.id !== value.target.id ? { statement: value as unknown as IsA } : no('上下位声明的字段有误');
    case 'evolution': {
      const { change, sources, destinations } = value;
      if (!only('change', 'sources', 'destinations') || !changeKinds.includes(change as Evolution['change']) ||
          !Array.isArray(sources) || !sources.length || !sources.every(row => object(row) && keys(row, 'ref', 'digest') &&
            typeof row.ref === 'string' && exactRef.test(row.ref) && sha(row.digest)) || new Set(sources.map(row => row.digest)).size !== sources.length ||
          !Array.isArray(destinations) || !destinations.every(row => object(row) && keys(row, 'when', 'members') && supported(row.when) &&
            Array.isArray(row.members) && row.members.length && row.members.every(pin))) return no('承接声明的字段有误');
      const [many, targets] = [sources.length > 1, new Set((destinations as Destination[]).flatMap(row => row.members.map(entry => entry.member))).size];
      const fits = change === 'retire' ? !many && !targets : change === 'merge' ? many && targets === 1 :
        change === 'split' ? !many && targets > 1 : !many && targets === 1 && destinations.length === 1;
      return fits ? { statement: value as unknown as Evolution } : no('来源与去向的数目不符合所写的变更');
    }
    default: return no('不支持的声明种类');
  }
}

/** What was approved: everything the statement says except the approval itself. */
export const proposalDigest = ({ decision: _, ...said }: Statement | Omit<Statement, 'decision'> & { decision?: string }) => digest(canonical(said));
/** The decision names what it approved. Text changed after that, or a decision that names nothing, has not been approved. */
export const undecided = (row: Statement) => /#([a-f0-9]{64})$/.exec(row.decision)?.[1] !== proposalDigest(row);

export type Member = { kind: 'record' | 'clause' | 'field' | 'relation' | 'premise' | 'scenario' | 'state' | 'key'; id: string; page: RecordPage; content: unknown };

/** The member a stable name stands for in one record. */
export function memberOf(page: RecordPage, id: string): Member | undefined {
  // An object is pinned by who it is, not by its name. Its statements are members of their own.
  if (id === page.id) return { kind: 'record', id, page, content: page.type === 'Evidence' ? page : [page.id, page.identity ?? null, page.type] };
  if (id === page.id + '.key') return page.key && { kind: 'key', id, page, content: page.key };
  const scenario = page.scenarios?.find(row => row.id === id);
  if (scenario) return { kind: 'scenario', id, page, content: scenario };
  if (!id.startsWith(page.id + '/')) return;
  const local = id.slice(page.id.length + 1);
  const field = local.startsWith('fields/') ? page.fields?.find(row => row.id === local.slice(7)) : undefined;
  if (field) return { kind: 'field', id, page, content: field };
  const lists = [['clause', page.claims], ['relation', page.links], ['premise', page.premises], ['state', page.states]] as const;
  for (const [kind, rows] of lists) {
    const content = rows?.find(row => row.id === local);
    if (content) return { kind, id, page, content };
  }
}

/** What a member says. Another place in the originals that says the same changes nothing for whoever relied on it. */
const wording = (content: unknown) => { if (!object(content)) return content; const { evidence: _, ...said } = content; return said; };
export const memberDigest = ({ kind, id, content }: Pick<Member, 'kind' | 'id' | 'content'>) => digest(canonical([kind, id, wording(content)]));
export const definitionDigest = (page: RecordPage, clause: Clause | null) => digest(canonical([page.id, page.identity ?? null, page.type, wording(clause)]));

/** Pins an object by one of its statements, the one that says what it is, or by its identity alone. */
export function endpointOf(page: RecordPage, definition: string): Endpoint | undefined {
  if (definition === page.id) return { id: page.id, definition, digest: definitionDigest(page, null) };
  const found = memberOf(page, definition);
  return found?.kind === 'clause' ? { id: page.id, definition, digest: definitionDigest(page, found.content as Clause) } : undefined;
}
