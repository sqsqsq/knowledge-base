import type { AuthoringContext, DomainInput, WriteIntent, WriteItem, WriteReference, WriteRequest } from '../../ports/authoring.mjs';
import { checkStatements, findMember, type Library, type Problem as Fault } from '../../knowledge/domain/check.mjs';
import { changeKinds, definitionDigest, endpointOf, exactRef, memberDigest, parseStatement, proposalDigest, statementFormat, statementId, statementKinds, undecided,
  type Endpoint, type Evolution, type MemberPin, type Statement } from '../../knowledge/domain/statement.mjs';
import { impactOf, type Impact } from '../../knowledge/domain/impact.mjs';
import { names } from '../../knowledge/identity.mjs';
import { storedEvidence } from '../../knowledge/merge.mjs';
import type { Predicate } from '../../knowledge/model/semantics.mjs';
import type { Clause, Page, RecordPage } from '../../knowledge/records.mjs';
import { revisions } from '../../knowledge/revisions.mjs';
import { canonical, canonicalDigest } from '../../shared/values.mjs';
import { selectReference } from './authoring.mjs';
import { sourcePosition } from './authoring-form.mjs';
import { explicitScalar, WriteIssue } from './authoring-observations.mjs';
import { selections, type Selected } from './authoring-references.mjs';
import type { Observation } from './item.mjs';
import { acceptedEvidence } from './write-store.mjs';

type Unsigned<T> = T extends unknown ? Omit<T, 'decision'> : never;
export type Unapproved = Unsigned<Statement>;
/** A judgement one task wants K to hold. It takes effect only after K's own review accepted it. */
export type Proposal = {
  action: 'add' | 'revise' | 'withdraw'; statement: Unapproved; digest: string;
  /** The formal version this one replaces. */
  prior?: string;
  /** What this task already proposed under the same name when this was written. */
  seen?: string;
  /** Taken back within the task. What K holds under this name, if anything, stays as it is. */
  dropped?: true;
};
export type DomainResult = {
  id: string; group: string; proposal?: Proposal; reason?: string; affected?: string[]; choices?: WriteReference[];
  /** Which statement was taken to say what an object is, where the author named only the object. */
  assumed?: string[];
  status: 'recorded' | 'preview' | 'unchanged' | 'needs_evidence' | 'ambiguous' | 'conflict' | 'stale_input' | 'denied' | 'unsupported' | 'blocked';
};
type Receipt = { groups: readonly { domain?: readonly DomainResult[] }[] };

export const settled = ({ status }: DomainResult) => status === 'recorded' || status === 'unchanged';
/** The latest proposal under each name, oldest receipt first. */
export const proposed = (receipts: readonly Receipt[]) => new Map(receipts.flatMap(({ groups }) => groups.flatMap(({ domain }) =>
  (domain ?? []).flatMap(({ status, proposal }) => status === 'recorded' && proposal ? [[proposal.statement.id, proposal] as const] : []))));

const pinnedBy = (row: Unapproved): Endpoint[] => row.kind === 'evolution' ? [] : row.kind === 'is_a' ? [row.subject, row.target] : row.kind === 'facet' ? [row.subject, row.group] : [row.subject];
export const statusOf = ({ kind }: Fault): DomainResult['status'] => ['duplicate', 'conflict', 'cycle'].includes(kind) ? 'conflict' : 'stale_input';
/** The check itself never reads the decision, so an unapproved statement can be tried against the approved ones. */
export const trial = (row: Unapproved) => ({ ...row, decision: '-' }) as Statement;

