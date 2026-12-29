import { randomUUID } from 'node:crypto';
import { canonical, digest, Problem } from '../shared/values.mjs';
import { assemble as assemblePage } from '../access/fragments.mjs';
import type { Manifest, Page, Piece, Platform } from '../ports/legacy-reading.mjs';
import type { ReadbackRequest, SearchReadback } from '../ports/publication.mjs';
import { checkDomain, verifiedProjection } from './projection-readback.mjs';
import { allowedObjects, blocked, canonicalScope, index, contents, inFlight, NeedsPublicationContext, plan, projection, signature, superseded } from './plan.mjs';
import type { Candidate, ChangeRequest, Content, Delivery, FormalPublicationSource, FormalReader, Group, LedgerSelection,
  Observation, Plan, Publication, PublicationSelection, Receipt, Request, State, Target } from './contracts.mjs';

type Item = Candidate['groups'][number];
const activeOnly = { manifests: 'active', candidates: 'none' } as const;
const constraintsOnly = { manifests: 'none', candidates: 'none' } as const;
const oneCandidate = (id: string, manifests: LedgerSelection['manifests'] = 'active'): LedgerSelection =>
  ({ manifests, candidates: { id } });

export function key(target: Target) {
  return canonical([target.id, target.audience]);
}

function locate(port: Publication, alias: string) {
  const target = port.target(alias);
  if (!target?.id || !target.audience || !['copy', 'replace'].includes(target.mode)) {
    throw new Problem('out_of_scope', '当前组合未授权目标或受众');
  }
  if (target.coverageGaps && (!target.prepareReadback || !target.readback?.projection)) {
    throw new Problem('unavailable', '来源覆盖发布缺少实际投影核对入口');
  }
  return target;
}

function requireAuthority(target: Target, action: Request['action'], fields: Partial<Request> = {}) {
  if (!target.authorize({ ...fields, action, target: target.id, audience: target.audience })) {
    throw new Problem('out_of_scope', '发布操作未获授权');
  }
}

function checkRevision(source: FormalPublicationSource, revision: string, tip = source.commit) {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(revision) ||
      !source.hasAncestor(revision, tip)) {
    throw new Problem('stale_input', '修订不在已登记正式引用中');
  }
}

function current(state: State, id: string) {
  const candidate = state.candidates.find(row => row.id === id);
  if (!candidate) throw new Problem('invalid_arguments', '候选清单不存在');
  return candidate;
}

function paused(state: State, candidate: Candidate, item: Item) {
  if (item.promoted) return false;
  return candidate.plan.rollback ? state.rollback !== candidate.plan.revision : state.rollback !== undefined;
}

function validPages(view: Manifest, target: Target, state: State) {
  const pages = contents(view);
  const permitted = allowedObjects(target);
  const allowed = pages.filter(page => page.commitment === target.readback?.commitment &&
    page.includes.every(id => !state.withdrawn.includes(id) &&
    !blocked(state, view.snapshot, id)) &&
    (!permitted || permitted.includes(page.object) && page.includes.every(id => permitted.includes(id.split('/')[0]!))));
  const groups = new Set(pages.filter(row => !allowed.includes(row)).map(row => row.group));
  return allowed.filter(row => !groups.has(row.group));
}

function merge(base: Manifest | undefined, group: Group) {
  return [...contents(base).filter(page => !group.objects.includes(page.object)), ...group.pages];
}

function readBack(target: Target, manifest: Manifest, page: Page) {
  try {
    const actual = target.fetch(page, manifest);
    if (actual === 'denied') return 'denied';
    const checked = assemblePage(page, actual);
    return checked.mismatch ? 'mismatch' : checked.missing?.length ? 'missing' : 'visible';
  } catch {
    return 'unverified';
  }
}

const pageIdentity = (page: Page) => ({ object: page.object, revision: page.version, digest: page.digest, parts: page.count });
const exactCoverage = ['body', 'clauses', 'evidence', 'forward', 'reverse', 'directory'];

