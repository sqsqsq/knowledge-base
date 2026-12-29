import { object } from '../../knowledge/model/semantics.mjs';
import { exitAlternatives, literalWindows, parsedExits, sourceLines } from '../../knowledge/reconstruction/exploration.mjs';
import type { Scan } from '../../knowledge/reconstruction/inventory.mjs';
import { storedEvidence } from '../../knowledge/reconstruction/merge.mjs';
import { lineSpan } from '../../knowledge/reconstruction/source-windows.mjs';
import type { UseCheckItem, UseCheckOccurrence, UseCheckPosition, UseCheckSourceBatch, UseCheckSourceProbe,
  UseCheckSourceUse } from '../../ports/use-check.mjs';
import { canonicalDigest, digest, Problem } from '../../shared/values.mjs';
import { exitDependency } from './source-discovery.mjs';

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
  uses?: UseCheckSourceUse[];
  binding?: Pick<UseCheckOccurrence, 'role' | 'memberRef' | 'point' | 'knownAt' | 'eventAt'>;
  feedbackId?: string;
  predecessor?: { id: string; ref: string; version: string; digest: string };
};
export type UseCheckSourcesInput = {
  scan?: Pick<Scan, 'inventory' | 'facts'> & { references: readonly UseCheckSourceReference[] };
  lookup?: { literal: string; coverage: 'complete' | 'limited'; members: number; localMatches: number };
  window?: { members: readonly UseCheckSourceReference[]; nextCursor?: string };
  origins?: readonly UseCheckSourceOrigin[];
  retained?: readonly UseCheckItem[];
  prioritized?: boolean;
  probes?: readonly UseCheckSourceProbe[];
  complement?(candidate: UseCheckSourceProbe, primary: UseCheckItem): boolean;
  discover?(): UseCheckSourceProbe[];
  selectProbe?(read: Reader): { local: UseCheckSourceProbe; expanded?: UseCheckSourceProbe } | { item: UseCheckItem };
  resumeProbe?: string;
  probeSource?(site: UseCheckSourceProbe['probe']['sites'][number]): UseCheckSourceReference | undefined;
  budget?: { reads: number; bytes: number };
  read(ref: string, maxBytes: number): UseCheckSourceRead;
};

const maximumReads = 8;
const maximumBytes = 256 * 1024;
const maximumPositions = 16;
const previewLength = 560;
const singleLine = /^([1-9]\d*)-\1$/;

function fact(fields: Omit<UseCheckItem, 'id' | 'kind' | 'basis'>): UseCheckItem {
  return { id: canonicalDigest(['use-check/source', fields]), kind: 'source', basis: 'source', ...fields };
}

function sameMember(expected: UseCheckPosition, actual: UseCheckPosition) {
  return expected.source === actual.source && expected.snapshot === actual.snapshot && expected.path === actual.path &&
    expected.version === actual.version;
}

function samePosition(expected: FixedPosition, actual: FixedPosition) {
  return sameMember(expected, actual) && expected.lines === actual.lines &&
    (!expected.digest || expected.digest === actual.digest);
}

function coversPosition(original: UseCheckPosition, target: UseCheckPosition) {
  if (!sameMember(original, target)) return false;
  if (!original.lines) return true;
  const available = lineSpan(original.lines);
  const needed = lineSpan(target.lines);
  return !!available && !!needed && available.line <= needed.line && needed.end <= available.end;
}

type BudgetedRead = UseCheckSourceRead | { result: 'deferred' };

function readFailure(result: Exclude<UseCheckSourceRead['result'], 'ok'>, origin?: UseCheckSourceOrigin) {
  const summary = { denied: '当前来源范围无法核对', stale_input: '固定来源或原位版本已变化',
    unavailable: '本次未取得固定原件', limited: '单件超出整批读取预算，可缩小原位' }[result];
  const disclosable = result === 'limited' || result === 'unavailable';
  return fact({ observation: 'unobserved', support: 'unknown', summary,
    refs: origin && disclosable ? [origin.evidence] : [], position: disclosable ? origin?.source.position : undefined,
    coverage: result === 'denied' ? 'denied' : result === 'stale_input' ? 'wrong_version' : 'limited',
    after: disclosable ? originDetails(origin) : undefined });
}

