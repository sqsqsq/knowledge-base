import { canonical, Problem } from '../../shared/values.mjs';
import { deliveryFields, deliveryText, type DeliveryEvidence, type DeliveryLink, type DeliveryMember, type DeliveryView } from './delivery-view.mjs';
import { fitsJson, reviewPage, validateReviewOutput, type ReviewOutput } from './review-output.mjs';

export const handoffInputBytes = 512 * 1024;

const section = '/handoff' as const;
const scope = 'visible-clauses-and-fields' as const;

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const address = (value: unknown): value is string => typeof value === 'string' && !!value.trim() && value.length <= 1024;

type HandoffRecord = { key: string; path: string; value?: DeliveryMember; detail?: unknown };
type HandoffPage = { mode: 'page'; section: typeof section; revision: string; records: HandoffRecord[];
  more: boolean; nextCursor?: string; handoffV: 1; space?: string; scope?: typeof scope; coverage?: 'complete' | 'limited';
  /** Relations of the objects on this page. A page without `links` says nothing about them. */
  links?: DeliveryLink[]; linkCoverage?: 'complete' | 'limited' };
export type HandoffInput = HandoffPage | { workspace?: string; task?: string; review: HandoffPage; targetRevision?: string;
  /** The draft that is meant to receive this one. */
  target?: { workspace?: string; task?: string } };

export function handoffPage(identity: { workspace: string; task: string; result: 'ok' }, options: ReviewOutput,
    view: DeliveryView, space: string, links: readonly DeliveryLink[] = []) {
  validateReviewOutput(options);
  const page = reviewPage({ ...identity, handoff: view.members }, { ...options, section }, view.revision);
  const coverage = view.complete && page.review.records.every(row => 'value' in row) ? 'complete' : 'limited';
  const described = new Set(view.members.map(row => row.record));
  const here = new Set(page.review.records.map(row => 'value' in row && object(row.value) ? row.value.record : undefined));
  // An object without a clause of its own stands on no page, so its relations go with the last one.
  const wanted = links.filter(row => here.has(row.from.ref) || !page.review.more && !described.has(row.from.ref));
  let left = handoffInputBytes - 4096 - Buffer.byteLength(JSON.stringify(page));
  let shown = wanted.filter(row => (left -= Buffer.byteLength(JSON.stringify(row)) + 1) >= 0);
  const filled = () => ({ ...page, review: { ...page.review, handoffV: 1, scope, space, coverage, links: shown,
    linkCoverage: view.complete && shown.length === wanted.length ? 'complete' as const : 'limited' as const } });
  // Whoever reads this page back measures it more strictly than by its bytes.
  while (shown.length && !fitsJson(filled(), handoffInputBytes)) shown = shown.slice(0, Math.floor(shown.length * 0.9));
  return filled();
}

function invalidHandoff(): never {
  throw new Problem('invalid_arguments', '须从标准输入提供一页获准的交接评审材料');
}

function isEvidence(row: unknown): row is DeliveryEvidence {
  return object(row) && address(row.ref) && ['path', 'version', 'digest', 'lines'].every(key =>
    row[key] === undefined || address(row[key]));
}

function isMember(row: unknown): row is DeliveryMember {
  return object(row) && address(row.ref) && typeof row.text === 'string' && !!row.text.trim() &&
    ['id', 'record', 'label'].every(key => row[key] === undefined || address(row[key])) &&
    (row.fields === undefined || object(row.fields)) && (row.evidence === undefined ||
      Array.isArray(row.evidence) && row.evidence.every(isEvidence));
}

function isLink(row: unknown): row is DeliveryLink {
  const end = (value: unknown) => object(value) && address(value.ref) && (value.name === undefined || address(value.name));
  return object(row) && address(row.ref) && address(row.rel) && end(row.from) && object(row.from) && address(row.from.name) && end(row.to) &&
    (row.fields === undefined || object(row.fields)) && (row.evidence === undefined || Array.isArray(row.evidence) && row.evidence.every(isEvidence));
}