function confirms(input: ReadbackRequest, receipt: SearchReadback | 'denied' | undefined): receipt is SearchReadback {
  if (!receipt || receipt === 'denied') return false;
  const order = (rows: ReadbackRequest['members']) => [...rows].sort((a,b) => a.object.localeCompare(b.object));
  return !!receipt.proof && receipt.target === input.target && receipt.audience === input.audience &&
    receipt.candidate === input.candidate && receipt.baseline === input.baseline && receipt.group === input.group &&
    receipt.projectionSnapshot === input.projectionSnapshot &&
    canonical(order(receipt.members)) === canonical(order(input.members)) &&
    canonical([...receipt.removed].sort()) === canonical([...input.removed].sort());
}

function checkChannels(target: Target, query: ReadbackRequest, withdrawn: string[], previousSnapshot = query.baseline,
    receipt?: Observation): Observation {
  const { readback } = target;
  const observation: Observation = { baseline: query.baseline, exact: readback ? 'unverified' : 'legacy',
    search: readback ? 'unverified' : 'not_required' };
  if (!readback) return observation;
  const prior = receipt?.projectionDigest && receipt.projectionSnapshot === query.projectionSnapshot ? receipt : undefined;
  if (prior) {
    observation.projectionSnapshot = prior.projectionSnapshot;
    observation.projectionDigest = prior.projectionDigest;
    observation.projectionView = prior.projectionView;
  }
  try {
    const result = readback.exact(query);
    if (result && result !== 'denied' && confirms(query,result) && exactCoverage.every(item =>
      (result.coverage as string[]).includes(item))) {
      const projection = readback.projection;
      const verified = projection && verifiedProjection(projection, query, { allowed: allowedObjects(target), withdrawn }, previousSnapshot);
      const matchesReceipt = !prior || verified?.digest === prior.projectionDigest;
      if ((!projection || verified) && matchesReceipt && (!readback.domain || checkDomain(readback.domain, query))) {
        observation.exact = 'visible';
        observation.exactProof = result.proof;
        observation.projectionSnapshot = result.projectionSnapshot;
        if (verified) {
          observation.projectionDigest = verified.digest;
          observation.projectionView = verified.view;
        }
      }
    }
  } catch { /* Unavailable exact readback leaves the group unverified. */ }
  try {
    const result = readback.search?.(query);
    if (confirms(query,result)) {
      observation.search = 'visible';
      observation.searchProof = result.proof;
    }
  } catch { /* Search can lag the exact channel. */ }
  return observation;
}

function carriedBlocks(state: State, group: Group, snapshot: string) {
  const previous = state.active;
  const affected = new Set(group.objects);
  const ids = new Set<string>();
  if (previous) for (const page of contents(previous)) if (!affected.has(page.object)) {
    for (const id of page.includes) if (blocked(state,previous.snapshot,id)) ids.add(id);
  }
  return [...ids].map(object => ({ snapshot,object,inherited: true as const }));
}

function readbackWithdrawals(state: State, snapshot: string | undefined, inherited: ReturnType<typeof carriedBlocks> = []) {
  const restricted = (state.blocked ?? []).flatMap(row =>
    typeof row !== 'string' && row.snapshot === snapshot ? [row.object] : []);
  return [...new Set([...state.withdrawn, ...restricted, ...inherited.map(row => row.object)])];
}