function originDetails(origin?: UseCheckSourceOrigin) {
  if (!origin?.uses?.length && !origin?.feedbackId) return;
  const { uses, binding, feedbackId } = origin;
  return { uses, feedbackId, member: binding?.memberRef, role: binding?.role, knownAt: binding?.knownAt, eventAt: binding?.eventAt };
}

function sizeWithin(value: number | undefined, maximum: number) {
  return value === undefined ? maximum : Math.min(maximum, Math.max(0, Math.floor(value)));
}

function coveredOriginal(saved: Iterable<UseCheckSourceRead>, position: FixedPosition): UseCheckSourceRead | undefined {
  const span = lineSpan(position.lines);
  if (!span) return;
  for (const answer of saved) {
    if (answer.result !== 'ok' || !coversPosition(answer.position, position)) continue;
    const supplied = lineSpan(answer.position.lines);
    const first = supplied?.line ?? 1;
    const lines = supplied ? answer.content.split(/\r?\n/) : sourceLines(answer.content);
    if (span.end - first >= lines.length) continue;
    const content = lines.slice(span.line - first, span.end - first + 1).join('\n');
    return { result: 'ok', content, position: { ...position, digest: digest(content) } };
  }
}

function boundedReader(input: UseCheckSourcesInput) {
  let reads = sizeWithin(input.budget?.reads, maximumReads);
  const batchBytes = sizeWithin(input.budget?.bytes, maximumBytes);
  let bytes = batchBytes;
  const saved = new Map<string, UseCheckSourceRead>();
  function cached(source: UseCheckSourceReference, reuseCovered: boolean) {
    const answer = saved.get(source.ref) ?? (reuseCovered ? coveredOriginal(saved.values(), source.position) : undefined);
    return answer?.result === 'ok' && !samePosition(source.position, answer.position) ? { result: 'stale_input' as const } : answer;
  }
  function read(source: UseCheckSourceReference, reuseCovered = false): BudgetedRead {
    let answer = cached(source, reuseCovered);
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
          if (!answer.position.digest || digest(answer.content) !== answer.position.digest || !samePosition(source.position, answer.position)) {
            answer = { result: 'stale_input' };
          }
        }
      }
      saved.set(source.ref, answer);
    }
    return answer.result === 'ok' && !samePosition(source.position, answer.position) ? { result: 'stale_input' } : answer;
  }
  function fits(sources: readonly UseCheckSourceReference[], reuseCovered = true) {
    let availableReads = reads;
    let availableBytes = bytes;
    const unique = new Map(sources.map(source => [source.ref, source]));
    for (const source of unique.values()) {
      const result = cached(source, reuseCovered);
      if (result) {
        if (result.result !== 'ok') return false;
      } else {
        if (!availableReads || !availableBytes || (source.bytes ?? 0) > availableBytes) return false;
        availableReads--;
        availableBytes -= source.bytes ?? 0;
      }
    }
    return true;
  }
  return { read, fits, missing: (source: UseCheckSourceReference) => !cached(source, true) };
}

