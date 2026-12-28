import { canonical, canonicalDigest, Problem } from '../../shared/values.mjs';
import type { AuthoringContext, WriteGroup, WriteIntent, WriteItem, WriteRequest } from '../../ports/authoring.mjs';
import type { Clause, Identity, Page } from '../../knowledge/records.mjs';
import type { Row } from '../../knowledge/inventory.mjs';
import type { Branch, Rule } from '../../knowledge/rules.mjs';
import { actions, asList, states } from '../../knowledge/grid.mjs';
import { identifier, names } from '../../knowledge/identity.mjs';
import { objectType, relation } from '../../knowledge/model/vocabulary.mjs';
import { fieldWithdrawalPending, mergeCandidates, storedEvidence } from '../../knowledge/merge.mjs';
import { normalizeEffect, scalar } from '../../knowledge/model/semantics.mjs';
import { clauseUse } from '../../knowledge/projection/clauses.mjs';
import { fixedRevision, localId } from '../../knowledge/projection/formal-identity.mjs';
import { revisions } from '../../knowledge/revisions.mjs';
import { ordinaryKey, type Candidate, type Claim, type RecordEdit } from '../../knowledge/reconstruction/revisions.mjs';
import { historySteps, localReading, locations, validate, type History, type Observation } from './item.mjs';
import { review } from './review.mjs';
import { normalizeWriteRequest } from './authoring-form.mjs';
import { candidateReferences, rowReference, selectionKey, selections, short,
  type ObjectDetail, type Selected } from './authoring-references.mjs';
import { axes, conditions, conditionText, exitEvidenceGap, listed, literal, outcome, required, WriteIssue } from './authoring-observations.mjs';
import { draftOptions } from './authoring-draft.mjs';

export { normalizeWriteRequest, parseWriteForm } from './authoring-form.mjs';
export { writeReferences } from './authoring-references.mjs';
export { openWriteDraft } from './authoring-draft.mjs';

type Draft = {
  history: History;
  candidate: Candidate;
  written: Map<string, string>;
  deps: Map<string, Observation>;
};
type Basis = { ids: string[]; refs: Observation[]; originals: string[] };

const businessKinds = ['observation', 'implementation', 'document', 'requirement', 'proposal'];
const editOps = new Set(['rename', 'replace', 'withdraw', 'challenge']);
const same = (left: unknown, right: unknown) => canonical(left) === canonical(right);
const unique = (values: string[]) => [...new Set(values)];
const current = (history: History) => revisions(history.submissions).current;

function kind(value = 'observation') {
  if (!businessKinds.includes(value)) throw new WriteIssue('unsupported', '请使用已登记的事实性质，批准由原入口核验');
  return value;
}

function marks(history: History) {
  return [...locations(history.task), ...history.observations, ...localReading([history]).locations];
}

function scans(history: History) {
  const work = history.task.scan?.items.find(item => item.item === history.task.item);
  return history.task.scan?.inventory.filter(row => !work || work.rows.includes(row.id)) ?? [];
}

function inventory(draft: Draft) {
  const retained = (current(draft.history)?.inventory ?? []).filter(row =>
    !draft.candidate.withdraw?.some(entry => !entry.kind && !entry.rule && entry.id === row.id));
  return [...new Map([...scans(draft.history), ...retained, ...draft.candidate.inventory ?? []].map(row => [row.id, row])).values()];
}

function mergeCurrent(histories: History[], baseline: Page[], configured: AuthoringContext['vocabulary']) {
  return mergeCandidates(histories.map(history => ({ ...history, observations: marks(history) })), baseline, configured);
}

function objectEndpoints(claim: Claim) {
  if (claim.form === 'rule') {
    const { controls, applies_to } = (claim as Rule).detail;
    return [controls, ...asList(applies_to)];
  }
  return claim.form === 'link' ? [claim.subject, (claim.detail as { to: string }).to] : [claim.subject];
}

const sameMaterial = (a: Observation, b: Observation) =>
  a.source === b.source && a.path === b.path && a.version === b.version;
function overlapsMaterial(a: Observation, b: Observation) {
  if (!sameMaterial(a, b)) return false;
  if (!a.lines || !b.lines) return true;
  const [start, end] = a.lines.split('-').map(Number);
  const [otherStart, otherEnd] = b.lines.split('-').map(Number);
  return start! <= otherEnd! && otherStart! <= end!;
}
const noIdentityPolicy = '当前工作区没有可用身份登记策略，已保存局部对象。由管理者核当前 K 和登记策略后可补锚。';
const noIdentityAnchor = '已装身份登记策略。请用 read 回读定义处，将稳定职责原样填入 anchor，例如“记录工具借出和归还”，以该次依据作 basis，并用 object 的 target 指定已保存的局部对象短号。';