const comparisons: Record<string, string> = { '<': 'lt', '<=': 'lte', '≤': 'lte', '>': 'gt', '>=': 'gte', '≥': 'gte' };
/** `字段 = 值`, `字段 != 值`, `金额 <= 500 CNY`. All of them have to hold. Nothing written means it always applies. */
function applies(texts: readonly string[] = []): Predicate {
  if (!texts.length) return { always: true };
  const all = texts.map((text): Predicate => {
    const [, field, sign = '', value = ''] = /^([^!=<>≤≥]+?)\s*(!=|<=|>=|[=<>≤≥])\s*([^=].*)$/u.exec(text) ?? [];
    if (!field) throw new WriteIssue('unsupported', '条件请写 字段 = 值、字段 != 值，或带单位的比较，例如 金额 <= 500 CNY：' + text);
    if (sign === '=' || sign === '!=') {
      // A plain number or truth value is meant as one. A code such as 007 stays the text it is.
      const plain = String(Number(value)) === value ? Number(value) : ['true', 'false'].includes(value) ? value === 'true' : value;
      const equal = { [field]: explicitScalar(value) ?? plain };
      return sign === '=' ? equal : { not: equal };
    }
    const [, amount, unit] = /^([-+]?\d+(?:\.\d+)?)\s*(\S+)?$/u.exec(value) ?? [];
    if (!amount) throw new WriteIssue('unsupported', '大小比较需要一个数字，可带单位：' + text);
    return { [field]: { op: comparisons[sign] as 'lt', value: Number(amount), ...(unit ? { unit } : {}) } };
  });
  return all.length === 1 ? all[0]! : { all };
}