function verifyGroup(target: Target, state: State, candidate: Candidate, item: Item, selected?: string, activation?: string,
    readExisting = false) {
  if (paused(state,candidate,item)) return { checked: false, checks: [], reason: '当前回退状态已变化' };
  const objects = item.group.pages.filter(page => !selected || page.object === selected);
  const pagesInView = merge(state.active, item.group);
  const view: Manifest = target.readback
    ? { target: target.id, audience: target.audience, snapshot: candidate.id, pages: pagesInView, paths: [] }
    : index(target.id, target.audience, candidate.id, pagesInView, false).manifest;
  const active = item.promoted && state.active ? validPages(state.active, target, state) : undefined;
  const permitted = allowedObjects(target);
  if (active ? item.group.pages.some(page => !active.some(row => row.object === page.object && row.digest === page.digest)) :
      item.group.pages.some(page => page.includes.some(id => state.withdrawn.includes(id) ||
        permitted && !permitted.includes(id.split('/')[0]!)) ||
        page.coverageVersion !== (target.coverageVersions && Object.hasOwn(target.coverageVersions, page.object)
          ? target.coverageVersions[page.object] : undefined)) ||
      candidate.plan.scope !== canonicalScope(target, state)) {
    return { checked: false, checks: [], reason: '当前查看范围受限' };
  }
  const baseline = state.active?.snapshot ?? null;
  const projectionSnapshot = target.prepareReadback && !selected
    ? item.promoted ?? activation ?? 'candidate-' + digest(canonical([candidate.id,baseline,item.group.id])) : undefined;
  const readbackBaseline = item.promoted ? item.observation?.baseline ?? null : baseline;
  const query = { target: target.id, audience: target.audience, candidate: candidate.id, baseline: readbackBaseline,
    group: item.group.id, revision: candidate.plan.revision, members: objects.map(pageIdentity),
    removed: selected ? [] : item.group.removed, projectionSnapshot };
  const readable = !target.authorizeRead || target.authorizeRead({ action: 'read', target: target.id,
    audience: target.audience, manifest: item.promoted ?? candidate.id, objects: item.group.objects });
  if (superseded(state,candidate,item)) return { checked: false, checks: [], reason: '已有更新意图' };
  const inherited = projectionSnapshot && !item.promoted ? carriedBlocks(state,item.group,projectionSnapshot) : [];
  const withdrawn = readbackWithdrawals(state, projectionSnapshot, inherited);
  if (readable && projectionSnapshot && !item.promoted && !readExisting) {
    try {
      if (!target.readback) throw new Error('Missing exact publication reader');
      const draft = { ...view, snapshot: projectionSnapshot, limited: candidate.plan.limited };
      const pages = validPages(draft,target,{ ...state, blocked: [...state.blocked ?? [],...inherited] });
      const selectedView = { ...draft, pages, limited: draft.limited || pages.length !== view.pages.length };
      const coverageGaps = target.coverageGaps?.({ ...query, view: selectedView });
      if (target.coverageGaps && !Array.isArray(coverageGaps)) throw new Error('Coverage receipt unavailable');
      target.prepareReadback!({ view: selectedView,
        candidate: candidate.id, baseline, group: item.group.id,
        withdrawn, coverageGaps });
      if (coverageGaps?.length) {
        const expected = target.readback.projection?.expected({ target: target.id, audience: target.audience,
          snapshot: projectionSnapshot });
        if (!expected) throw new Error('Missing coverage projection');
        const members = new Set(expected.events.flatMap(event => event.kind === 'member' ? [event.value.member.id] : []));
        const gaps = new Set(expected.events.flatMap(event => event.kind === 'gap' ? [canonical(event)] : []));
        if (coverageGaps.some(gap => members.has(gap.root) && members.has(gap.owner) &&
          !gaps.has(canonical({ kind: 'gap', ...gap })))) throw new Error('Missing coverage gap');
      }
    } catch { return { checked: false, checks: [], reason: '候选精确视图尚未核实' }; }
  }
  const observation = readable ? checkChannels(target, query, withdrawn, readbackBaseline, item.observation) : undefined;
  const checks = objects.map(page => ({ object: page.object,
    status: !readable ? 'denied' : target.readback ? (observation?.exact === 'visible' ? 'visible' : 'unverified')
      : readBack(target, view, page) }));
  if (selected) return { checked: false, checks, reason: '单页核对', observation };
  if (!readable || observation?.exact === 'unverified' || checks.some(row => row.status !== 'visible') ||
      target.readback?.commitment === 'both' && observation?.search !== 'visible') {
    return { checked: false, checks, reason: '实际读回未核实', observation };
  }
  const pages = contents(view);
  const evidence = new Set(pages.flatMap(row => row.refs));
  if (pages.some(page => page.evidence.some(ref => !evidence.has(ref.ref)))) {
    return { checked: false, checks, reason: '依据或展开条款缺失' };
  }
  const signatures = new Map<string, string>();
  for (const page of pages) for (const clause of page.clauses ?? []) {
    if (signatures.has(clause.id) && signatures.get(clause.id) !== clause.digest) {
      return { checked: false, checks, reason: '同一条款在不同页的内容冲突' };
    }
    signatures.set(clause.id, clause.digest);
  }
  return { checked: true, checks, reason: undefined, observation };
}


