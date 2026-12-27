import { object } from '../../knowledge/model/semantics.mjs';
import { exitAlternatives, literalWindows, parsedExits, sourceLines } from '../../knowledge/reconstruction/exploration.mjs';
import type { Scan } from '../../knowledge/reconstruction/inventory.mjs';
import { storedEvidence } from '../../knowledge/reconstruction/merge.mjs';
import type { UseCheckItem, UseCheckOccurrence, UseCheckPosition, UseCheckSourceBatch } from '../../ports/use-check.mjs';
import { canonicalDigest, digest, Problem } from '../../shared/values.mjs';

type FixedPosition = UseCheckPosition & { version: string };

// A handle is selected by the authorized caller. A window may also supply handles for
// new fixed members, without registering them as evidence in the work item.
export type UseCheckSourceReference = { ref: string; position: FixedPosition; bytes?: number };
export type UseCheckSourceRead =
  | { result: 'ok'; position: FixedPosition; content: string }
  | { result: 'denied' | 'stale_input' | 'unavailable' | 'limited' };
export type UseCheckSourceOrigin = {
  source: UseCheckSourceReference;
  evidence: string;
  binding?: Pick<UseCheckOccurrence, 'role' | 'memberRef' | 'point' | 'knownAt' | 'eventAt'>;
};
export type UseCheckSourcesInput = {
  scan?: Pick<Scan, 'inventory' | 'facts'> & { references: readonly UseCheckSourceReference[] };
  lookup?: { literal: string; coverage: 'complete' | 'limited'; members: number; localMatches: number };
  window?: { members: readonly UseCheckSourceReference[]; nextCursor?: string };
  origins?: readonly UseCheckSourceOrigin[];
  budget?: { reads: number; bytes: number };
  read(ref: string, maxBytes: number): UseCheckSourceRead;
};

const maximumReads = 8;
const maximumBytes = 256 * 1024;
const maximumOrigins = 16;
const previewLength = 560;
const singleLine = /^([1-9]\d*)-\1$/;

function fact(fields: Omit<UseCheckItem, 'id' | 'kind' | 'basis'>): UseCheckItem {
  return { id: canonicalDigest(['use-check/source', fields]), kind: 'source', basis: 'source', ...fields };
}

function samePosition(expected: FixedPosition, actual: FixedPosition) {
  return expected.source === actual.source && expected.snapshot === actual.snapshot && expected.path === actual.path &&
    expected.version === actual.version && expected.lines === actual.lines &&
    (!expected.digest || expected.digest === actual.digest);
}

type BudgetedRead = UseCheckSourceRead | { result: 'deferred' };

function readFailure(result: Exclude<UseCheckSourceRead['result'], 'ok'>) {
  const summary = { denied: '当前来源范围无法核对', stale_input: '固定来源或原位版本已变化',
    unavailable: '本次未取得固定原件', limited: '单件超出整批读取预算，可缩小原位' }[result];
  return fact({ observation: 'unobserved', support: 'unknown', summary, refs: [],
    coverage: result === 'denied' ? 'denied' : result === 'stale_input' ? 'wrong_version' : 'limited' });
}

function sizeWithin(value: number | undefined, maximum: number) {
  return value === undefined ? maximum : Math.min(maximum, Math.max(0, Math.floor(value)));
}

function boundedReader(input: UseCheckSourcesInput) {
  let reads = sizeWithin(input.budget?.reads, maximumReads);
  const batchBytes = sizeWithin(input.budget?.bytes, maximumBytes);
  let bytes = batchBytes;
  const saved = new Map<string, UseCheckSourceRead>();
  return (source: UseCheckSourceReference): BudgetedRead => {
    let answer = saved.get(source.ref);
    if (!answer) {
      if (source.bytes !== undefined && batchBytes > 0 && source.bytes > batchBytes) return { result: 'limited' };
      if (!reads || !bytes || source.bytes !== undefined && source.bytes > bytes) return { result: 'deferred' };
      reads--;
      try { answer = input.read(source.ref, bytes); }
      catch (error) {
        if (!(error instanceof Problem)) throw error;
        answer = { result: error.result === 'out_of_scope' ? 'denied' :
          error.result === 'stale_input' ? 'stale_input' : 'unavailable' };
      }
      // A size denial against a partly used byte budget need not recur in a fresh batch.
      if (answer.result === 'limited' && bytes < batchBytes) return { result: 'deferred' };
      if (answer.result === 'ok') {
        const size = Buffer.byteLength(answer.content);
        if (size > bytes) {
          bytes = 0;
          if (size <= batchBytes) return { result: 'deferred' };
          answer = { result: 'limited' };
        } else {
          bytes -= Math.max(size, source.bytes ?? 0);
          if (!answer.position.digest || digest(answer.content) !== answer.position.digest) answer = { result: 'stale_input' };
        }
      }
      saved.set(source.ref, answer);
    }
    return answer.result === 'ok' && !samePosition(source.position, answer.position) ? { result: 'stale_input' } : answer;
  };
}