export function handoffInput(input: unknown) {
  let value = input;
  if (typeof input === 'string') {
    if (Buffer.byteLength(input) > handoffInputBytes) invalidHandoff();
    try { value = JSON.parse(input); } catch { invalidHandoff(); }
  }
  if (!object(value) || !fitsJson(value, handoffInputBytes)) invalidHandoff();
  const page = Object.hasOwn(value, 'review') ? value.review : value;
  const { targetRevision, target } = value;
  const from = page === value ? {} : { workspace: value.workspace, task: value.task };
  if (!object(page) || page.handoffV !== 1 || page.section !== section || page.mode !== 'page' || !address(page.revision) ||
      typeof page.more !== 'boolean' || (page.more ? !address(page.nextCursor) : page.nextCursor !== undefined) ||
      page.space !== undefined && !address(page.space) ||
      targetRevision !== undefined && !address(targetRevision) ||
      [from.workspace, from.task].some(row => row !== undefined && !address(row)) ||
      target !== undefined && (!object(target) || !Object.keys(target).length ||
        Object.entries(target).some(([name, row]) => !['workspace', 'task'].includes(name) || !address(row))) ||
      page.links !== undefined && (!Array.isArray(page.links) || !page.links.every(isLink)) ||
      !Array.isArray(page.records) || page.records.length > 200) invalidHandoff();
  let complete = page.coverage === 'complete' && page.scope === scope && !page.more;
  let whole = true;
  const members: DeliveryMember[] = [];
  const seen = new Set<string>();
  for (const [index, item] of page.records.entries()) {
    if (!object(item) || !address(item.key) || seen.has(item.key)) invalidHandoff();
    seen.add(item.key);
    if (item.key !== String(index)) complete = whole = false;
    if (isMember(item.value)) members.push(item.value);
    else if (item.value === undefined && object(item.detail)) complete = false;
    else invalidHandoff();
  }
  return { revision: page.revision, members, complete, space: page.space as string | undefined, targetRevision,
    from: from as { workspace?: string; task?: string }, target: target as { workspace?: string; task?: string } | undefined,
    links: page.links as DeliveryLink[] | undefined, linksComplete: page.links !== undefined && page.linkCoverage === 'complete' && whole && !page.more, more: page.more, nextCursor: page.nextCursor as string | undefined };
}

function anchor(proof: DeliveryEvidence) {
  return proof.path && proof.version && proof.digest && canonical([proof.path, proof.version]);
}

function overlaps(left: DeliveryEvidence, right: DeliveryEvidence) {
  if (!left.lines || !right.lines || ![left.lines, right.lines].every(lines => /^\d+-\d+$/.test(lines))) return false;
  const [start, end] = left.lines.split('-').map(Number);
  const [otherStart, otherEnd] = right.lines.split('-').map(Number);
  return start! <= otherEnd! && otherStart! <= end!;
}

function evidenceMatches(member: DeliveryMember,
    byAnchor: ReadonlyMap<string, readonly { proof: DeliveryEvidence; member: DeliveryMember }[]>) {
  const matches = new Map<DeliveryMember, { originals: Set<string>; direct: boolean }>();
  for (const proof of member.evidence ?? []) {
    const key = anchor(proof);
    if (!key) continue;
    for (const row of byAnchor.get(key) ?? []) {
      const equalDigest = proof.digest === row.proof.digest;
      const direct = equalDigest && proof.lines === row.proof.lines;
      const intersecting = direct || overlaps(proof, row.proof);
      if (!equalDigest && !intersecting) continue;
      const match = matches.get(row.member) ?? { originals: new Set<string>(), direct: false };
      // Several references into one fixed original are one match for ordering purposes.
      if (intersecting) match.originals.add(key);
      match.direct ||= direct;
      matches.set(row.member, match);
    }
  }
  return matches;
}

function point(member: DeliveryMember) {
  const { controls, use, event, stage, scope } = member.fields ?? {};
  return controls && use ? canonical([controls, use, event, stage, scope]) : undefined;
}