function delivery(target: Target, proposal: Plan, group: Group, batch: string, pieces: Piece[]): Delivery {
  return { id: batch, plan: proposal.key, target: target.id, audience: target.audience,
    group: group.id, revision: proposal.revision,
    pieces: pieces.filter(piece => group.objects.includes(piece.object)), remove: group.removed };
}

function normalizedReceipt(actual: Receipt | undefined, batch: string): Receipt {
  return actual?.id === batch && ['accepted', 'processing', 'failed', 'unknown'].includes(actual.status)
    ? { id: batch, status: actual.status, ...(typeof actual.proof === 'string' ? { proof: actual.proof } : {}) }
    : { id: batch, status: 'unknown' };
}

function recordReceipt(port: Publication, target: Target, id: string, group: string, receipt: Receipt) {
  port.ledger.update(key(target), state => {
    const recorded = current(state, id).groups.find(row => row.group.id === group)!;
    const earlier = recorded.attempts?.find(row => row.id === receipt.id);
    if (receipt.status === 'unknown' && earlier && earlier.status !== 'unknown') return;
    const observed = { ...receipt, ...(receipt.proof || !earlier?.proof ? {} : { proof: earlier.proof }) };
    if (!recorded.checked && recorded.batch === receipt.id) recorded.status = receipt.status;
    recorded.attempts = [...(recorded.attempts ?? []).filter(row => row.id !== receipt.id), observed];
  }, oneCandidate(id, 'none'));
}

function deliver(port: Publication, target: Target, candidate: Candidate, item: Item, pieces: Piece[]) {
  const latest = port.ledger.read(key(target), oneCandidate(candidate.id, 'none'));
  const live = current(latest, candidate.id);
  const entry = live.groups.find(row => row.group.id === item.group.id);
  if (!entry || entry.batch !== item.batch || entry.promoted && entry.checked ||
      paused(latest, live, entry) || superseded(latest, live, entry)) {
    return { group: item.group.id, status: 'superseded' };
  }
  const payload = delivery(target, candidate.plan, item.group, item.batch, pieces);
  let receipt: Receipt;
  try { receipt = normalizedReceipt(target.send(payload), item.batch); }
  catch { receipt = normalizedReceipt(undefined, item.batch); }
  recordReceipt(port, target, candidate.id, item.group.id, receipt);
  return { group: item.group.id, status: receipt.status, batch: item.batch };
}

export function reconcile(port: Publication, alias: string, id: string, group: string) {
  const target = locate(port, alias);
  const state = port.ledger.read(key(target), oneCandidate(id, 'none'));
  const candidate = current(state,id);
  const item = candidate.groups.find(row => row.group.id === group);
  if (!item || !target.receipt) throw new Problem('unavailable', '没有可回查的投递状态能力');
  requireAuthority(target,'verify',{ manifest: id, revision: candidate.plan.revision, objects: item.group.objects });
  let receipt: Receipt;
  try { receipt = normalizedReceipt(target.receipt(item.batch), item.batch); }
  catch { return { result: 'unverified', batch: item.batch }; }
  if (receipt.status !== 'unknown') recordReceipt(port,target,id,group,receipt);
  return { result: receipt.status, batch: receipt.id };
}

function affectedPages(port: Publication, target: Target, state: State, revision: string, rollback: boolean) {
  if (!port.changes || !state.active || rollback || state.withdrawn.length || Object.keys(state.floor).length) return undefined;
  if (contents(state.active).some(page => page.commitment !== target.readback?.commitment)) return undefined;
  const { snapshot: baseline } = state.active;
  const scope = canonicalScope(target,state);
  const input: ChangeRequest = { target: target.id, audience: target.audience, revision, baseline, scope,
    current: contents(state.active).map(page => ({ object: page.object, revision: page.version, digest: page.digest })),
    inFlight: [...new Set(inFlight(target,state).flatMap(item => item.group.objects))],
  };
  const changes = port.changes(input);
  if (changes?.complete !== true || changes.target !== input.target || changes.audience !== input.audience ||
      changes.revision !== revision || changes.baseline !== baseline || changes.scope !== scope ||
      !Array.isArray(changes.pages) || changes.pages.some(page => typeof page !== 'string' || !page)) return undefined;
  return new Set([...changes.pages, ...input.inFlight]);
}