type Reader = ReturnType<typeof boundedReader>;

function alternatives(scan: UseCheckSourcesInput['scan'], read: Reader): UseCheckItem[] {
  if (!scan) return [];
  const positions = new Map(scan.references.map(reference => [reference.ref, reference]));
  const guards = new Map(scan.facts.filter(row => row.op === 'guard').map(row => [row.id, row]));
  for (const group of exitAlternatives(scan.inventory)) {
    const witnesses = new Map<string, { row: typeof group.alternatives[number]['representative']; source: UseCheckSourceReference }>();
    for (const { representative: row } of group.alternatives) {
      const source = row.evidence.map(ref => positions.get(ref)).find(ref =>
        ref?.position.digest && ref.position.source === row.source && ref.position.path === row.path);
      if (!source) continue;
      const { source: id, path, lines } = source.position;
      witnesses.set(canonicalDigest([id, path, lines]), { row, source });
      if (witnesses.size === 2) break;
    }
    if (witnesses.size !== 2) continue;
    const pair = [...witnesses.values()].map(({ row, source }) => ({ row, source, material: read(source) }));
    const failed = pair.find(({ material }) => material.result !== 'ok' && material.result !== 'deferred')?.material;
    if (failed && failed.result !== 'ok' && failed.result !== 'deferred') return [readFailure(failed.result)];
    if (pair.some(({ material }) => material.result === 'deferred')) return [];
    return pair.flatMap(({ row, source, material }) => {
      if (material.result !== 'ok') return [];
      const parsed = parsedExits([row], guards)[0]!;
      const clip = (value: string) => value.slice(0, previewLength);
      return fact({ observation: 'different', support: 'computed', summary: '静态出口返回相同值，已解析动作或调用原文有差异，实际接通待核。',
        refs: [source.ref], position: material.position, after: { returns: parsed.resolvedReturn?.slice(0, previewLength),
          actions: parsed.operations?.slice(0, 4).map(clip), effects: parsed.effects && {
            writes: parsed.effects.writes.slice(0, 4).map(({ owner, value }) => ({ owner: clip(owner), value: value?.slice(0, previewLength) })),
            sends: parsed.effects.sends.slice(0, 4).map(clip), calls: parsed.effects.calls?.slice(0, 4).map(clip),
            incomplete: parsed.effects.incomplete,
          }, conditions: parsed.conditions?.slice(0, 4).map(({ holds, text }) => ({ holds, text: text?.slice(0, previewLength) })),
          original: material.content.slice(0, previewLength) }, coverage: 'limited' });
    });
  }
  return [];
}

function sample(material: Extract<UseCheckSourceRead, { result: 'ok' }>, lines: string[], literal?: string) {
  const first = Number(material.position.lines?.split('-')[0] ?? 1);
  const hit = literal ? literalWindows(lines, literal, 0, 1, first).hits[0] : undefined;
  if (literal && !hit) return;
  const index = hit ? hit.line - first : lines.findIndex(line => !!line.trim());
  const original = lines[index];
  if (original === undefined) return;
  const line = index + first;
  const position = { ...material.position, lines: `${line}-${line}`, digest: digest(original) };
  return fact({ observation: 'present', support: 'literal', refs: [], position, coverage: 'limited',
    summary: hit ? '同一字面出现在获准固定原件，适用和实际接通待核。' : '从固定来源清单另取的原件，适用范围待核。',
    after: hit ? { literal, column: hit.column, contextLines: hit.text ? hit.lines : position.lines,
      original: hit.text ?? hit.fragment } : { original: original.slice(0, previewLength) } });
}