function instanceNumber(anchor: string) {
  return /^(?:[#@]?\d[\d._:/-]*|第?\d+号|[\p{L}][\p{L}\d_]*[-_:#]\d[\p{L}\d_-]*|[a-z]{1,10}\d{2,}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/iu.test(anchor);
}

function failed(id: string, intent: WriteIntent, status: WriteItem['status'], reason: string): WriteItem {
  return { id: intent.id, group: id, status, reason };
}

function selectReference(context: AuthoringContext, available: Selected[], value: string, kind?: Selected['view']['kind'], preferred?: string) {
  const suitable = available.filter(row => !kind || row.view.kind === kind);
  const exact = suitable.filter(row => row.view.ref === value || row.observation?.id === value || row.row?.id === value);
  const version = fixedRevision(value);
  const formal = !exact.length && kind !== 'evidence' ? available.filter(row =>
    row.formal && (version ? row.formal.ref === value : row.formal.id === value)) : [];
  if (!exact.length) {
    if (kind === 'evidence' && (version || context.baseline.some(({ record }) => record.type === 'Evidence' && record.id === value))) {
      throw new WriteIssue('needs_evidence', '正式读口引用不能用作本次写入依据，请用 read 取得当前工作项获准的原位并填写 basis');
    }
    if (version && version !== context.histories[0]?.task.knowledge.commit) {
      throw new WriteIssue('stale_input', '正式目标版本与本次固定知识版本不符，请从当前正式读口重新取得目标');
    }
    if (version && !formal.length) {
      throw new WriteIssue('stale_input', '本次可写范围未能确认此正式目标及成员版本，请核当前正式读口和评审');
    }
    if (kind !== 'evidence' && !formal.length && value.includes('/') && available.some(row =>
      row.formal && value.startsWith(localId(row.formal.page, '')))) {
      throw new WriteIssue('stale_input', '本次可写范围未能确认此正式成员，请核当前正式读口和评审');
    }
  }
  const identified = kind ? formal.filter(row => row.view.kind === kind) : formal;
  if (formal.length && !identified.length) throw new WriteIssue('unsupported', '正式目标的成员类型不适用于本次操作');
  const expiredShort = /^(?:object|registered(?:-[a-z]+)?|claim|clause|link|field|basis|action|state|exit|message)-[a-f0-9]{20}$/i.test(value);
  const matches = exact.length ? exact : identified.length ? identified : expiredShort ? [] :
    suitable.filter(row => row.view.name === value || row.aliases?.includes(value));
  const chosen = preferred ? matches.find(row => row.view.item === preferred) : undefined;
  if (chosen?.row && exact.length && exact.every(row => row.row?.id === chosen.row!.id)) return { selected: chosen };
  const byMember = new Map(matches.map(row => [selectionKey(row), row]));
  if (byMember.size === 1) return { selected: chosen ?? [...byMember.values()][0]!, formal: identified.length > 0 };
  if (byMember.size > 1) {
    const issue = new WriteIssue('ambiguous', '多个当前位置匹配“' + value + '”，请指定实际业务引用');
    throw Object.assign(issue, { choices: matches.map(row => row.view) });
  }
  if (kind === 'evidence') {
    const refs = value.trim().split(/[,，、\s]+/);
    if (refs.length > 1 && refs.every(ref => /^(?:basis-[a-f0-9]{20}|[a-f0-9]{64})$/i.test(ref))) {
      throw new WriteIssue('ambiguous', 'basis 或 stage-basis 每行只填一个依据编号，多条请重复原字段。进程内每个数组元素放一个编号。');
    }
  }
  const expired = /^(?:object|registered|claim|clause|link|field|basis|action|state|exit|message)-/.test(value);
  throw new WriteIssue(expired ? 'stale_input' : 'needs_evidence', '在当前可用范围未核实“' + value + '”');
}

function recordChange(intent: WriteIntent, selected: Selected, basis: Basis, to?: string): RecordEdit {
  const record = selected.page!;
  const collection = selected.collection ?? 'name';
  const prior = selected.member ?? record.name;
  if (collection === 'name' && intent.op !== 'rename') throw new WriteIssue('unsupported', '请定位要订正或撤回的正式成员');
  if (typeof prior !== 'string' && (record.type === 'BusinessRule' && intent.op !== 'withdraw' ||
      prior.kind === 'requirement' || record.approval?.authority ||
      'approval' in prior && prior.approval || 'valid' in prior && prior.valid || 'rev' in prior && prior.rev !== undefined)) {
    throw new WriteIssue('unsupported', '正式规则或获批条款须走原作用点及正式决定修订');
  }
  if (collection === 'fields' && intent.op === 'rename') {
    throw new WriteIssue('unsupported', 'rename 用于对象显示名。已有字段可用 replace 订正 text、value 或 unit。新格式可另登记字段并明确适用条件。');
  }
  const change = intent.op === 'withdraw' ? undefined : intent.op === 'rename' ? { name: required(intent.name, '新显示名') } : {
    ...(intent.text !== undefined ? { text: intent.text } : {}),
    ...(collection === 'fields' && intent.value !== undefined ? { value: intent.value } : {}),
    ...(collection === 'fields' && intent.unit !== undefined ? { unit: intent.unit } : {}),
    ...(collection === 'links' && to !== undefined ? { to } : {}),
    ...(collection === 'links' && intent.relation !== undefined ? { rel: intent.relation } : {}),
  };
  if (change && !Object.keys(change).length) throw new WriteIssue('ambiguous', '请给出该成员可编辑的业务字段');
  return { record: record.id, collection, member: selected.member?.id,
    before: canonicalDigest(prior), reason: intent.reason ?? '原位订正', evidence: basis.ids, change };
}

function compileGroup(context: AuthoringContext, histories: History[], id: string, intents: WriteIntent[],
    contested: ReadonlySet<string>, frozen: ReturnType<typeof draftOptions>, steps: ReturnType<typeof historySteps>,
    observeEdit?: (intent: WriteIntent, selected: Selected) => void): { group: WriteGroup; after: History[] } {
  const available = selections({ ...context, histories });
  const explicit = new Map<string, Selected>();
  const drafts = new Map<string, Draft>();
  const dependencies = new Map<string, History>();
  const gaps: string[] = [];
  const items: WriteItem[] = [];
  const baseline = [...context.baseline];
  const revised = new Set<string>();
  const passages = new Map<string, string | undefined>();
  const promotions = new Map<string, { intent: string; identity: Identity; evidence: string[] }>();
  const linkedDrafts = new Set<string>();
  const sharedEdits: { intent: string; record: string; member: string; choice: Selected; operation: string }[] = [];
  let before: ReturnType<typeof mergeCurrent> | undefined;
  const currentChanges = () => before ??= mergeCurrent(histories, baseline, context.vocabulary);

  function requireFormalTarget(selected: Selected) {
    if (context.hiddenSubmissions) {
      throw new WriteIssue('denied', '本次可见范围不足以确认正式目标的当前候选，请按获准评审核定目标');
    }
    const page = selected.page!;
    const { member, collection } = selected;
    const changes = currentChanges();
    const blocked = changes.blocked?.some(row => row.record === page.id && (!row.member || row.member === member?.id));
    const after = changes.modified.find(change => change.id === page.id)?.after;
    if (blocked || after && (!same([page.identity, page.type, page.approval], [after.identity, after.type, after.approval]) ||
      (collection ? !same(member, after[collection]?.find(row => row.id === member?.id)) :
        !same([page.name, page.aliases], [after.name, after.aliases])))) {
      throw new WriteIssue('stale_input', '正式目标在本次候选中已有变更或尚未核定，请重新核对当前评审中的维护位置');
    }
  }

  function select(value: string, kind?: Selected['view']['kind'], preferred?: string): Selected {
    if (value.startsWith('@')) {
      const selected = explicit.get(value.slice(1));
      if (!selected) throw new WriteIssue('blocked', '同组前序意图尚无可用结果：' + value);
      if (kind && selected.view.kind !== kind) throw new WriteIssue('ambiguous', value + ' 所指的业务类型不同');
      return selected;
    }
    const { selected, formal } = selectReference(context, available, value, kind, preferred);
    if (formal) requireFormalTarget(selected);
    return selected;
  }

  function dependOn(history: History) {
    dependencies.set(history.task.item, history);
  }

  function draftFor(intent: WriteIntent, preferred?: History, evidence?: History) {
    const selected = intent.item ?? preferred?.task.item ?? context.item ?? evidence?.task.item ??
      (histories.length === 1 ? histories[0]?.task.item : undefined);
    if (!selected) throw new WriteIssue('ambiguous', '请指定这项变更所属的工作项或原位引用');
    const history = histories.find(history => history.task.item === selected);
    if (!history) throw new WriteIssue('denied', '工作项不在本次获准范围');
    if ((editOps.has(intent.op) || intent.op === 'object' && intent.anchor && intent.target) && preferred && preferred.task.item !== selected) {
      throw new WriteIssue('stale_input', '订正必须落在实际维护位置');
    }
    const existing = drafts.get(selected);
    if (existing) return existing;
    const next = steps.guard(history);
    dependOn(history);
    const { workspace, task, item } = history.task;
    const draft: Draft = { history, written: new Map(), deps: new Map(), candidate: {
      workspace, task, item, input: next.input, revision: next.revision, authoring: true,
    } };
    drafts.set(selected, draft);
    return draft;
  }

  function evidenceFor(draft: Draft, references: readonly string[], reread = false): Basis {
    const refs = new Map<string, Observation>();
    for (const reference of references) {
      const entry = select(reference, 'evidence', draft.history.task.item);
      const observation = entry.observation!;
      const source = entry.history!;
      dependOn(source);
      refs.set(observation.id, observation);
      draft.deps.set(observation.id, observation);
      if (reread && !passages.has(observation.id)) {
        const value = context.evidenceText?.(source, observation);
        passages.set(observation.id, value);
      }
      if (reread && passages.get(observation.id) === undefined) {
        throw new WriteIssue('needs_evidence', '请回读当前原位依据 ' + entry.view.ref);
      }
    }
    return { ids: [...refs.keys()], refs: [...refs.values()], originals: [...refs.keys()].flatMap(id => {
      const value = passages.get(id);
      return value === undefined ? [] : [value];
    }) };
  }

  function declaration(draft: Draft, selected: Selected) {
    if (selected.page) return selected.page.id;
    const claim = selected.claim!;
    const owner = selected.history!;
    dependOn(owner);
    if (owner.task.item !== draft.history.task.item || !draft.candidate.claims?.includes(claim)) {
      // A cross-item copy binds the identity and its proof. Its title is maintained by the originating item.
      const detail = claim.detail as ObjectDetail;
      const copied = owner.task.item === draft.history.task.item ? claim : { ...claim, detail: {
        type: detail.type, name: detail.name, identity: detail.identity,
      } };
      evidenceFor(draft, claim.evidence);
      if (!(draft.candidate.claims ?? []).some(row => row.form === 'object' && row.subject === claim.subject)) {
        (draft.candidate.claims ??= []).push(copied);
      }
    }
    return claim.subject;
  }

  function add(draft: Draft, claim: Claim) {
    (draft.candidate.claims ??= []).push(claim);
    return candidateReferences(draft.history, claim);
  }

  function registeredIdentity(intent: WriteIntent, basis: Basis, type: string, scope: string, prior?: Basis): Identity | undefined {
    const policy = context.identity;
    if (!policy) return undefined;
    const requested = intent.anchor?.trim().normalize('NFC');
    if (requested && instanceNumber(requested)) {
      throw new WriteIssue('needs_evidence', '单次实例编号不能作登记锚点，请回读稳定的概念定义或职责原文');
    }
    let source = basis.refs[0]!;
    let anchor = requested;
    if (requested) {
      const matches = basis.refs.filter((ref, index) => basis.originals[index]?.normalize('NFC').includes(requested) &&
        (!prior || prior.refs.some(old => overlapsMaterial(old, ref))));
      if (!matches.length) {
        throw new WriteIssue('needs_evidence', prior ? '补锚须回读原对象同一版材料的原位或覆盖原位的区段，并逐字给出其中稳定的概念锚点' :
          'anchor 须逐字取自 basis 所指材料的稳定概念定义或职责');
      }
      if (matches.some(ref => !sameMaterial(ref, matches[0]!))) {
        throw new WriteIssue('ambiguous', '同一短语见于多个来源位置，请用 basis 选定一个实际定义处');
      }
      source = matches[0]!;
    } else if (/\.(?:md|txt|rst|adoc)$/i.test(source.path)) {
      anchor = /^\s*(?:#{1,6}\s+([^\r\n]+)|((?:现行|已生效)?条款\s*\d+))/u.exec(basis.originals[0] ?? '')?.slice(1).find(Boolean);
    }
    return anchor ? { namespace: policy.namespace, period: policy.period,
      key: short('anchor', [source.source, source.path, anchor, type, scope]) } : undefined;
  }

  function promoteObject(draft: Draft, intent: WriteIntent, selected: Selected, proof: Basis, type: string, name: string) {
    const prior = selected.claim;
    if (!prior || (prior.detail as ObjectDetail).identity) {
      throw new WriteIssue('unsupported', '此对象已有正式登记。新增证据可另写陈述，既有身份沿原登记入口维护');
    }
    if (prior.kind === 'proposal') throw new WriteIssue('needs_evidence', '此对象仍是局部提议，请先核实原有职责和适用范围');
    if (selected.view.ref !== intent.target || !selected.history) {
      throw new WriteIssue('ambiguous', '补锚须在 target 使用当前 review 返回的局部对象短号');
    }
    if (!context.identity) throw new WriteIssue('denied', noIdentityPolicy);
    if (context.hiddenSubmissions) {
      throw new WriteIssue('denied', '当前获准范围不足以核对本任务各处的对象引用，请在能核对相关工作项的范围补锚');
    }
    if (name !== (prior.detail as ObjectDetail).name || intent.scope && intent.scope !== prior.scope) {
      throw new WriteIssue('ambiguous', '补锚沿用原显示名、类型和适用域。确定身份后可以另行订正显示名');
    }
    if (promotions.has(prior.subject)) throw new WriteIssue('contradiction', '同一局部对象有多个补锚意图');
    const previous = evidenceFor(draft, prior.evidence);
    const identity = registeredIdentity(intent, proof, type, prior.scope, previous)!;
    const key = identifier(identity, baseline);
    const collisions = [...available, ...explicit.values()].filter(entry => entry.view.kind === 'object' &&
      (entry.page?.id === key || entry.claim?.subject !== prior.subject &&
        same((entry.claim?.detail as ObjectDetail | undefined)?.identity, identity)));
    if (collisions.length) throw Object.assign(new WriteIssue('ambiguous', '此概念锚点已有登记，须先明确区分两项身份或经原登记入口处理'),
      { choices: collisions.map(entry => entry.view) });

    let output: Selected | undefined;
    for (const history of histories) {
      const item = history.task.item;
      const candidate = current(history);
      const declarations = candidate?.claims?.filter(claim => claim.form === 'object' && claim.subject === prior.subject) ?? [];
      const otherUse = candidate?.claims?.some(claim => objectEndpoints(claim).includes(prior.subject)) ||
        candidate?.inventory?.some(row => row.on === prior.subject || row.owner === prior.subject || row.conditions &&
          !Array.isArray(row.conditions) && Object.values(row.conditions).some(axis => axis.of === prior.subject)) ||
        candidate?.cells?.some(cell => cell.controls === prior.subject);
      if (item !== draft.history.task.item && !declarations.length && !otherUse) continue;
      if (declarations.some(claim => {
        const detail = claim.detail as ObjectDetail;
        return detail.identity || detail.type !== type;
      })) throw new WriteIssue('contradiction', '相关工作项已有不同的类型或身份登记，补锚待核');
      const target = draftFor({ ...intent, item });
      const copies = declarations.length ? declarations : [prior];
      for (const copy of copies) {
        evidenceFor(target, copy.evidence);
        evidenceFor(target, proof.ids);
        const key = ordinaryKey(copy);
        if (declarations.includes(copy) && !target.candidate.withdraw?.some(row => row.kind === 'claim' && row.id === key)) {
          (target.candidate.withdraw ??= []).push({ kind: 'claim', id: key, reason: '补充当前材料稳定锚点', evidence: proof.ids });
        }
        const addition = add(target, { ...copy, detail: { ...copy.detail as ObjectDetail, identity },
          evidence: unique([...copy.evidence, ...proof.ids]) })[0]!;
        if (item === draft.history.task.item && ordinaryKey(copy) === ordinaryKey(prior)) output = addition;
      }
      linkedDrafts.add(item);
    }
    promotions.set(prior.subject, { intent: intent.id, identity, evidence: proof.ids });
    return output!;
  }

  function reconcilePromotions() {
    const renames = intents.flatMap(intent => intent.op === 'rename' ? explicit.get(intent.id) ?? [] : []);
    for (const draft of drafts.values()) {
      const claims = draft.candidate.claims;
      if (!claims) continue;
      for (const [subject, promotion] of promotions) {
        const declarations = claims.filter(claim => claim.form === 'object' && claim.subject === subject);
        if (!declarations.length) continue;
        const renamed = renames.findLast(entry => entry.history?.task.item === draft.history.task.item && entry.claim?.subject === subject);
        const prior = renamed?.claim ?? declarations.at(-1)!;
        evidenceFor(draft, promotion.evidence);
        const binding: Claim = { ...prior, detail: { ...prior.detail as ObjectDetail, identity: promotion.identity },
          evidence: unique([...declarations.flatMap(claim => claim.evidence), ...promotion.evidence]) };
        claims.splice(claims.indexOf(declarations[0]!), 1, binding);
        for (const duplicate of declarations.slice(1)) claims.splice(claims.indexOf(duplicate), 1);
        const selected = candidateReferences(draft.history, binding)[0]!;
        for (const result of items) {
          const entry = explicit.get(result.id);
          if (result.item !== draft.history.task.item || entry?.claim?.form !== 'object' || entry.claim.subject !== subject) continue;
          result.ref = selected.view.ref;
          result.after = selected.view.name;
        }
      }
    }
  }

  function addRow(draft: Draft, row: Row) {
    (draft.candidate.inventory ??= []).push(row);
    return rowReference(draft.history, row)!;
  }

  function sharedMember(history: History, claim: Claim) {
    const resolve = names(current(history), baseline);
    const owner = resolve(claim.subject);
    const detail = claim.detail as { name?: string; value?: unknown; unit?: string; rel?: string; to?: string; scope?: string } | undefined;
    const proof = marks(history).filter(ref => claim.evidence.includes(ref.id) && ref.version && ref.digest).map(ref => storedEvidence(ref).id);
    if (!proof.length) return;
    const candidates = available.filter(({ page, member, collection }) => {
      if (!page || !member || member.scope !== claim.scope || !proof.every(id => member.evidence.includes(id))) return false;
      if (claim.form === 'field') return page.id === owner && collection === 'fields' && 'name' in member &&
        member.name === detail?.name && member.unit === detail?.unit && same(member.value, detail?.value);
      if (claim.form === 'link') return page.id === owner && collection === 'links' && 'to' in member && detail?.to &&
        member.to === resolve(detail.to) && member.rel === relation(detail.rel ?? '', page.type,
          baseline.find(page => page.record.id === member.to)?.record.type ?? '', context.vocabulary)?.value &&
        member.qualifier === detail.scope;
      return collection === 'claims' && member.text === claim.text && (page.id === owner ||
        ['document', 'requirement'].includes(claim.kind) && page.type === 'Observation' && page.name === claim.subject);
    });
    return candidates.length === 1 ? candidates[0] : undefined;
  }

  function actionAt(draft: Draft, event: string, target: string) {
    const eligible = actions(inventory(draft)).filter(row => row.name === event);
    const exact = eligible.find(action => action.on === target);
    const action = exact ?? (eligible.length === 1 ? eligible[0] : undefined);
    if (!action || action.differences.length) throw new WriteIssue('needs_evidence', '缺少可核的动作和值域清点：' + event);
    return action;
  }

  function bindInventory(draft: Draft, event: string, target: string, scope: string) {
    const own = new Set([...inventory(draft).map(row => row.id),
      ...draft.candidate.withdraw?.flatMap(entry => !entry.kind && !entry.rule ? [entry.id] : []) ?? []]);
    const retained = available.filter(({ row, history }) => !row || !history ||
      !drafts.get(history.task.item)?.candidate.withdraw?.some(entry => !entry.kind && !entry.rule && entry.id === row.id));
    for (const selected of [...retained, ...explicit.values()]) {
      const { row, history } = selected;
      if (!row || !history || own.has(row.id) || row.by !== 'read' || !row.scope) continue;
      const action = row.kind === 'event' && row.name === event && row.on === target && row.scope === scope;
      const state = row.kind === 'state' && row.owner === target && (!row.forEvent || row.forEvent === event);
      if (!action && !state) continue;
      dependOn(history);
      evidenceFor(draft, row.evidence);
      addRow(draft, row);
      own.add(row.id);
    }
  }

  function register(draft: Draft, intent: WriteIntent, basis: Basis, target: string) {
    const scope = required(intent.scope, '清点适用范围');
    const entry = required(intent.entry, '清点类型');
    const event = intent.event;
    const original = basis.refs[0]!;
    const line = original.lines ? Number(original.lines.split('-')[0]) : undefined;
    const start = { by: 'read' as const, scope, evidence: basis.ids };
    let row: Omit<Row, 'id'>;
    switch (entry) {
      case 'action':
        row = { ...start, kind: 'event', name: required(event, '动作'), on: target, conditions: axes(intent, basis.originals) };
        break;
      case 'state': {
        const values = intent.values ? listed(intent.values) : [];
        const stateless = intent.state === 'stateless' ? required(intent.reason, '与原状态无关的依据说明') : undefined;
        if (Boolean(stateless) === Boolean(values.length) ||
            values.some(value => !basis.originals.some(source => literal(source, value)))) {
          throw new WriteIssue('needs_evidence', '请提供已核的状态定义或单独说明该作用点与原状态无关');
        }
        row = { ...start, kind: 'state', owner: target, values, stateless, forEvent: event };
        break;
      }
      case 'exit': {
        const name = required(event, '出口所属动作');
        bindInventory(draft, name, target, scope);
        const action = actionAt(draft, name, target);
        const when = conditions(intent.when, action.axes);
        const effect = outcome(intent.effect);
        const exitState = intent.state && intent.state !== 'stateless' ? listed(intent.state).sort() : undefined;
        const known = states(inventory(draft), action.on, name);
        if (exitState?.some(value => !known.includes(value))) throw new WriteIssue('needs_evidence', '出口所用原状态尚未独立登记');
        const gap = exitEvidenceGap(basis.originals, when, effect, action.axes, exitState, known);
        if (gap) throw new WriteIssue('needs_evidence', gap);
        row = { ...start, kind: 'exit', entry: name, event: name, on: target, line,
          clause: line ? undefined : original.path, exitWhen: when, exitState, observedEffect: effect };
        break;
      }
      case 'message': {
        const name = required(intent.name, '消息名称');
        const version = intent.version;
        if (!basis.originals.some(source => literal(source, version ? name + '.' + version : name))) {
          throw new WriteIssue('needs_evidence', '未读到该消息和实际版本');
        }
        row = { ...start, kind: 'message', name, version, way: intent.way ?? '原文类型登记', keys: [] };
        break;
      }
      default:
        throw new WriteIssue('unsupported', '当前清点支持动作、状态、出口和消息');
    }
    const id = short('read', [draft.history.task.task, target, entry, row.name ?? row.event, row.scope,
      row.exitWhen, row.exitState, basis.refs.map(ref => [ref.source, ref.path, ref.lines])]);
    const existing = inventory(draft).find(row => row.id === id);
    if (existing && !same(existing, { id, ...row })) {
      throw new WriteIssue('contradiction', '该原位已有清点，先核对具体条件、值域或效果');
    }
    return { selected: existing ? rowReference(draft.history, existing)! : addRow(draft, { id, ...row }), unchanged: Boolean(existing) };
  }

  function writeRule(draft: Draft, intent: WriteIntent, basis: Basis, target: string,
      use: string | string[], name: string, nature: string, scope: string, previous?: Selected,
      observed?: { event: string; exit: Row; state?: string[]; stage?: string; stageEvidence?: string[] }, formal?: Clause) {
    const branch = previous?.branch;
    const event = required(intent.event ?? branch?.event ?? observed?.event, '规则动作');
    bindInventory(draft, event, target, scope);
    const action = actionAt(draft, event, target);
    const exit = observed?.exit ?? (intent.exit ? select(intent.exit, 'exit', draft.history.task.item).row :
      inventory(draft).find(row => row.kind === 'exit' && row.id === branch?.exit));
    if (!exit || !inventory(draft).some(row => row.id === exit.id)) {
      throw new WriteIssue('needs_evidence', '请选择当前工作项已核的出口，并独立登记动作和出口');
    }
    const effect = observed?.exit.observedEffect ?? (intent.effect ? outcome(intent.effect) : branch?.effect ?? outcome(undefined));
    for (const event of effect.sends ?? []) {
      const message = (row: Row) => row.kind === 'message' && (row.version ? row.name + '.' + row.version : row.name) === event;
      if (inventory(draft).some(message)) continue;
      const source = [...available, ...explicit.values()].find(selected => selected.row?.by === 'read' && message(selected.row));
      if (!source?.row || !source.history) continue;
      dependOn(source.history);
      evidenceFor(draft, source.row.evidence);
      addRow(draft, source.row);
    }
    const when = observed?.exit.exitWhen ?? (intent.when ? conditions(intent.when, action.axes) : branch?.when ?? {});
    if (exit.observedEffect && (exit.on !== target || exit.event !== event || !same(exit.exitWhen, when) ||
        !same(normalizeEffect(exit.observedEffect), normalizeEffect(effect)))) {
      throw new WriteIssue('contradiction', '分支的动作、条件或结果与已核出口不同');
    }
    const state = observed?.state ?? (intent.state === 'stateless' ? undefined : intent.state ? listed(intent.state).sort() : branch?.state);
    const stateless = !state ? inventory(draft).find(row => row.kind === 'state' && row.owner === target && row.stateless &&
      (!row.forEvent || row.forEvent === event) && (row.scope === scope || row.evidence.some(id => exit.evidence.includes(id))))?.stateless ??
      (branch?.exit === exit.id && branch.event === event ? previous?.rule?.detail.stateless : undefined) : undefined;
    if (!state?.length && !stateless) throw new WriteIssue('needs_evidence', '请核对实际初态，或独立说明此作用点与初态无关');
    if (state?.some(value => !states(inventory(draft), action.on, event).includes(value))) {
      throw new WriteIssue('needs_evidence', '规则所用初态未在同一动作范围登记');
    }
    if (exit.observedEffect && !same(exit.exitState?.slice().sort(), state?.slice().sort())) {
      throw new WriteIssue('contradiction', '分支原状态与已核出口不同');
    }
    let stage = branch?.stage ?? observed?.stage;
    let stageEvidence = branch?.stageEvidence ?? observed?.stageEvidence;
    if (intent.stage !== undefined || intent.stageBasis !== undefined) {
      stage = undefined;
      stageEvidence = undefined;
      if (!intent.stage?.trim() || !intent.stageBasis?.length) gaps.push(name + ' 的阶段缺少原位依据，保留已核条款');
      else {
        const stageBasis = evidenceFor(draft, intent.stageBasis, true);
        if (!stageBasis.originals.some(source => literal(source, intent.stage!)) ||
            !stageBasis.refs.some(ref => exit.evidence.includes(ref.id) || basis.refs.some(original =>
              original.source === ref.source && original.path === ref.path && original.version === ref.version &&
              stageBasis.originals.some(source => literal(source, event))))) {
          throw new WriteIssue('needs_evidence', '阶段未在指定原位核实');
        }
        stage = intent.stage;
        stageEvidence = stageBasis.ids;
      }
    }
    if (stageEvidence) evidenceFor(draft, stageEvidence);
    const refs = unique([...basis.ids, ...stageEvidence ?? []]);
    const premises = intent.premise ? [...intent.premise] : branch?.premises;
    if (intent.premise?.length && !same(intent.premise, branch?.premises)) {
      throw new WriteIssue('unsupported', '复杂前提需先登记可计算守卫，原话已随请求保留');
    }
    const assigned = draft.candidate.claims?.find(claim => claim.form === 'rule' && claim.subject === name) as Rule | undefined;
    const old = previous?.rule ?? (current(draft.history)?.claims?.find(claim => claim.form === 'rule' && claim.subject === name) as Rule | undefined);
    const before = assigned ?? old;
    const description = intent.text ?? branch?.text ?? formal?.text ?? (observed ? name : before?.text ?? name);
    const point = [target, use, event, scope, stage, state, when];
    const branchId = short('branch', [...point, exit.id, effect, refs, description, premises]);
    const next: Branch = {
      ...branch, id: branchId, exit: exit.id, event, state, when, effect, evidence: refs,
      text: description, premises, ...(previous?.rule && branch ? { revises: branch.id } : {}),
      ...(formal ? { replaces: formal.id, replaceWhole: true as const } : {}),
      ...(stage ? { stage, stageEvidence } : { stage: undefined, stageEvidence: undefined }),
    };
    const stateBasis = stateless ? previous?.page?.stateless ?? stateless : undefined;
    if (before && (!same(before.detail.applies_to, use) || before.detail.controls !== target || before.scope !== scope ||
        before.kind !== nature || Boolean(before.detail.stateless) !== Boolean(stateBasis))) {
      throw new WriteIssue('contradiction', '该名称已用于另一作用点或前提，请选定正确维护位置');
    }
    const equivalent = before?.detail.branches.find(other => same([other.exit, other.event, other.stage, other.state, other.when,
      other.effect, other.text ?? before.text, other.premises],
      [next.exit, next.event, next.stage, next.state, next.when, next.effect, next.text, next.premises]));
    if (!formal && equivalent && (observed || same(equivalent.evidence, next.evidence))) {
      return { selected: candidateReferences(draft.history, before!).find(row => row.branch?.id === equivalent.id)!, unchanged: true };
    }
    if (before?.detail.branches.some(other => other.id !== branch?.id && other.event === event && other.stage === stage &&
        same(other.state, state) && same(other.when, when) && !same(other.effect, effect))) {
      throw new WriteIssue('contradiction', '该作用点已有不同分支结果，请明确订正所针对的原分支');
    }
    const rule: Rule = { subject: name, form: 'rule', kind: nature, scope, text: before?.text ?? description,
      evidence: unique([...assigned?.evidence ?? [], ...refs]), detail: {
        applies_to: use, controls: target, stateless: stateBasis,
        branches: [...assigned?.detail.branches ?? [], next],
      } };
    if (assigned) draft.candidate.claims!.splice(draft.candidate.claims!.indexOf(assigned), 1);
    draft.written.set(next.id, intent.id);
    return { selected: add(draft, rule).at(-1)! };
  }

  function selectDraft(intent: WriteIntent) {
    if (intent.at !== context.revision) throw new WriteIssue('stale_input', '请按当前修订重新打开草稿');
    const choice = frozen.get(required(intent.target, '草稿选项短号'));
    if (!choice) throw new WriteIssue('stale_input', '草稿选项或其精确成员已变化');
    const { view, seed, members } = choice;
    const draft = draftFor({ ...intent, item: intent.item ?? view.item });
    if (draft.history.task.item !== view.item) throw new WriteIssue('stale_input', '草稿所选工作项已经变化');
    const liveRows = new Map(inventory(draft).map(row => [row.id, row]));
    if (members.some(({ row }) => !same(liveRows.get(row.id), row)) || seed &&
        !available.some(row => row.view.ref === seed.view.ref)) {
      throw new WriteIssue('stale_input', '草稿所据出口的内容或原分支已变化');
    }
    const action = actionAt(draft, view.event, view.target);
    const states = unique(members.flatMap(({ row }) => row.exitState ?? []));
    const where = conditions(intent.where, states.length ? { ...action.axes, '原状态': { named: states } } : action.axes);
    const chosen = members.filter(({ row }) => Object.entries(where).every(([field, values]) => {
      const entry = field === '原状态' ? row.exitState : row.exitWhen?.[field];
      return entry !== undefined && asList(entry).every(value => asList(values).includes(value));
    }));
    if (!chosen.length) throw new WriteIssue('needs_evidence', '当前草稿没有满足筛选条件的完整成员');
    const contrary = chosen.find(({ row }) => !same(normalizeEffect(row?.observedEffect), normalizeEffect(view.predicate)));
    if (contrary) throw Object.assign(new WriteIssue('contradiction', '共同效果与出口 ' + contrary.view.ref + ' 不同，请明确筛选适用范围'),
      { choices: [contrary.view] });
    if (chosen.some(({ row }) => view.stage && !seed?.branch?.stageEvidence?.some(id => row.evidence.includes(id)))) {
      throw new WriteIssue('needs_evidence', '所选出口尚未独立核对草稿的作用阶段');
    }
    if (seed && (intent.name || intent.use || intent.kind || intent.stage || intent.stageBasis)) {
      throw new WriteIssue('unsupported', '选择只作用于已显示的草稿谓词和范围，请另开业务意图修改维护位置');
    }
    const use = view.use ?? declaration(draft, select(required(intent.use, '草稿涉及的使用场景'), 'object', view.item));
    const name = intent.name ?? view.name;
    const nature = kind(intent.kind ?? view.kind);
    const compiled = chosen.map(({ row }) => {
      const existing = available.find(entry => entry.history?.task.item === view.item && entry.rule?.subject === name &&
        entry.rule.scope === view.scope && entry.rule.kind === nature && entry.rule.detail.controls === view.target &&
        same(entry.rule.detail.applies_to, use) && entry.branch?.exit === row.id &&
        entry.branch.stage === (intent.stage ?? view.stage) && same(entry.branch.state, row.exitState) &&
        same(normalizeEffect(entry.branch.effect), normalizeEffect(row.observedEffect)) && same(entry.branch.when, row.exitWhen));
      if (existing) return { selected: existing, unchanged: true };
      if (view.premises?.length || view.dependsOn?.length || view.order) {
        throw new WriteIssue('needs_evidence', '新增出口的前提、依赖和顺序需要单独核对，请直接编写');
      }
      return writeRule(draft, intent, evidenceFor(draft, row.evidence), view.target, use, name, nature, view.scope,
        undefined, { event: view.event, exit: row, state: row.exitState, stage: view.stage, stageEvidence: seed?.branch?.stageEvidence });
    });
    const omitted = view.denominator - chosen.length;
    const description = '核对 ' + chosen.length + '/' + view.denominator + ' 个已登记出口' + (omitted ? '，其余 ' + omitted + ' 个保留原处置' : '');
    return { id: intent.id, group: id, item: view.item, ref: compiled[0]?.selected.view.ref,
      status: compiled.every(row => row.unchanged) ? 'unchanged' as const : 'preview' as const, after: description };
  }

  for (const intent of intents) {
    let before: string | undefined;
    let item: string | undefined;
    let reason: string | undefined;
    let checked: Basis | undefined;
    try {
      if (intent.op === 'select') {
        items.push(selectDraft(intent));
        continue;
      }
      const selected = intent.target ? select(intent.target,
        editOps.has(intent.op) ? undefined : 'object', intent.item ?? context.item) : undefined;
      const firstBasis = intent.basis?.[0] ? select(intent.basis[0], 'evidence', intent.item ?? context.item) : undefined;
      const destination = intent.op === 'rule' && intent.exit ? select(intent.exit, 'exit', intent.item ?? context.item).history :
        intent.op === 'inventory' ? firstBasis?.history : selected?.history;
      const draft = draftFor(intent, destination ?? selected?.history, firstBasis?.history);
      item = draft.history.task.item;
      const proof = checked = evidenceFor(draft, intent.basis ?? [], intent.op === 'inventory' || intent.op === 'object' && !!context.identity);
      let output: Selected | undefined;
      let after: string | undefined;
      let unchanged = false;
      if (!proof.ids.length && intent.op !== 'note') {
        throw new WriteIssue('needs_evidence', '请给出当前工作项已登记的原位依据');
      }
      if (selected && editOps.has(intent.op) && intent.op !== 'challenge') {
        observeEdit?.(intent, selected);
        if (revised.has(selected.view.ref) || contested.has(intent.id)) {
          throw new WriteIssue('contradiction', '同一原版有多个编辑，请先决定应采用的变更');
        }
        revised.add(selected.view.ref);
        before = selected.view.name;
      }
      if (intent.op === 'note' || intent.op === 'challenge') {
        after = required(intent.text, '原话或相反解释');
        const note = intent.op === 'challenge' ? '待核订正 ' + required(intent.target, '原判断') + '：' + after : after;
        if (proof.ids.length) {
          (draft.candidate.decisions ??= []).push({ topic: intent.target ?? '有据摘记', scope: '当前工作项',
            status: '待确认', basis: proof.ids, reason: note });
        } else (draft.candidate.unknown ??= []).push(note);
      } else if (intent.op === 'object') {
        const name = required(intent.name ?? selected?.view.name, '对象名称');
        const type = required(intent.type ?? (selected?.claim?.detail as ObjectDetail | undefined)?.type ?? selected?.page?.type, '对象类型');
        if (!objectType(type, context.vocabulary)) throw new WriteIssue('unsupported', '对象类型尚未在有效词表登记');
        if (selected) {
          const oldType = (selected.claim?.detail as ObjectDetail | undefined)?.type ?? selected.page?.type;
          if (oldType !== type) throw new WriteIssue('contradiction', '所选身份已登记为另一种对象类型');
          if (intent.anchor) output = promoteObject(draft, intent, selected, proof, type, name);
          else {
            output = selected;
            unchanged = true;
          }
        } else {
          const source = proof.refs[0]!;
          const scope = intent.scope ?? '材料所述角色';
          const identity = registeredIdentity(intent, proof, type, scope);
          const subject = identity ? identifier(identity, baseline) : short('local', [draft.candidate.task, item, source.id, type, scope, name]);
          const identical = [...available, ...explicit.values()].filter(row => row.view.kind === 'object' &&
            (row.claim?.subject === subject || row.page?.id === subject || identity &&
              same((row.claim?.detail as ObjectDetail | undefined)?.identity, identity)));
          if (identical.length) {
            const match = identical.find(row => row.view.name === name || row.aliases?.includes(name));
            if (!match) throw new WriteIssue('ambiguous', '原位角色已登记，请指明复用的身份或另一个稳定锚点');
            output = match;
            unchanged = true;
          } else {
            const claim: Claim = { subject, form: 'object', kind: 'observation', scope,
              text: name, evidence: proof.ids, detail: { type, name, identity } };
            output = add(draft, claim)[0];
          }
          if (!identity) {
            reason = context.identity ? noIdentityAnchor : noIdentityPolicy;
            gaps.push(name + '：' + reason);
          }
        }
      } else if (intent.op === 'inventory') {
        if (!selected) throw new WriteIssue('ambiguous', '请指定清点的维护对象');
        ({ selected: output, unchanged } = register(draft, intent, proof, declaration(draft, selected)));
      } else if (intent.op === 'rule') {
        if (!selected) throw new WriteIssue('ambiguous', '请指定规则控制的对象');
        const use = declaration(draft, select(required(intent.use, '适用场景'), 'object', item));
        ({ selected: output, unchanged = false } = writeRule(draft, intent, proof, declaration(draft, selected), use,
          required(intent.name, '规则名称'), kind(intent.kind), required(intent.scope, '规则适用范围')));
      } else if (intent.op === 'claim' || intent.op === 'field' || intent.op === 'link') {
        if (!selected) throw new WriteIssue('ambiguous', '请指定维护对象');
        const subject = declaration(draft, selected);
        const claim: Claim = { subject, form: intent.op, kind: kind(intent.kind), scope: intent.scope ?? selected.view.scope ?? '材料所述范围',
          text: '', evidence: proof.ids };
        if (intent.op === 'claim') claim.text = required(intent.text, '陈述原话');
        if (intent.op === 'field') {
          const name = required(intent.name, '业务字段');
          const value = required(intent.value, '字段值');
          claim.text = name + ' = ' + value;
          claim.detail = { name, value, unit: intent.unit };
        }
        if (intent.op === 'link') {
          const other = select(required(intent.to, '关系终点'), 'object', item);
          const to = declaration(draft, other);
          const fromType = selected.page?.type ?? (selected.claim?.detail as ObjectDetail).type;
          const toType = other.page?.type ?? (other.claim?.detail as ObjectDetail).type;
          const rel = required(intent.relation, '关系名称');
          if (!relation(rel, objectType(fromType, context.vocabulary)?.value ?? fromType,
            objectType(toType, context.vocabulary)?.value ?? toType, context.vocabulary)) {
            throw new WriteIssue('unsupported', '关系或端点类型未在有效词表登记');
          }
          claim.text = intent.text ?? selected.view.name + ' ' + rel + ' ' + other.view.name;
          claim.detail = { rel, to, scope: intent.premise?.join('；') };
        }
        const prior = [...current(draft.history)?.claims ?? [], ...draft.candidate.claims ?? []].find(row => same(row, claim));
        output = prior ? candidateReferences(draft.history, prior)[0] : add(draft, claim)[0];
        unchanged = Boolean(prior);
      } else if (selected?.page && selected.page.type === 'BusinessRule' && selected.member && intent.op === 'replace') {
        const record = selected.page;
        const clause = selected.member as Clause;
        if (clause.kind === 'requirement' || clause.approval || clause.valid || clause.rev !== undefined || record.approval?.authority) {
          throw new WriteIssue('denied', '获批条款的订正须由原正式决定入口核准');
        }
        const uses = clauseUse(record, clause);
        if (uses.ambiguous || !uses.constrained || !uses.uses.length || !record.controls) {
          throw new WriteIssue('needs_evidence', '前版条款的控制对象和使用场景待核');
        }
        const state = clause.state;
        const event = required(clause.event ?? record.event, '前版动作');
        const stage = clause.stage ?? record.stage;
        if (stage && (!intent.stage || !intent.stageBasis?.length)) {
          throw new WriteIssue('needs_evidence', '订正时请给出当前适用阶段及其原位依据');
        }
        const exit = select(required(intent.exit, '新规则所依的已核出口'), 'exit', item);
        const when = clause.when;
        if (!intent.when && (typeof when === 'string' || when && Object.values(when).some(value =>
          !scalar(value) && !(Array.isArray(value) && value.length && value.every(scalar))))) {
          throw new WriteIssue('unsupported', '前版含复杂条件，请给出可核的明确比较');
        }
        const prior: Selected = { ...selected, branch: { id: clause.label, exit: exit.row!.id, event,
          state, when: when as Branch['when'] ?? {}, premises: clause.premises, depends_on: clause.depends_on,
          order: clause.order, evidence: [], effect: exit.row!.observedEffect ?? outcome(intent.effect) } };
        const changed = writeRule(draft, { ...intent, text: intent.text ?? clause.text }, proof, record.controls,
          uses.uses, record.name, kind(clause.kind), clause.scope, prior, undefined, clause);
        output = changed.selected;
      } else if (selected?.page) {
        const to = intent.to ? declaration(draft, select(intent.to, 'object', item)) : undefined;
        const edit = recordChange(intent, selected, proof, to);
        const prior = selected.member ?? selected.page.name;
        if (edit.collection === 'name' && edit.change?.name === prior) unchanged = true;
        else (draft.candidate.recordEdits ??= []).push(edit);
        after = edit.change?.name ?? edit.change?.text ?? edit.change?.value;
      } else if (selected?.claim) {
        const prior = selected.claim;
        const staged = prior.form === 'object' && draft.candidate.claims?.includes(prior) &&
          !current(draft.history)?.claims?.some(claim => ordinaryKey(claim) === ordinaryKey(prior));
        if (intent.op === 'withdraw') {
          if (prior.form === 'object') throw new WriteIssue('unsupported', '先处理该对象还在使用的声明和关系');
        } else if (intent.op === 'rename' && prior.form === 'object') {
          const detail = prior.detail as ObjectDetail;
          const name = required(intent.name, '新显示名');
          unchanged = name === detail.name;
          if (!unchanged) output = add(draft, { ...prior, text: name, evidence: unique([...prior.evidence, ...proof.ids]),
            detail: { ...detail, name, renamed: true, aliases: unique([...detail.aliases ?? [], detail.name]).filter(alias => alias !== name) } })[0];
        } else if (intent.op === 'replace' && prior.form !== 'object') {
          const detail = prior.detail as Record<string, unknown> | undefined;
          const revised = { ...prior, text: intent.text ?? prior.text, evidence: proof.ids };
          if (prior.form === 'field') {
            revised.detail = { ...detail, value: intent.value ?? detail?.value, unit: intent.unit ?? detail?.unit };
            if (intent.value !== undefined && intent.text === undefined) revised.text = String(detail?.name) + ' = ' + intent.value;
          }
          if (prior.form === 'link') revised.detail = { ...detail,
            to: intent.to ? declaration(draft, select(intent.to, 'object', item)) : detail?.to,
            rel: intent.relation ?? detail?.rel,
          };
          unchanged = same(prior, revised);
          if (!unchanged) output = add(draft, revised)[0];
        } else throw new WriteIssue('unsupported', '请选择适用的订正动作');
        if (!unchanged && staged) draft.candidate.claims!.splice(draft.candidate.claims!.indexOf(prior), 1);
        else if (!unchanged && !draft.candidate.withdraw?.some(row => row.kind === 'claim' && row.id === ordinaryKey(prior))) {
          (draft.candidate.withdraw ??= []).push({ kind: 'claim', id: ordinaryKey(prior),
            reason: intent.op === 'withdraw' ? required(intent.reason, '撤回理由') : '原位订正', evidence: proof.ids });
        }
        if (!unchanged && prior.form !== 'object') {
          const published = sharedMember(draft.history, prior);
          if (published) sharedEdits.push({ intent: intent.id, record: published.page!.id, member: published.member!.id,
            choice: published, operation: intent.op });
        }
      } else if (selected?.branch && selected.rule && (intent.op === 'withdraw' || intent.op === 'replace')) {
        const { branch, rule } = selected;
        if (intent.op === 'replace') {
          const result = writeRule(draft, intent, proof, rule.detail.controls, rule.detail.applies_to, rule.subject, rule.kind, rule.scope, selected);
          output = result.selected;
          unchanged = result.unchanged ?? false;
        }
        if (!unchanged) (draft.candidate.withdraw ??= []).push({ id: branch.id, rule: rule.subject,
          reason: intent.op === 'withdraw' ? required(intent.reason, '撤回理由') : '原位订正', evidence: proof.ids });
      } else if (selected?.row && selected.row.by === 'read' && intent.op === 'withdraw') {
        (draft.candidate.withdraw ??= []).push({ id: selected.row.id, reason: required(intent.reason, '撤回理由'), evidence: proof.ids });
      } else {
        throw new WriteIssue('unsupported', '请指定当前可编辑的实际业务位置');
      }
      if (output) explicit.set(intent.id, output);
      items.push({ id: intent.id, group: id, item, status: unchanged ? 'unchanged' : 'preview', ref: output?.view.ref ??
        (editOps.has(intent.op) ? selected?.view.ref : undefined),
        basis: proof.ids, evidence: proof.ids, before, after: after ?? output?.view.name, reason });
    } catch (error) {
      if (!(error instanceof WriteIssue)) throw error;
      const reviewed = intent.op === 'inventory' && error.status === 'needs_evidence' && checked?.refs.length ? checked : undefined;
      const message = reviewed ? error.message + ' 已核对片段 ' + reviewed.refs.map(ref =>
        ref.source + '/' + ref.path + (ref.lines ? ':' + ref.lines : '')).join('、') + '。' : error.message;
      items.push({ ...failed(id, intent, error.status, message), item, before,
        ...(reviewed ? { basis: reviewed.ids, evidence: reviewed.ids } : {}),
        choices: (error as WriteIssue & { choices?: WriteItem['choices'] }).choices });
    }
  }

  const group: WriteGroup = { id, items, submissions: [], guards: [...dependencies.values()].map(steps.guard), gaps };
  if (observeEdit) return { group, after: histories };
  function rollback(reason: string) {
    group.items = group.items.map(result => result.status === 'preview' ?
      { ...result, status: 'blocked', reason, ref: undefined } : result);
    group.submissions = [];
    return { group, after: histories };
  }
  if (items.some(item => item.status !== 'preview' && item.status !== 'unchanged')) return rollback('同组需一起核实并保存');
  for (const edit of sharedEdits) {
    if ([...drafts.values()].some(draft => draft.candidate.recordEdits?.some(change =>
      change.record === edit.record && change.member === edit.member && edit.operation === 'withdraw'))) continue;
    const failure = items.findIndex(item => item.id === edit.intent);
    items[failure] = { ...items[failure]!, status: 'needs_evidence', ref: undefined, choices: [edit.choice.view],
      reason: '这条内容也在当前 K 中。请订正所指的正式旧条，并在同组撤回重复的工作区旧项' };
  }
  if (items.some(item => item.status === 'needs_evidence')) return rollback('请核对编辑对当前正式记录的影响');

  const pending = new Map<string, History>();
  try {
    if (promotions.size) reconcilePromotions();
    for (const [item, draft] of drafts) {
      if (!linkedDrafts.has(item) && !items.some(result => result.item === item && result.status === 'preview')) continue;
      const raw = JSON.stringify(draft.candidate);
      const dependencies = [...draft.deps.values()];
      const proposal = validate(draft.history, raw, undefined, { baseline, dependencies });
      group.submissions.push({ item, raw, proposal, dependencies });
      pending.set(item, { ...draft.history, submissions: [...draft.history.submissions, {
        raw, revision: proposal.revision + 1, dependencies,
      }] });
    }
    if (!pending.size) return { group, after: histories };
    const after = histories.map(history => pending.get(history.task.item) ?? history);
    if (promotions.size) {
      const candidates = after.flatMap(history => current(history)?.claims ?? []);
      const remaining = new Set(candidates.filter(claim => claim.form === 'object' &&
        !(claim.detail as ObjectDetail).identity).map(claim => claim.subject));
      if ([...promotions.keys()].some(id => remaining.has(id))) {
        throw new WriteIssue('needs_evidence', '仍有工作项持有未登记的对象声明，请核对补锚范围后重试');
      }
      for (const claim of candidates) {
        if (claim.form !== 'link' && claim.form !== 'rule') continue;
        const endpoints = objectEndpoints(claim);
        const promoted = endpoints.find(id => promotions.has(id));
        const missing = endpoints.filter(id => remaining.has(id));
        if (promoted && missing.length) {
          const choices = available.filter(entry => entry.claim?.form === 'object' && missing.includes(entry.claim.subject));
          throw Object.assign(new WriteIssue('needs_evidence', '同一关系或规则还有局部对象，请在同组根据其原文依据补锚'),
            { intent: promotions.get(promoted)?.intent, choices: choices.map(entry => entry.view) });
        }
      }
    }
    const before = currentChanges();
    const changes = mergeCurrent(after, baseline, context.vocabulary);
    const conflict = changes.conflicts.find(row => !before.conflicts.some(old => same(row, old)));
    if (conflict) throw new WriteIssue('contradiction', '合并后的同一业务位置有不同含义，请核对原值和作用范围');
    const newBlocks = changes.blocked?.filter(row => !before.blocked?.some(old => same(old, row))) ?? [];
    const fieldWithdrawal = [...drafts.values()].flatMap(draft => draft.candidate.recordEdits ?? []).find(edit =>
      edit.collection === 'fields' && !edit.change && edit.member !== undefined &&
      changes.pending.includes(fieldWithdrawalPending(edit.record, edit.member)) && newBlocks.some(row =>
        row.record === edit.record && row.member === edit.member && row.reason === 'pending'));
    if (fieldWithdrawal) {
      const target = available.find(entry => entry.page?.id === fieldWithdrawal.record && entry.member?.id === fieldWithdrawal.member);
      throw Object.assign(new WriteIssue('needs_evidence', '此字段仍有已登记依赖，请先在同组核对并处理引用，再撤回字段。'),
        { intent: target && group.items.find(result => result.ref === target.view.ref)?.id });
    }
    if (newBlocks.some(row => row.reason === 'pending')) throw new WriteIssue('needs_evidence', '编辑影响的业务位置或依赖尚未核实');
    for (const history of pending.values()) {
      const report = review([history], [], false, baseline, steps.advance(history));
      const known = new Set(drafts.get(history.task.item)?.candidate.claims?.flatMap(claim =>
        claim.form === 'rule' ? (claim as Rule).detail.branches.map(branch => branch.id) : []) ?? []);
      const mismatch = report.checks.exits.too_coarse.find(row => known.has(row.branch) && row.state === 'contradiction');
      if (mismatch) throw Object.assign(new WriteIssue('contradiction', mismatch.why),
        { intent: drafts.get(history.task.item)?.written.get(mismatch.branch) });
      for (const unresolved of report.checks.exits.too_coarse) if (known.has(unresolved.branch)) {
        gaps.push(unresolved.branch + '：' + unresolved.why);
      }
      for (const hole of report.checks.grid.holes) {
        gaps.push(hole.event + '，' + Object.entries(hole.when).map(([name, value]) => name + ' = ' + conditionText(value)).join('，') + ' 尚无规则');
      }
      for (const exit of report.checks.exits.missing) gaps.push('出口 ' + exit + ' 尚无规则');
      for (const limit of report.checks.grid.limits) gaps.push(limit.event + '：' + limit.why);
    }
    group.gaps = unique(gaps);
    return { group, after };
  } catch (error) {
    if (!(error instanceof WriteIssue) && !(error instanceof Problem)) throw error;
    const target = 'intent' in error ? group.items.findIndex(row => row.id === error.intent) :
      group.items.findLastIndex(row => row.status === 'preview');
    if (target >= 0) group.items[target] = { ...group.items[target]!,
      status: error instanceof WriteIssue ? error.status : 'needs_evidence', reason: error.message, ref: undefined,
      choices: 'choices' in error ? error.choices as WriteItem['choices'] : undefined };
    return rollback('本组的完整受影响候选未通过核对');
  }
}

export function compileWrite(context: AuthoringContext, input: WriteRequest, steps = historySteps()): WriteGroup[] {
  const request = normalizeWriteRequest(input);
  const groups = Map.groupBy(request.intents, intent => intent.group ?? intent.id);
  if (request.at !== context.revision) return [...groups].map(([id, intents]) => ({ id, guards: [], submissions: [], gaps: [],
    items: intents.map(intent => failed(id, intent, 'stale_input', '编写前版已变化，请回读当前修订和业务指向')),
  }));
  const edits = request.intents.filter(intent => editOps.has(intent.op) && intent.op !== 'challenge' && intent.target);
  const available = edits.length > 1 ? selections(context) : [];
  const edited = Map.groupBy(edits.filter(intent => !intent.target!.startsWith('@')), intent => {
    const target = intent.target!;
    if (!available.length) return target;
    try {
      return selectReference(context, available, target, undefined, intent.item ?? context.item).selected.view.ref;
    } catch (error) {
      if (!(error instanceof WriteIssue)) throw error;
      return target;
    }
  });
  const frozen = request.intents.some(intent => intent.op === 'select') ? draftOptions(context) : new Map();
  const editGroups = Map.groupBy(edits, intent => intent.group ?? intent.id);
  if (editGroups.size > 1) for (const [id, members] of editGroups) {
    if (!members.some(intent => intent.target!.startsWith('@'))) continue;
    // Resolve group-local outputs with the same compiler before applying any group's edits.
    compileGroup(context, [...context.histories], id, groups.get(id)!, new Set(), frozen, steps, (intent, selected) => {
      if (!intent.target?.startsWith('@')) return;
      const key = selected.view.ref;
      const matches = edited.get(key) ?? [];
      matches.push(intent);
      edited.set(key, matches);
    });
  }
  const contested = new Set([...edited.values()].filter(rows => rows.length > 1).flatMap(rows => rows.map(row => row.id)));
  let histories = [...context.histories];
  const lastWriter = new Map<string, string>();
  const results: WriteGroup[] = [];
  for (const [id, intents] of groups) {
    const { group, after } = compileGroup(context, histories, id, intents, contested, frozen, steps);
    group.requires = unique(group.guards.flatMap(step => lastWriter.get(step.item) ?? []));
    for (const submission of group.submissions) lastWriter.set(submission.item, id);
    histories = after;
    results.push(group);
  }
  return results;
}