export function publish(port: Publication, source: FormalPublicationSource, request: PublicationSelection, rollback = false) {
  const target = locate(port, request.target);
  const storage = key(target);
  const selection = { manifests: 'active', candidates: 'pending' } as const;
  const state = port.ledger.read(storage, selection);
  const commit = source.head();
  if (!commit) {
    throw new Problem('stale_input', '无法核实登记的正式引用');
  }
  const revision = request.revision ?? commit;
  checkRevision(source, revision, commit);
  if (!rollback && !request.preview && (state.rollback || revision !== commit)) {
    throw new Problem('stale_input', '正式版本已前进或处于回退状态，请重新预览');
  }
  const calculate = (previous?: FormalReader) => {
    const input = source.at(revision,previous,target.partition);
    const supplied = affectedPages(port,target,state,revision,rollback);
    const existing = new Map(contents(state.active).map(page => [page.object, page.coverageVersion]));
    const versions = new Map(Object.entries(target.coverageVersions ?? {}));
    const updated = [...new Set([...existing.keys(), ...versions.keys()])].filter(id => existing.get(id) !== versions.get(id));
    const expanded = new Set([...supplied ?? [], ...updated]);
    const native = input.affected(target,state,rollback,expanded);
    const affected = native ?? (supplied && expanded);
    const prepared = input.projectionInput(native);
    try {
      return { ...plan(target,revision,prepared.records,state,request.items,rollback,affected,prepared.stamps,
        input.reads,!native), catalog:input.catalog };
    } catch (error) {
      if (!(error instanceof NeedsPublicationContext)) throw error;
      const full = input.projectionInput();
      return { ...plan(target,revision,full.records,state,request.items,rollback,undefined,full.stamps,input.reads),
        catalog:input.catalog };
    }
  };
  const { proposal,pieces,catalog } = port.ledger.formal?.(storage,calculate) ?? calculate();
  const objects = proposal.groups.flatMap(row => row.objects);
  const details = { revision, key: proposal.key, objects };
  if (request.preview) {
    requireAuthority(target, 'preview', details);
    return { result: 'preview', plan: proposal };
  }
  const interested = (id: string) => !request.items.length || request.items.some(value => id === value || id.startsWith(value + '/')) ||
    proposal.groups.some(group => group.pages.some(page => page.includes.includes(id)));
  if (Object.entries(state.floor).some(([id, minimum]) => interested(id) &&
    !source.hasAncestor(minimum, revision))) {
    throw new Problem('stale_input', '请求早于批准的恢复版本');
  }
  requireAuthority(target, rollback ? 'rollback' : 'publish', details);
  const refreshCatalog = !rollback && !!catalog;
  function withoutDelivery(result: { result: string; manifest: string | null; groups?: Item[]; replay?: boolean }) {
    const pause = rollback && state.rollback !== revision;
    if (!pause && !refreshCatalog) return result;
    return port.ledger.update(storage, latest => {
      if (latest.version !== state.version) throw new Problem('stale_input', '已有更新意图，请重新预览');
      if (pause) latest.rollback = revision;
      if (refreshCatalog) latest.formalCatalog = catalog;
      return result;
    }, constraintsOnly);
  }
  const same = state.candidates.find(row => row.plan.key === proposal.key && row.groups.every(item => !superseded(state, row, item)));
  if (same) return withoutDelivery({ result: 'recorded', manifest: same.id, groups: same.groups, replay: true });
  if (!proposal.groups.length) return withoutDelivery({ result: 'unchanged', manifest: state.active?.snapshot ?? null });
  const existing = proposal.groups.map(group => state.candidates.find(candidate =>
    candidate.plan.scope === proposal.scope && candidate.plan.revision === revision && candidate.plan.rollback === rollback &&
    candidate.groups.some(item => !item.promoted && item.group.id === group.id && !superseded(state, candidate, item) &&
      canonical(item.group) === canonical(group))));
  if (existing[0] && existing.every(row => row?.id === existing[0]!.id)) {
    return withoutDelivery({ result: 'recorded', manifest: existing[0].id, groups: existing[0].groups, replay: true });
  }
  const id = randomUUID();
  const candidate = port.ledger.update(storage, latest => {
    if (latest.version !== state.version) throw new Problem('stale_input', '已有更新意图，请重新预览');
    const groups = proposal.groups.map((group, index) => {
      const pending = existing[index]?.groups.find(item => item.group.id === group.id);
      return pending ? { ...pending } : { group, batch: randomUUID(), status: 'unknown' as const };
    });
    const candidate = { id, plan: proposal, groups };
    latest.candidates.push(candidate);
    if (refreshCatalog) latest.formalCatalog = catalog;
    if (rollback) latest.rollback = revision;
    return candidate;
  }, constraintsOnly);
  const sent = candidate.groups.map((item, index) => {
    if (existing[index]) return { group: item.group.id, status: item.status, batch: item.batch };
    requireAuthority(target, rollback ? 'rollback' : 'publish', details);
    return deliver(port, target, candidate, item, pieces);
  });
  return { result: 'recorded', manifest: id, groups: sent };
}