/** `relies` collects, per intent, the references and originals it took by name or position. They may come from another group of the same request. */
export function compileDomain(context: AuthoringContext, request: WriteRequest, intents: readonly WriteIntent[], items: readonly WriteItem[], relies: Map<string, Set<string>>,
    { pages, history, receipt, official, pending, spaces, later }: Omit<Library, 'pages'> & { pages: readonly Page[]; official: readonly Statement[];
      pending: ReadonlyMap<string, Proposal>; spaces?: readonly string[]; /** Only a later group of this request saves it. */ later(intent: WriteIntent, wanted: string): boolean }): DomainResult[] {
  const available = selections(context);
  const byId = new Map(pages.map(({ record }) => [record.id, record]));
  const accepted = new Map([...pending].filter(([, row]) => !row.dropped).map(([id, row]) => [id, row.statement]));
  const formals = new Map(official.map(row => [row.id, row]));
  const known = new Map(official.filter(row => !undecided(row)).map(row => [row.id, row]));
  const made = new Map<string, { digest: string; intent: string }>();
  let taken = new Set<string>(), asking: WriteIntent;
  const need = (value: string | undefined, message: string) => { if (value) return value; throw new WriteIssue('needs_evidence', message); };

  function select(value: string, preferred?: string): Selected {
    const made = value.startsWith('@') ? items.find(item => item.id === value.slice(1)) : undefined;
    if (value.startsWith('@') && !(made?.ref && ['saved', 'unchanged', 'preview'].includes(made.status))) {
      throw new WriteIssue('blocked', '前序意图尚无可用结果：' + value);
    }
    const { selected } = selectReference(context, available, made?.ref ?? value, undefined, preferred);
    taken.add(selected.view.ref);
    return selected;
  }
  function recordOf(selected: Selected) {
    if (selected.page) return selected.page.id;
    const { claim, rule, history } = selected;
    const subject = rule ? rule.detail.controls : claim?.subject;
    return subject === undefined || !history ? undefined : names(revisions(history.submissions).current, [...context.baseline]).known(subject);
  }
  /** Where the statement behind a reference stands once this draft is merged. */
  function memberId(selected: Selected) {
    const owner = recordOf(selected);
    if (selected.view.kind === 'object') return owner !== undefined && byId.has(owner) ? owner : undefined;
    if (selected.page) return selected.page.id + (selected.collection === 'fields' ? '/fields/' : '/') + selected.member!.id;
    const said = selected.branch?.text ?? selected.rule?.text ?? selected.claim?.text, scope = (selected.rule ?? selected.claim)?.scope;
    const holders = selected.rule ? [...byId.values()].filter(page => page.controls === owner) : byId.has(owner!) ? [byId.get(owner!)!] : [];
    for (const page of holders) for (const [part, rows] of [['/', page.claims], ['/', page.links], ['/fields/', page.fields]] as const) {
      const found = rows?.find(row => row.text === said && row.scope === scope);
      if (found) return page.id + part + found.id;
    }
  }
  function pin(id: string | undefined, name: string): MemberPin {
    const found = id === undefined ? undefined : findMember(byId, id);
    if (!found) throw new WriteIssue('needs_evidence', '“' + name + '”还没有可引用的正式身份，请先补锚登记再写这条判断');
    return { member: found.id, digest: memberDigest(found) };
  }
  let assumed: string[] = [];
  function endpoint(value: string, preferred?: string, named = false): Endpoint {
    const selected = select(value, preferred);
    const { name } = selected.view;
    if (selected.view.kind !== 'object') {
      const { member } = pin(memberId(selected), name);
      const found = findMember(byId, member)!;
      if (found.kind !== 'clause') throw new WriteIssue('unsupported', '“' + name + '”不是陈述，请指定说明对象是什么的那条陈述');
      return endpointOf(found.page, member)!;
    }
    return defined(byId.get(pin(memberId(selected), name).member)!, name, named);
  }
  /** The statement that says what an object is. `named` judgements only say which object is meant, so without one its identity is enough. */
  function defined(page: RecordPage, name: string, named: boolean, before?: Endpoint): Endpoint {
    const usable = (page.claims ?? []).filter(row => row.kind !== 'proposal');
    // Written the way a definition is written.
    const defines = usable.filter(({ kind, text }) => kind === 'definition' || text.startsWith(page.name) && /^["”」』》]?\s*(?:是(?!否|不)|指(?!定|派|示|导|标)|为(?!了|空|准|止|限)|is\b|means\b)/u.test(text.slice(page.name.length)));
    // Another kind of this object may already have settled which clause says what it is.
    const chosen = before ?? [...known.values(), ...accepted.values()].filter(row => row.kind === 'is_a').flatMap(pinnedBy).filter(row => row.id === page.id)
      .find(row => usable.some(clause => page.id + '/' + clause.id === row.definition && definitionDigest(page, clause) === row.digest));
    const written = (clause: Clause) => available.find(row => row.view.kind === 'claim' && recordOf(row) === page.id && memberId(row) === page.id + '/' + clause.id)?.view.ref;
    if (chosen) {
      // Whether the author named it or it was taken for want of a better one cannot be told, so it stays until another is named.
      const [better, more] = defines;
      if (better && !more && chosen.definition !== page.id + '/' + better.id) assumed.push(page.name + ' 的定义没有改。另有一句更像在说它是什么：' + better.text + '。要改用它，更正时写 to: ' + (written(better) ?? page.name));
      return chosen;
    }
    if (!usable.length) throw new WriteIssue('needs_evidence', '“' + name + '”还没有一条说明它是什么的陈述，请先写清定义和它不包括什么');
    const only = usable.length === 1 && !named ? usable : defines;
    const ref = only.length === 1 ? written(only[0]!) : undefined;
    if (named && (only.length !== 1 || ref && later(asking, ref))) return endpointOf(page, page.id)!;
    // The receipt says which one was taken, so another can be named.
    if (only.length === 1) {
      if (ref) taken.add(ref);
      if (usable.length > 1 || !defines.length) assumed.push(page.name + ' 的定义取：' + only[0]!.text + (defines.length ? '' : '。这句不像在说它是什么，请核对，必要时补写“' + page.name + '是……”，再用 to 指定那一句来更正'));
      return endpointOf(page, page.id + '/' + only[0]!.id)!;
    }
    throw Object.assign(new WriteIssue('ambiguous', '“' + name + '”有多条陈述，请指定说明它是什么的那一条，更正已有判断时填在 to。都没有说明时，先补写一条“' + name + '是……”'), { choices: definitions(page) });
  }
  const definitions = (page: RecordPage) => available.filter(row => row.view.kind === 'claim' && recordOf(row) === page.id).map(row => row.view);

  function evidence(value: string, intent: WriteIntent): MemberPin {
    // What K already holds can be named by its own identity, as a review shows it.
    if (findMember(byId, value)) return pin(value, value);
    const position = sourcePosition(value);
    const home = context.histories.find(row => row.task.item === (intent.item ?? context.item)) ?? context.histories[0]!;
    const read = position ? context.locate?.(home, position) ?? '当前入口不能按行段取得原件' : undefined;
    if (typeof read === 'string') throw new WriteIssue('needs_evidence', read);
    const selected = read ? undefined : select(value, intent.item);
    const observation = read ?? selected?.observation;
    if (!observation) return pin(memberId(selected!), selected!.view.name);
    const span = ({ lines }: Pick<Observation, 'lines'>) => lines?.split('-').map(Number) ?? [1, Infinity];
    const [from, to] = span(observation);
    const holders = [observation, ...context.histories.flatMap(acceptedEvidence).filter(row => row.source === observation.source &&
      row.path === observation.path && row.version === observation.version && span(row)[0]! <= from! && to! <= span(row)[1]!)]
      .filter(row => row.version && row.digest && byId.has(storedEvidence(row).id));
    const holder = holders.find(row => !later(intent, row.id)) ?? holders[0];
    if (holder) taken.add(holder.id);
    if (!holder) throw new WriteIssue('needs_evidence', '依据 ' + value + ' 还没有被任何陈述引用，请先把它支持的内容写成一条陈述');
    return pin(storedEvidence(holder).id, value);
  }

  /** An earlier formal member, by the exact reference a reader may still hold. It is opened once, as it was then. */
  function former(value: string) {
    const ref = exactRef.test(value) ? value : select(value).formal?.ref;
    if (!ref) throw new WriteIssue('needs_evidence', '“' + value + '”没有进入过正式知识，不需要去向。请写当时的完整引用，或选本次基线里的正式成员');
    const found = history?.(ref);
    if (!found) throw new WriteIssue('needs_evidence', '旧引用当前无法核实 ' + ref);
    return { ref, digest: memberDigest(found) };
  }
  const ways = (destinations: DomainInput['destinations']) => (destinations ?? []).map(({ members, when }) =>
    ({ when: applies(when), members: members.map(value => pin(memberId(select(value)), value)) }));
  function changeKind(change: string | undefined) {
    const how = changeKinds.find(row => row === change);
    if (how) return how;
    throw new WriteIssue('needs_evidence', '请用 domain-change 写明变化：duplicate 重复登记，move 换了维护处而含义不变，replace 含义已变且有明确后继，split 拆分，merge 合并，retire 停止且没有后继');
  }
  function moved({ change, sources, destinations }: DomainInput): Pick<Evolution, 'change' | 'sources' | 'destinations'> {
    const how = changeKind(change);
    if (!sources) throw new WriteIssue('needs_evidence', '请用 domain-source 逐条写旧引用');
    const earlier = sources.map(former);
    if (new Set(earlier.map(row => row.digest)).size < earlier.length) throw new WriteIssue('unsupported', '有两条旧引用指的是同一内容，写一条即可');
    return { change: how, sources: earlier, destinations: ways(destinations) };
  }

  function moment(value: string | undefined, field: string) {
    const said = need(value, '请用 ' + field + ' 写明' + (field.endsWith('from') ? '何时开始适用' : '适用到何时') + '，带时区。原件没有约定时写 open');
    return said === 'open' ? null : said;
  }
  function judged(intent: WriteIntent): Proposal {
    const { target, to, kind, name, text, basis, domain = {} } = intent;
    const action = domain.action ?? 'add';
    const reason = need(text, '请用 text 写明判断理由和它不包括什么');
    if (action !== 'add') {
      const id = need(target, '请用 target 指定要更正的声明编号');
      const formal = formals.get(id), waiting = accepted.get(id);
      const [approved, proposed] = [formal, waiting].map(row => row && proposalDigest(row));
      if (!statementId(id) || !formal && !waiting) throw new WriteIssue('stale_input', '找不到这条声明，请从 review --section /domain 重新取得');
      if (domain.prior === undefined || domain.prior !== approved && domain.prior !== proposed) {
        throw new WriteIssue('stale_input', '声明已有更新或未带前版核对值 domain-prior，请从 review --section /domain 重新取得');
      }
      // What is named by its digest is what is taken back: this task's own proposal, or the formal judgement.
      const dropped = action === 'withdraw' && domain.prior === proposed && proposed !== approved;
      const { decision: _, state: _state, ...prior } = (action === 'withdraw' && domain.prior === approved ? formal! : waiting && trial(waiting)) ?? formal!;
      const same = (field: string, given: unknown, held: unknown) => {
        if (given !== undefined && canonical(given) !== canonical(held ?? null)) throw new WriteIssue('unsupported', field + ' 不能在更正时改变。换了对象、称呼、角度或范围是另一条判断，请撤回这一条再新登记');
      };
      const held = prior as Record<string, unknown>;
      for (const [field, given, key] of [['kind', kind, 'kind'], ['name', name, 'label'], ['domain-axis', domain.axis, 'axis'], ['domain-space', domain.space, 'space'],
        ['domain-language', domain.language, 'language'], ['domain-external', domain.external, 'external']] as const) same(field, given, held[key]);
      const rewritten = action === 'revise' && prior.kind === 'evolution';
      if (domain.sources || (domain.change || domain.destinations) && !rewritten || to !== undefined && (action === 'withdraw' || prior.kind === 'evolution')) {
        throw new WriteIssue('unsupported', '撤回只写 target、domain-prior、basis 和 text。更正旧引用的去向可另写 domain-change 和 domain-to，更正其他判断可用 to 指定说明对象是什么的那条陈述');
      }
      const kept = basis?.length ? basis.map(value => evidence(value, intent)) : prior.basis;
      const next = { ...prior, reason, basis: kept,
        ...(domain.from || domain.until ? { valid: { from: domain.from ? moment(domain.from, 'domain-from') : prior.valid.from,
          until: domain.until ? moment(domain.until, 'domain-until') : prior.valid.until } } : {}),
        ...(action === 'withdraw' ? { state: 'withdrawn' as const } : rewritten && (domain.destinations || domain.change === 'retire') ? { destinations: ways(domain.destinations) } : repinned(prior as Unapproved, to)),
        ...(rewritten && domain.change ? { change: changeKind(domain.change) } : {}) } as Unapproved;
      return { action, statement: next, digest: proposalDigest(next), ...(dropped ? { dropped: true as const } : formal ? { prior: approved } : {}) };
    }
    if (!statementKinds.includes(kind as Statement['kind'])) {
      throw new WriteIssue('unsupported', 'kind 请写 label（称呼）、source（来源登记对应）、facet（分组）、is_a（上下位）或 evolution（旧引用的去向）');
    }
    // Where only one scope may be registered there is nothing to choose.
    const space = need(domain.space ?? (spaces?.length === 1 ? spaces[0] : undefined), '请用 domain-space 写明在哪个业务范围内成立');
    if (spaces && !spaces.includes(space)) throw new WriteIssue('denied', '业务范围 ' + space + ' 不在本工作区获准登记的范围');
    const subject = kind === 'evolution' ? undefined : endpoint(need(target, '请用 target 指定对象'), intent.item, kind !== 'is_a');
    const axis = kind === 'facet' || kind === 'is_a' ? { axis: need(domain.axis, '请用 domain-axis 写明按什么角度分类') } : {};
    const about = kind === 'evolution' ? moved(domain) : kind === 'label' ? { label: need(name, '请用 name 写明称呼'), ...(domain.language ? { language: domain.language } : {}) } :
      kind === 'source' ? { external: domain.external ?? need(undefined, '请用 domain-external 依次写明登记方、登记键和时期') } :
      kind === 'is_a' ? { target: endpoint(need(to, '请用 to 指定上位对象'), intent.item) } :
      { group: endpoint(need(to, '请用 to 指定分组对象'), intent.item, true) };
    const valid = { from: moment(domain.from, 'domain-from'), until: moment(domain.until, 'domain-until') };
    if (!basis?.length) throw new WriteIssue('needs_evidence', '请用 basis 指明原件怎么说');
    // One earlier content has one decision at a time. Where it goes can be corrected without becoming another judgement.
    const told = 'sources' in about ? about.sources.map(row => row.digest).sort() : 'target' in about ? (about.target as Endpoint).id : 'group' in about ? (about.group as Endpoint).id : about;
    const statement = { format: statementFormat, id: 'ds.' + canonicalDigest([kind, space, axis, subject?.id ?? null, told, valid.from]).slice(0, 24),
      kind, space, ...axis, valid, ...(subject && { subject }), ...about, basis: basis.map(value => evidence(value, intent)), reason } as Unapproved;
    return { action, statement, digest: proposalDigest(statement) };
  }
  /** A revision answers for the definitions as they stand now. */
  function repinned(prior: Unapproved, to?: string) {
    const told = to === undefined ? undefined : endpoint(to);
    if (told && !pinnedBy(prior).some(end => end.id === told.id)) throw new WriteIssue('unsupported', '更正时 to 只用来指定说明这条判断两端是什么的陈述。换了对象请撤回这一条再新登记');
    const now = (end: Endpoint) => {
      const page = byId.get(end.id);
      if (!page) throw new WriteIssue('stale_input', '对象已不在当前知识中 ' + end.id + '。请撤回这条判断');
      if (told?.id === end.id) return told;
      return defined(page, page.name, prior.kind !== 'is_a', end.definition === end.id ? undefined : endpointOf(page, end.definition));
    };
    const again = ({ member }: MemberPin) => pin(member, member);
    return prior.kind === 'evolution' ? { destinations: prior.destinations.map(({ when, members }) => ({ when, members: members.map(again) })) } :
      { subject: now(prior.subject), ...(prior.kind === 'is_a' ? { target: now(prior.target) } : prior.kind === 'facet' ? { group: now(prior.group) } : {}) };
  }

  return intents.map((intent): DomainResult => {
    const at = { id: intent.id, group: intent.group ?? intent.id };
    if (request.at !== context.revision) return { ...at, status: 'stale_input', reason: '编写前版已变化，请回读当前修订和业务指向' };
    assumed = [];
    asking = intent;
    relies.set(intent.id, taken = new Set());
    try {
      const proposal = judged(intent);
      const { statement, digest, action } = proposal;
      const { id } = statement;
      const { problem } = parseStatement(trial(statement));
      if (problem) return { ...at, status: 'needs_evidence', reason: problem };
      const earlier = pending.get(id), formal = formals.get(id);
      const twice = made.get(id);
      if (twice?.digest === digest) {
        // It holds only once the first one is saved.
        taken.add('@' + twice.intent);
        return { ...at, status: 'unchanged', proposal };
      }
      if (twice) return { ...at, status: 'conflict', affected: [id], reason: '同一请求里已经处理过这条判断，请合成一次写' };
      if (earlier?.digest === digest && !earlier.dropped && !proposal.dropped || !accepted.has(id) && formal && !undecided(formal) && proposalDigest(formal) === digest) {
        return { ...at, status: 'unchanged', ...(assumed.length ? { assumed } : {}), proposal };
      }
      const waiting = accepted.get(id);
      if (action === 'add' && waiting && !formal && statement.kind === 'evolution' && canonical([statement.change, statement.destinations]) !== canonical([(waiting as Evolution).change, (waiting as Evolution).destinations])) {
        return { ...at, status: 'conflict', affected: [id], reason: '这条旧引用在本任务里已有另一去向。改变它请写 domain-action: revise，target 填 ' + id + '，并带前版核对值 domain-prior: ' + proposalDigest(trial(waiting)) };
      }
      if (action === 'add' && formal) return { ...at, status: 'conflict', affected: [id], reason: (formal.state === 'withdrawn' ? '这条判断曾被撤回' : '这条判断已登记') +
        '，改变它请写 domain-action: revise，target 填 ' + id + '，并带前版核对值 domain-prior: ' + proposalDigest(formal) };
      if (!proposal.dropped) {
        // A proposal whose object is gone can never be taken in, so it stands in nobody's way.
        const others = new Map([...known, ...[...accepted].filter(([, row]) => pinnedBy(row).every(end => byId.has(end.id))).map(([id, row]) => [id, trial(row)] as const)]);
        others.set(id, trial(statement));
        const faults = checkStatements([...others.values()], { pages: byId, history, receipt }).filter(row => row.id === id);
        if (faults.length) return { ...at, status: statusOf(faults[0]!), reason: [...new Set(faults.map(row => row.reason))].join('；'),
          ...(faults.some(row => row.with) ? { affected: [...new Set(faults.flatMap(row => row.with ?? []))] } : {}) };
        accepted.set(id, statement);
      } else accepted.delete(id);
      made.set(id, { digest, intent: intent.id });
      return { ...at, status: 'recorded', ...(assumed.length ? { assumed } : {}), ...(proposal.dropped && formal ? { reason: '已取消本任务的这项改动，正式判断照旧' } : {}), proposal: { ...proposal, ...(earlier ? { seen: earlier.digest } : {}) } };
    } catch (error) {
      if (!(error instanceof WriteIssue)) throw error;
      return { ...at, status: error.status as DomainResult['status'], reason: error.message, ...(error.choices ? { choices: error.choices } : {}) };
    }
  });
}

export type DomainRow = {
  id: string; kind: Statement['kind']; digest: string; statement: Unapproved;
  /** The judgement in the names people use, for whoever decides on it. */
  says: string;
  /** `eligible` goes into the next preparation. `recheck` is in K, but what it rests on has changed, so no reader follows it. */
  state: 'current' | 'withdrawn' | 'recheck' | 'eligible' | 'held' | 'adopted'; action?: Proposal['action']; reasons?: string[]; affected?: string[];
  /** What taking this in changes for others. */
  impact?: Impact;
};

/** Decides which proposals may go to K's review together with the records as this preparation leaves them. */
export function settleDomain({ pending, official, broken, records, policy, history, receipt }: Pick<Library, 'history' | 'receipt'> & {
  pending: ReadonlyMap<string, Proposal>; official: readonly Statement[]; /** Names whose file is in K and cannot be read. */ broken?: ReadonlySet<string>; records: readonly RecordPage[]; policy?: { review: string; spaces: readonly string[] } }) {
  const pages = new Map(records.map(page => [page.id, page]));
  const formal = new Map(official.map(row => [row.id, row])), changed = new Set(official.filter(undecided).map(row => row.id));
  const sound = [...formal].filter(([id]) => !changed.has(id));
  const held = new Map<string, string[]>(), ready = new Map<string, Statement>(), adopted = new Set<string>();
  const live = [...pending.values()].filter(row => !row.dropped);
  for (const { statement, digest, action, prior } of live) {
    const { id, space } = statement;
    const now = formal.get(id), version = now && proposalDigest(now);
    if (version === digest && !changed.has(id)) adopted.add(id);
    else if (broken?.has(id)) held.set(id, ['正式知识里已有同名声明文件，但它读不出来，请先在知识仓修复']);
    else if (action === 'add' ? now : version !== prior) held.set(id, ['正式声明已有更新，请重新取得后再改']);
    else if (!policy) held.set(id, ['当前工作区没有登记由谁审批领域判断，提议只保留在工作区']);
    else if (!policy.spaces.includes(space)) held.set(id, ['业务范围 ' + space + ' 不在获准登记的范围']);
    else ready.set(id, { ...statement, decision: policy.review + '#' + digest } as Statement);
  }
  let faults: Fault[];
  // Leaving one out can only remove what others clash with, so this ends.
  for (;;) {
    faults = checkStatements([...new Map([...sound, ...ready]).values()], { pages, history, receipt });
    const mine = faults.filter(row => ready.has(row.id)), alone = mine.filter(row => statusOf(row) !== 'conflict');
    // One that cannot stand by itself goes first. What it clashed with may then be fine.
    const refused = Map.groupBy(alone.length ? alone : mine, row => row.id);
    if (!refused.size) break;
    for (const [id, rows] of refused) { ready.delete(id); held.set(id, [...new Set(rows.map(row => row.reason))]); }
  }
  const recheck = Map.groupBy([...faults, ...[...changed].map((id): Fault => ({ id, kind: 'basis', reason: '内容与批准时不同，请核对后更正并重新送审' }))], row => row.id);
  const next = new Map([...sound, ...ready]);
  const effect = (id: string) => {
    const others = [...next.values()].filter(row => row.id !== id), row = ready.get(id);
    return row && impactOf(row, [...others, ...(formal.has(id) ? [formal.get(id)!] : [])], [...others, row], pages);
  };
  const name = (id: string, found = findMember(pages, id)) => found && (found.page.name + (found.kind === 'clause' ? '：' + (found.content as Clause).text : '')) || id;
  const says = (row: Unapproved) => (row.state === 'withdrawn' ? '撤回：' : '') + (row.kind === 'evolution' ?
    `${row.sources.map(({ ref }) => name(exactRef.exec(ref)![2]!, history?.(ref))).join('、')} 的旧引用（${row.change}）→ ${row.destinations.map(({ when, members }) => members.map(({ member }) => name(member)).join('、') + (canonical(when) === '{"always":true}' ? '' : ' 当 ' + canonical(when))).join('；') || '没有后继'}` :
    name(row.subject.id) + (row.kind === 'label' ? ' 又称 ' + row.label : row.kind === 'source' ? ` 对应登记 ${row.external.namespace} ${row.external.key} ${row.external.period}` :
      row.kind === 'is_a' ? ` 是一种 ${name(row.target.id)}（按${row.axis}）` : ` 归入 ${name(row.group.id)}（按${row.axis}）`)) + `，范围 ${row.space}`;
  const rows: DomainRow[] = [
    ...official.map((row): DomainRow => {
      // What this preparation already corrects is not asked again.
      const { decision: _, ...statement } = row, problems = ready.has(row.id) ? undefined : recheck.get(row.id);
      return { id: row.id, kind: row.kind, digest: proposalDigest(row), says: says(statement as Unapproved), statement: statement as Unapproved,
        state: row.state === 'withdrawn' ? 'withdrawn' : problems ? 'recheck' : 'current',
        ...(problems ? { reasons: [...new Set(problems.map(problem => problem.reason))], affected: [...new Set(problems.flatMap(problem => problem.with ?? []))] } : {}) };
    }),
    ...live.map(({ statement, digest, action }): DomainRow => ({ id: statement.id, kind: statement.kind, digest, says: says(statement), statement, action,
      state: ready.has(statement.id) ? 'eligible' : adopted.has(statement.id) ? 'adopted' : 'held', ...(held.has(statement.id) ? { reasons: held.get(statement.id) } : {}),
      ...(impact => impact && { impact })(effect(statement.id)) })),
  ];
  return { ready: [...ready.values()], rows };
}