export function compareHandoff(peer: DeliveryView & { space?: string }, current: DeliveryView, space: string) {
  const byId = new Map(current.members.flatMap(member => member.id ? [[member.id, member] as const] : []));
  const byText = Map.groupBy(current.members, member => deliveryText(member.text));
  const byPoint = Map.groupBy(current.members, point);
  const byAnchor = Map.groupBy(current.members.flatMap(member => (member.evidence ?? []).flatMap(proof => {
    const key = anchor(proof);
    return key ? [{ key, proof, member }] : [];
  })), row => row.key);
  return peer.members.map(member => {
    const exact = member.id && peer.space === space ? byId.get(member.id) : undefined;
    const text = deliveryText(member.text);
    const samePoint = point(member);
    const wording = new Set(byText.get(text));
    const points = new Set(samePoint ? byPoint.get(samePoint) : undefined);
    const evidence = exact ? undefined : evidenceMatches(member, byAnchor);
    const choices = evidence ? [...new Set([...wording, ...points, ...evidence.keys()])].sort((left, right) => {
      const a = evidence.get(left);
      const b = evidence.get(right);
      return Number(points.has(right)) - Number(points.has(left)) || Number(wording.has(right)) - Number(wording.has(left)) ||
        (b?.originals.size ?? 0) - (a?.originals.size ?? 0) || Number(b?.direct ?? false) - Number(a?.direct ?? false);
    }) : [exact!];
    const candidates = choices.slice(0, 4).map(other => ({ ref: other.ref, changed: deliveryFields(member, other),
      textChanged: text !== deliveryText(other.text) }));
    const sameContent = candidates.length === 1 && !candidates[0]!.changed.length && !candidates[0]!.textChanged &&
      (exact || points.has(choices[0]!) && evidence?.has(choices[0]!));
    return { ref: member.ref, state: sameContent ? 'same_content' : exact ? 'different' : choices.length ? 'possible' :
      current.complete ? 'peer_only' : 'scope_limited', candidates, moreCandidates: choices.length > candidates.length || undefined };
  });
}

/** Compares relations by their two ends. Ends with the same name in another space are candidates, not proof of one object. */
export function compareLinks(peer: { links?: readonly DeliveryLink[]; space?: string }, current: readonly DeliveryLink[],
    known: { names: ReadonlySet<string>; complete: boolean }, space: string) {
  if (!peer.links) return;
  const end = (left: DeliveryLink['from' | 'to'], right: DeliveryLink['from' | 'to']) =>
    peer.space === space && left.ref === right.ref || left.name !== undefined && left.name === right.name;
  const records = peer.links.map(link => {
    const ahead = current.filter(row => end(link.from, row.from) && end(link.to, row.to));
    const back = current.filter(row => end(link.from, row.to) && end(link.to, row.from));
    const differing = (row: DeliveryLink) => [...row.rel === link.rel ? [] : ['rel'], ...deliveryFields(asMember(link), asMember(row))];
    const same = ahead.find(row => !differing(row).length);
    const near = same ? [] : [...ahead.map(row => ({ ref: row.ref, rel: row.rel, changed: differing(row) })), ...back.map(row => ({ ref: row.ref, rel: row.rel, changed: ['direction'] }))];
    const absent = [link.from, link.to].flatMap(({ name }) => name !== undefined && !known.names.has(name) ? [name] : []);
    // Only a `uses` relation takes a reader from one end to the conditions of the other.
    const uses = [peer.links!.some(row => row.rel === 'uses' && end(row.from, link.from) && end(row.to, link.to)), ahead.some(row => row.rel === 'uses')];
    const brings = link.to.unavailable || uses[0] === uses[1] ? undefined : uses[0] ? 'peer' as const : 'current' as const;
    return { ref: link.ref, from: link.from.name, rel: link.rel, to: link.to.name ?? link.to.ref,
      state: same ? 'same' as const : link.to.unavailable ? 'scope_limited' as const : near.length ? 'different' as const :
        known.complete ? 'peer_only' as const : 'scope_limited' as const,
      ...(near.length ? { candidates: near.slice(0, 4) } : {}), ...(absent.length ? { absent } : {}), ...(!same && brings ? { brings } : {}) };
  });
  return { same: records.filter(row => row.state === 'same').length, records: records.filter(row => row.state !== 'same') };
}

const asMember = ({ ref, fields }: DeliveryLink): DeliveryMember => ({ ref, text: '', fields });