export function retry(port: Publication, source: FormalPublicationSource, alias: string, id: string, group: string) {
  const target = locate(port, alias);
  const storage = key(target);
  const selection = oneCandidate(id);
  const state = port.ledger.read(storage, selection);
  const candidate = current(state, id);
  const item = candidate.groups.find(row => row.group.id === group);
  if (!item || superseded(state, candidate, item)) throw new Problem('stale_input', '该组已被新意图替代');
  requireAuthority(target, 'retry', { manifest: id, revision: candidate.plan.revision, key: candidate.plan.key,
    objects: item.group.objects });
  checkRevision(source, candidate.plan.revision);
  const result = verifyGroup(target, state, candidate, item);
  if (result.checked) return { result: 'visible', group };
  if (!result.observation || result.observation.exact === 'visible' || !target.allowRetry?.(item.batch)) {
    return { result: 'unverified', group };
  }
  if (target.readback) {
    let latest: Receipt;
    try { latest = normalizedReceipt(target.receipt?.(item.batch), item.batch); }
    catch { return { result: 'unverified', group }; }
    if (latest.status !== 'failed') return { result: 'unverified', group };
  } else if (!result.checks.length || result.checks.some(row => ['unverified', 'denied'].includes(row.status))) {
    return { result: 'unverified', group };
  }
  const calculate = (previous?: FormalReader) => {
    const input = source.at(candidate.plan.revision,previous,target.partition).projectionInput();
    return projection(target,candidate.plan.revision,input.records,state,new Set(item.group.objects),input.stamps);
  };
  const projected = port.ledger.formal?.(storage,calculate) ?? calculate();
  if (item.group.pages.some(page => !projected.pages.some(row => row.object === page.object && row.digest === page.digest))) {
    throw new Problem('stale_input', '授权或投影内容已变，请重新预览');
  }
  const next = port.ledger.update(storage, latest => {
    if (latest.version !== state.version) throw new Problem('stale_input', '重试前已有更新意图');
    const entry = current(latest, id).groups.find(row => row.group.id === group)!;
    entry.checked = false;
    entry.observation = undefined;
    entry.status = 'unknown';
    entry.batch = randomUUID();
    return entry;
  }, selection);
  return { result: 'recorded', ...deliver(port, target, candidate, next, projected.pieces) };
}

export function resume(port: Publication, alias: string, revision: string) {
  const target = locate(port, alias);
  requireAuthority(target, 'resume', { revision });
  return port.ledger.update(key(target), state => {
    if (state.rollback !== revision) throw new Problem('stale_input', '回退基线已变化');
    state.rollback = undefined;
    return { result: 'resumed', revision };
  }, constraintsOnly);
}