type Reader = (source: UseCheckSourceReference) => BudgetedRead;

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
  const { source, evidence, binding, feedbackId } = origin;
  if (origin.predecessor) {
    const old = origin.predecessor;
    const material = read(source);
    if (material.result === 'deferred') return;
    if (material.result === 'denied' || material.result === 'stale_input') return { item: readFailure(material.result) };
    if (material.result !== 'ok') return { item: fact({ observation: 'incomplete', support: 'unknown', coverage: 'limited',
      refs: [old.ref], summary: '目前未能按这条旧依据的原位复读。',
      after: { predecessorEvidence: old.id, oldVersion: old.version, versionStatus: 'old_position_unavailable' } }) };
    const sameText = material.position.digest === old.digest;
    const sameVersion = material.position.version === old.version;
    if (sameVersion && !sameText) return { item: readFailure('stale_input') };
    const versionStatus = sameVersion ? 'verified_original' : sameText ? 'changed_same_fragment' : 'changed_fragment';
    const summary = sameVersion ? '按旧依据的同版原位复读到相同原文。' : sameText ?
      '旧原位当前所在文件或修订已换版，复读到的片段字面相同。上下游与适用范围仍待核。' :
      '旧原位当前所在文件或修订已换版，复读到的片段与旧摘要不一致。行位和实际作用仍待核。';
    return { item: fact({ observation: 'present', support: 'literal', coverage: 'limited', refs: [old.ref],
      position: material.position, summary,
      after: { predecessorEvidence: old.id, oldVersion: old.version, versionStatus, currentVersion: material.position.version,
        original: material.content.slice(0, previewLength).toWellFormed(),
        ...(material.content.length > previewLength ? { clipped: true } : {}) } }) };
  }
  if (!source.position.digest || storedEvidence({ id: source.ref, ...source.position }).id !== evidence) {
    return { item: readFailure('stale_input') };
  }
  const material = read(source);
  if (material.result === 'deferred') return;
  if (material.result !== 'ok') return { item: readFailure(material.result, origin) };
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
    summary: '已回读固定原件，尚未定位到可独立比较的一行发生记录。', position, refs: [evidence], coverage: 'limited',
    after: originDetails(origin) }) };

  const point = binding?.point;
  const positive = binding?.role === 'positive' && binding.memberRef && point?.use && point.controls && point.event && point.stage;
  const observed: UseCheckOccurrence = {
    ref: evidence, position, actual: row, point, memberRef: binding?.memberRef, knownAt: binding?.knownAt, eventAt: binding?.eventAt, feedbackId,
    role: binding?.role === 'positive' && !positive ? 'unknown' : binding?.role ?? 'unknown',
  };
  return { item: fact({ observation: positive ? 'present' : 'incomplete', support: 'literal',
    summary: positive ? '已回读本用法绑定的单行原始输入。' : '已回读单行原件，正向发生角色或适用性仍需核对。',
    position, refs: [evidence], point, coverage: positive ? undefined : 'limited', after: originDetails(origin) }), occurrence: observed };
}

function readProbe(entry: UseCheckSourceProbe, resolve: NonNullable<UseCheckSourcesInput['probeSource']>, read: Reader,
    fresh: boolean) {
  const { probe, id } = entry;
  const sites: UseCheckSourceProbe['probe']['sites'] = [];
  const excerpts: { role: string; original: string }[] = [];
  const limits = [...probe.limitations];
  let oversized = false;
  let clipped = false;
  for (const site of probe.sites) {
    const source = resolve(site);
    if (!source) break;
    const result = read(source);
    if (result.result === 'denied' || result.result === 'stale_input') break;
    if (result.result === 'deferred') {
      if (!fresh) return;
      // If the group cannot fit in a fresh window, an identical retry cannot complete it.
      oversized = true;
      break;
    }
    if (result.result !== 'ok') {
      oversized ||= result.result === 'limited';
      continue;
    }
    const ref = source.position.digest ? source.ref : undefined;
    sites.push({ ...result.position, role: site.role, ref });
    clipped ||= result.content.length > previewLength;
    excerpts.push({ role: site.role, original: result.content.slice(0, previewLength).toWellFormed() });
  }
  const complete = sites.length === probe.sites.length && sites.length > 0;
  if (oversized) limits.push('原位超出单批读取窗口，可按获准范围缩小行段。');
  if (!complete) limits.push('部分对照位置尚未取得可核原件。');
  const summary = complete ? probe.distinction : sites.length ? '取得局部固定原件，其余对照仍待核。' :
    oversized ? '已选原位超出单批读取窗口，可按获准范围缩小行段。' : '本批未取得来源对照。';
  // Material and limits inferred from unread sites are withheld together.
  return { id: complete ? id : canonicalDigest(['use-check:partial-probe', sites.map(({ role: _role, ...site }) => site), oversized]),
    kind: 'source', basis: 'source',
    observation: complete ? 'present' : sites.length ? 'incomplete' : 'unobserved',
    support: complete ? 'computed' : sites.length ? 'literal' : 'unknown', summary,
    refs: sites.flatMap(site => site.ref ?? []), position: sites[0],
    probe: sites.length ? { direction: complete ? probe.direction : undefined,
      reason: complete ? probe.reason : 'partial', distinction: summary,
      sites: complete ? sites : sites.map(site => ({ ...site, role: '原件' })),
      limitations: complete ? [...new Set(limits)] : limits.slice(probe.limitations.length) } : undefined,
    after: excerpts.length ? { excerpts: complete ? excerpts : excerpts.map(excerpt => ({ ...excerpt, role: '原件' })),
      ...clipped ? { clipped: true } : {} } : undefined,
    coverage: 'limited',
  } satisfies UseCheckItem;
}