function windowItems(input: UseCheckSourcesInput, read: Reader) {
  const { window, lookup } = input;
  // A missing count on a compact response is not an observed zero.
  const literal = lookup?.coverage === 'limited' && lookup.members === 0 && lookup.localMatches === 0 &&
    lookup.literal.length > 0 && lookup.literal.length <= 512 && !/[\r\n]/.test(lookup.literal) ? lookup.literal : undefined;
  const members = window?.members.slice(0, literal ? maximumReads : 1) ?? [];
  const items: UseCheckItem[] = [];
  let firstSample: UseCheckItem | undefined;
  let scanned = 0;
  let cursor = window?.nextCursor;
  for (const member of members) {
    const current = read(member);
    if (current.result === 'deferred') {
      cursor = undefined;
      continue;
    }
    if (current.result !== 'ok') {
      items.push(readFailure(current.result));
      if (current.result === 'denied' || current.result === 'stale_input') cursor = undefined;
      continue;
    }
    scanned++;
    const lines = sourceLines(current.content);
    if (!firstSample) firstSample = sample(current, lines);
    if (!literal) continue;
    const matched = sample(current, lines, literal);
    if (matched) items.push(matched);
  }
  if (firstSample) {
    const position = canonicalDigest(firstSample.position);
    if (!items.some(item => canonicalDigest(item.position ?? null) === position)) items.unshift(firstSample);
  }
  if (literal && scanned && !items.some(item => object(item.after) && item.after.literal === literal)) {
    items.push(fact({ observation: 'incomplete', support: 'computed', summary: '本批已读范围未见该字面，其他来源与实际接通仍待核。',
      refs: [], after: { literal, filesRead: scanned }, coverage: 'limited' }));
  }
  return { items, cursor: members.length === window?.members.length ? cursor : undefined };
}

function occurrence(origin: UseCheckSourceOrigin, read: Reader) {
  const { source, evidence, binding } = origin;
  if (!source.position.digest || storedEvidence({ id: source.ref, ...source.position }).id !== evidence) {
    return { item: readFailure('stale_input') };
  }
  const material = read(source);
  if (material.result === 'deferred') return;
  if (material.result !== 'ok') return { item: readFailure(material.result) };
  const { position, content } = material;
  let row: unknown;
  if (singleLine.test(position.lines ?? '') && !/[\r\n]/.test(content)) {
    try {
      row = JSON.parse(content, (_key, value: unknown) => {
        if (typeof value === 'number' && (!Number.isFinite(value) || Number.isInteger(value) && !Number.isSafeInteger(value))) {
          throw new RangeError('原始值超出当前可比较的数值范围');
        }
        return value;
      });
    } catch { /* A verified original may be non-JSON or outside the numeric range. */ }
  }
  if (!object(row)) return { item: fact({ observation: 'incomplete', support: 'literal',
    summary: '已回读固定原件，尚未定位到可独立比较的一行发生记录。', position, refs: [evidence], coverage: 'limited' }) };

  const point = binding?.point;
  const positive = binding?.role === 'positive' && binding.memberRef && point?.use && point.controls && point.event && point.stage;
  const observed: UseCheckOccurrence = {
    ref: evidence, position, actual: row, point, memberRef: binding?.memberRef, knownAt: binding?.knownAt, eventAt: binding?.eventAt,
    role: binding?.role === 'positive' && !positive ? 'unknown' : binding?.role ?? 'unknown',
  };
  return { item: fact({ observation: positive ? 'present' : 'incomplete', support: 'literal',
    summary: positive ? '已回读本用法绑定的单行原始输入。' : '已回读单行原件，正向发生角色或适用性仍需核对。',
    position, refs: [evidence], point, coverage: positive ? undefined : 'limited' }), occurrence: observed };
}

export function observeUseCheckSources(input: UseCheckSourcesInput): UseCheckSourceBatch {
  const next = boundedReader(input);
  let deferred = false;
  const read: Reader = source => {
    const result = next(source);
    deferred ||= result.result === 'deferred';
    return result;
  };
  const { items, cursor } = windowItems(input, read);
  items.push(...alternatives(input.scan, read));
  const occurrences: UseCheckOccurrence[] = [];
  const pendingOrigins: number[] = [];
  for (const [index, origin] of (input.origins ?? []).entries()) {
    const result = index < maximumOrigins ? occurrence(origin, read) : undefined;
    if (!result) {
      pendingOrigins.push(index);
      continue;
    }
    items.push(result.item);
    if (result.occurrence) occurrences.push(result.occurrence);
  }
  if (!items.length && !pendingOrigins.length && !deferred && !cursor) items.push(readFailure('unavailable'));
  return { items: [...new Map(items.map(item => [item.id, item])).values()], occurrences, coverage: 'limited', cursor,
    ...(pendingOrigins.length ? { pendingOrigins } : {}) };
}