export function verify(port: Publication, request: PublicationSelection) {
  const target = locate(port, request.target);
  const storage = key(target);
  const selection = request.manifest ? oneCandidate(request.manifest) : { ...activeOnly, activatedReadbacks: !!target.readback?.projection };
  const state = port.ledger.read(storage, selection);
  const selected = request.items[0];
  requireAuthority(target, 'verify', { revision: request.revision, manifest: request.manifest, objects: request.items });
  if (!request.manifest) {
    const view = state.active;
    if (!view) throw new Problem('unavailable', '没有已启用的清单');
    const records = contents(view).filter(page => page.version === request.revision && (!selected || selected === page.object));
    const readable = !target.authorizeRead || target.authorizeRead({
      action: 'read', target: target.id, audience: target.audience, manifest: view.snapshot,
    });
    const visible = readable ? validPages(view, target, state).filter(page => records.includes(page)) : [];
    const groups = Map.groupBy(visible, page => page.group ?? page.object);
    const receipt = state.activatedReadbacks?.find(entry => entry.snapshot === view.snapshot)?.observation ??
      state.candidates.flatMap(candidate => candidate.groups).find(item => item.promoted === view.snapshot)?.observation;
    const legacyView = target.readback ? undefined
      : index(view.target, view.audience, view.snapshot, validPages(view,target,state), !!view.limited).manifest;
    const checks = [...groups].flatMap(([group,pages]) => {
      if (legacyView) return pages.map(page => ({ object: page.object, status: readBack(target, legacyView, page) }));
      const observation = checkChannels(target,{ target: target.id, audience: target.audience,
        candidate: view.snapshot, baseline: view.snapshot, group, revision: request.revision!,
        members: pages.map(pageIdentity), removed: [], projectionSnapshot: target.prepareReadback ? view.snapshot : undefined },
        readbackWithdrawals(state, view.snapshot), receipt?.baseline ?? view.snapshot, receipt);
      const status = observation.exact === 'visible' &&
        (target.readback?.commitment !== 'both' || observation.search === 'visible') ? 'visible' : 'unverified';
      return pages.map(page => ({ object: page.object, status }));
    });
    const complete = checks.length > 0 && checks.length === records.length && checks.every(row => row.status === 'visible');
    return { result: complete ? 'visible' : 'unverified', manifest: view.snapshot, checks,
      complete: complete && !view.limited && !selected && checks.length === contents(view).length };
  }
  const candidate = current(state, request.manifest);
  const groups = candidate.groups.filter(item => !selected || item.group.objects.includes(selected))
    .map(item => ({ group: item.group.id, ...verifyGroup(target, state, candidate, item, selected) }));
  if (!groups.length) throw new Problem('invalid_arguments', '未找到候选项目');
  if (!selected) port.ledger.update(storage, latest => {
    if (latest.version !== state.version) throw new Problem('stale_input', '核验过程中已有更新');
    for (const row of groups) {
      const item = current(latest, candidate.id).groups.find(group => group.group.id === row.group)!;
      item.checked = row.checked;
      item.reason = row.reason;
      if (!item.promoted) {
        const prior = item.observation;
        item.observation = row.observation ?? (prior?.projectionDigest ?
          { ...prior, exact: 'unverified', search: 'unverified' } : undefined);
      }
      if (row.checked) item.status = 'visible';
    }
  }, selection);
  return { result: selected ? 'partial' : groups.every(row => row.checked) ? 'verified' : 'unverified',
    manifest: candidate.id, groups };
}

export function activate(port: Publication, alias: string, id: string, groupId: string) {
  const target = locate(port, alias);
  const storage = key(target);
  const selection = oneCandidate(id);
  const state = port.ledger.read(storage, selection);
  const candidate = current(state, id);
  const item = candidate.groups.find(row => row.group.id === groupId);
  if (!item || !item.checked || item.promoted || superseded(state, candidate, item)) {
    throw new Problem('stale_input', '依赖组未通过核验或意图已变');
  }
  requireAuthority(target, 'activate', { manifest: id, revision: candidate.plan.revision,
    objects: item.group.objects, key: candidate.plan.key });
  let snapshot: string;
  if (target.retainVerifiedCandidate) {
    if (!item.observation?.projectionDigest || item.observation.baseline !== (state.active?.snapshot ?? null) ||
        !verifyGroup(target, state, candidate, item, undefined, undefined, true).checked) {
      throw new Problem('stale_input', '候选投影或已核活动基线已变化');
    }
    // Retry the same formal UUID after a failed readback. Never overwrite it with different contents.
    const hex = digest(canonical(['kb.graph-activation/1', candidate.id, groupId, state.active?.snapshot, candidate.plan.scope]));
    snapshot = hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-8' + hex.slice(13, 16) +
      '-8' + hex.slice(17, 20) + '-' + hex.slice(20, 32);
  } else snapshot = randomUUID();
  const checked = verifyGroup(target,state,candidate,item,undefined,snapshot);
  if (!checked.checked) throw new Problem('stale_input', '实际读回已变化');
  if (target.retainVerifiedCandidate) requireAuthority(target, 'activate', { manifest: id, revision: candidate.plan.revision,
    objects: item.group.objects, key: candidate.plan.key });
  return port.ledger.update(storage, latest => {
    if (latest.version !== state.version) throw new Problem('stale_input', '切换前已有其他变更');
    const pages = merge(latest.active, item.group);
    const previous = latest.active;
    const inherited = carriedBlocks(latest,item.group,snapshot);
    if (inherited.length) (latest.blocked ??= []).push(...inherited);
    const limited = candidate.plan.limited || !!previous?.limited && signature(pages) !== candidate.plan.projection;
    const view: Manifest = { target: target.id, audience: target.audience, snapshot, pages, limited, paths: [] };
    latest.versions.push(view);
    latest.active = view;
    const advancing = current(latest,id).groups.find(row => row.group.id === groupId)!;
    advancing.promoted = snapshot;
    advancing.observation = checked.observation;
    return { result: 'active', snapshot, group: groupId };
  }, selection);
}