export function observeUseCheckSources(input: UseCheckSourcesInput): UseCheckSourceBatch & {
  focused?: UseCheckItem; pendingFocus?: string;
} {
  const reader = boundedReader(input);
  let deferred = false;
  let positions = maximumPositions;
  const read = (source: UseCheckSourceReference, reuseCovered = false): BudgetedRead => {
    const result = positions ? reader.read(source, reuseCovered) : { result: 'deferred' as const };
    deferred ||= result.result === 'deferred';
    if (result.result !== 'deferred') positions--;
    return result;
  };
  const before = input.prioritized ? undefined : windowItems(input, read);
  const items = [...before?.items ?? []];
  if (before) items.push(...alternatives(input.scan, read));
  const pendingProbes: UseCheckSourceProbe[] = [];
  const selection = input.selectProbe?.(read);
  const selectedTarget = selection && 'local' in selection ? selection.expanded : undefined;
  const selectedLocal = selection && 'local' in selection ? selection.local.id : undefined;
  const probes = (input.probes ?? []).filter(probe => probe.id !== selectedTarget?.id && probe.id !== selectedLocal);
  const primary = input.prioritized && !selection ? probes[0] : undefined;
  function inspect(probe: UseCheckSourceProbe, fresh: boolean, reuseCovered = false) {
    if (!input.probeSource) return;
    const item = readProbe(probe, input.probeSource, source => read(source, reuseCovered), fresh);
    if (item) items.push(item);
    else pendingProbes.push(probe);
    return item;
  }
  const principal = primary && inspect(primary, true);
  let focused: UseCheckItem | undefined = primary && primary.id === input.resumeProbe ? principal : undefined;
  if (selection) {
    if ('item' in selection) {
      items.push(selection.item);
      focused = selection.item;
    } else {
      const expanded = selectedTarget && inspect(selectedTarget, false, true);
      focused = expanded?.observation === 'present' ? expanded : inspect(selection.local, true, true);
      if (focused && focused !== expanded) {
        const result = pendingProbes.some(row => row.id === selectedTarget?.id) ?
          '本批尚未取齐后续材料，可继续本次复核。' : selectedTarget ?
            '本次未能核实新增材料。' : '本次未新增相关原文。';
        focused.summary = `${selection.local.probe.distinction} ${result}`;
      }
    }
  }
  const occurrences: UseCheckOccurrence[] = [];
  const pendingOrigins: number[] = [];
  const origins = input.origins ?? [];
  function checkOrigin(index: number) {
    const result = occurrence(origins[index]!, read);
    if (!result) {
      pendingOrigins.push(index);
      return;
    }
    items.push(result.item);
    if (result.occurrence) occurrences.push(result.occurrence);
  }
  const rest = probes.slice(primary ? 1 : 0);
  const complements = principal?.observation === 'present' && (principal.probe?.sites.length ?? 0) > 1 && input.complement ?
    rest.filter(probe => probe.probe.direction && probe.probe.direction !== principal.probe?.direction && input.complement!(probe, principal)) : [];
  const checked = new Set<number>();
  let promoted: UseCheckSourceProbe | undefined;
  const resolve = input.probeSource;
  const choices = resolve ? complements.flatMap(probe => {
    const sites = probe.probe.sites;
    const sources = sites.flatMap(site => resolve(site) ?? []);
    return sites.length > 1 && sites.length === sources.length ? [{ probe, sources }] : [];
  }) : [];
  const fitsChoice = (sources: readonly UseCheckSourceReference[]) => sources.length <= positions && reader.fits(sources);
  if (choices.length) {
    function promoteAvailable() {
      promoted = choices.find(({ sources }) => fitsChoice(sources))?.probe;
      if (promoted) inspect(promoted, false, true);
    }
    // Keep occurrence receipts and make progress on both the reader's references and ordinary originals.
    for (const [index, origin] of origins.entries()) if (origin.feedbackId || origin.binding) checked.add(index);
    const readerRefs = [...origins.keys()].filter(index => !checked.has(index) && origins[index]!.uses?.length);
    const naturalRefs = readerRefs.filter(index => origins[index]!.uses!.some(use => use.route === 'natural'));
    const preferredRefs = naturalRefs.length ? naturalRefs : readerRefs;
    const helpsComplement = (index: number) => choices.some(({ sources }) => sources.some(source =>
      coversPosition(origins[index]!.source.position, source.position)));
    const readback = preferredRefs.find(helpsComplement) ?? preferredRefs[0];
    if (readback !== undefined) checked.add(readback);
    const ordinaryRefs = [...origins.keys()].filter(index => !checked.has(index) && !origins[index]!.uses?.length);
    const ordinary = ordinaryRefs.find(helpsComplement) ?? ordinaryRefs[0];
    if (ordinary !== undefined) checked.add(ordinary);
    for (const index of checked) checkOrigin(index);
    if (!pendingOrigins.length) {
      promoteAvailable();
      // Another selected original can cover several outstanding sites with one read.
      for (const [index, origin] of origins.entries()) {
        if (promoted || !positions) break;
        if (checked.has(index) || !choices.some(({ sources }) => sources.some(source =>
          coversPosition(origin.source.position, source.position) && reader.missing(source))) ||
          !reader.fits([origin.source], false)) continue;
        checked.add(index);
        checkOrigin(index);
        promoteAvailable();
      }
    }
  }
  for (const index of origins.keys()) if (!checked.has(index)) checkOrigin(index);
  for (const probe of rest) if (probe !== promoted) {
    const choice = choices.find(row => row.probe === probe);
    inspect(probe, false, probe.probe.reason === exitDependency || !!choice && fitsChoice(choice.sources));
  }
  for (const probe of input.discover?.() ?? []) inspect(probe, false);
  const after = before ?? windowItems(input, read);
  if (!before) items.push(...after.items);
  const { cursor } = after;
  const found = new Map(items.map(item => [item.id, item]));
  for (const item of input.retained ?? []) if (!found.has(item.id)) found.set(item.id, item);
  const result = [...found.values()];
  if (!result.length && !pendingOrigins.length && !deferred && !cursor) result.push(readFailure('unavailable'));
  const selectedId = selectedTarget?.id ?? input.resumeProbe;
  return { items: result, occurrences, coverage: 'limited' as const, cursor,
    ...(focused ? { focused, pendingFocus: pendingProbes.some(probe => probe.id === selectedId) ? selectedId : undefined } : {}),
    ...(pendingOrigins.length ? { pendingOrigins: pendingOrigins.sort((a, b) => a - b) } : {}),
    ...(pendingProbes.length ? { pendingProbes } : {}) };
}