export function withdraw(port: Publication, alias: string, objects: string[]) {
  const target = locate(port, alias);
  requireAuthority(target, 'withdraw', { objects });
  return port.ledger.update(key(target), state => {
    state.withdrawn = [...new Set([...state.withdrawn, ...objects])];
    for (const view of state.versions) for (const object of new Set(objects)) {
      if (!blocked(state, view.snapshot, object) && contents(view).some(page => page.includes.includes(object))) {
        (state.blocked ??= []).push({ snapshot: view.snapshot, object });
      }
    }
    return { result: 'restricted', objects };
  }, { manifests: 'all', candidates: 'none' });
}

export function restore(port: Publication, alias: string, revision: string, objects: string[]) {
  const target = locate(port, alias);
  requireAuthority(target, 'restore', { revision, objects });
  return port.ledger.update(key(target), state => {
    if (!objects.length || objects.some(id => !state.withdrawn.includes(id))) {
      throw new Problem('invalid_arguments', '恢复对象未撤回');
    }
    for (const id of objects) state.floor[id] = revision;
    state.withdrawn = state.withdrawn.filter(id => !objects.includes(id));
    return { result: 'pending', objects };
  }, constraintsOnly);
}

export function readingPlatform(port: Publication, alias: string): Platform {
  const target = locate(port, alias);
  const storage = key(target);
  return {
    audience: target.audience,
    manifest(name, snapshot) {
      if (name !== alias) return 'denied';
      const live = port.target(alias);
      if (!live || key(live) !== storage || live.authorizeRead && !live.authorizeRead({
        action: 'read', target: live.id, audience: live.audience, manifest: snapshot ?? undefined,
      })) return 'denied';
      const state = port.ledger.read(storage, { candidates: 'none', manifests: snapshot ? { snapshot } : 'active' });
      const registered = snapshot ? state.versions.find(row => row.snapshot === snapshot) : state.active;
      if (!registered) return snapshot ? 'version_mismatch' : 'unpublished';
      const all = contents(registered);
      let visible = validPages(registered, live, state);
      if (live.mode === 'replace') {
        const check = index(alias, live.audience, registered.snapshot, visible, !!registered.limited).manifest;
        const broken = new Set(visible.filter(page => readBack(live, check, page) !== 'visible').map(page => page.group));
        visible = visible.filter(page => !broken.has(page.group));
      }
      const view = index(alias, target.audience, registered.snapshot, visible, !!registered.limited || visible.length !== all.length).manifest;
      return view;
    },
    search(question, view) {
      const live = port.target(alias);
      return live && key(live) === storage ? live.search(question, view) : 'denied';
    },
    fetch(page, manifest) {
      const live = port.target(alias);
      if (!live || key(live) !== storage) return 'denied';
      if (page.object.startsWith('depends/')) {
        return index(alias, target.audience, manifest.snapshot, contents(manifest), !!manifest.limited).pieces
          .filter(piece => piece.object === page.object);
      }
      if (live.mode === 'replace') {
        const group = contents(manifest).filter(row => row.group === page.group);
        for (const member of group) if (readBack(live, manifest, member) !== 'visible') return [];
      }
      return live.fetch(page, manifest);
    },
  };
}
