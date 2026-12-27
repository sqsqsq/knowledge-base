import { canonical, digest } from '../../shared/values.mjs';
import { relativePath } from '../../ports/source.mjs';
import type { Input, Ports } from '../../ports/workspace.mjs';
import { evidence } from './evidence.mjs';
import type { EvidenceLocation, Span } from './model.mjs';

type Address = { source: string; path: string; snapshot: string };
export type Position = Address & Span;
export type RawText = Address & { version: string; text: string; lines?: string };
type Scalar = string | number | boolean | null;
export type LocalFact =
  | { kind: 'symbol'; role: 'class' | 'method' | 'annotation'; name: string }
  | { kind: 'registration'; role: 'declare' | 'lookup' | 'configure'; key: Scalar[]; target?: string }
  | { kind: 'field'; from: string; to: string; mode: 'copy' | 'transform' | 'default' | 'unreached' | 'unknown';
      expression?: string; value?: Scalar }
  | { kind: 'message'; direction: 'send' | 'receive' | 'handle' | 'reply'; name: string;
      version?: string; correlation?: string[]; replyWhen?: string }
  | { kind: 'use'; target: string; result?: string }
  | { kind: 'effect'; action: 'read' | 'write' | 'return' | 'raise'; target: string; value?: Scalar };
export type LocalObservationInput = {
  at: Position;
  fact: LocalFact;
  premises?: string[];
  limits?: string[];
  material?: 'production' | 'test' | 'log' | 'comment' | 'generated';
  basis?: { role: string; at: Position }[];
};
export type LocalObservationBatch = { observationV: 1; observations: LocalObservationInput[]; limits?: string[] };
export type LocalOrigin = { by: 'managed' | 'read'; method: string; processing: string };
type Located = { at: Position; evidence: string };
export type LocalObservation = Omit<LocalObservationInput, 'basis'> & LocalOrigin & {
  id: string;
  site: string;
  evidence: string[];
  basis: ({ role: string } & Located)[];
};
export type LocalObservations = { observations: LocalObservation[]; locations: EvidenceLocation[]; limits: string[] };

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const texts = (value: unknown): value is string[] => Array.isArray(value) && value.every(text);
const oneOf = (value: unknown, choices: string[]) => typeof value === 'string' && choices.includes(value);
const only = (value: Record<string, unknown>, fields: string[]) => Object.keys(value).every(key => fields.includes(key));
const optionalText = (value: unknown) => value === undefined || text(value);
const optionalTexts = (value: unknown) => value === undefined || texts(value);
const scalar = (value: unknown) => value === null || typeof value === 'string' ||
  typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value);
const optionalScalar = (value: unknown) => value === undefined || scalar(value);

function localFact(value: unknown): value is LocalFact {
  if (!object(value)) return false;
  switch (value.kind) {
    case 'symbol':
      return only(value, ['kind', 'role', 'name']) && oneOf(value.role, ['class', 'method', 'annotation']) && text(value.name);
    case 'registration':
      return only(value, ['kind', 'role', 'key', 'target']) && oneOf(value.role, ['declare', 'lookup', 'configure']) &&
        Array.isArray(value.key) && value.key.length > 0 && value.key.every(scalar) && optionalText(value.target);
    case 'field':
      return only(value, ['kind', 'from', 'to', 'mode', 'expression', 'value']) && text(value.from) && text(value.to) &&
        oneOf(value.mode, ['copy', 'transform', 'default', 'unreached', 'unknown']) && optionalText(value.expression) &&
        optionalScalar(value.value) && (!oneOf(value.mode, ['transform', 'default']) ||
          value.expression !== undefined || value.value !== undefined);
    case 'message':
      return only(value, ['kind', 'direction', 'name', 'version', 'correlation', 'replyWhen']) && text(value.name) &&
        oneOf(value.direction, ['send', 'receive', 'handle', 'reply']) && optionalText(value.version) &&
        optionalTexts(value.correlation) && optionalText(value.replyWhen);
    case 'use':
      return only(value, ['kind', 'target', 'result']) && text(value.target) && optionalText(value.result);
    case 'effect':
      return only(value, ['kind', 'action', 'target', 'value']) && oneOf(value.action, ['read', 'write', 'return', 'raise']) &&
        text(value.target) && optionalScalar(value.value);
    default:
      return false;
  }
}

function position(value: unknown): value is Position {
  if (!object(value) || !only(value, ['source', 'path', 'snapshot', 'line', 'end', 'column']) ||
      !text(value.source) || !text(value.path) || !text(value.snapshot)) return false;
  const { path, line, end, column } = value;
  const positive = (part: unknown): part is number => typeof part === 'number' && Number.isSafeInteger(part) && part > 0;
  try {
    return relativePath(path) === path && positive(line) && positive(end) && positive(column) && end >= line;
  } catch {
    return false;
  }
}

const memberKey = ({ source, path, snapshot }: Address) => canonical([source, path, snapshot]);
const byId = <T extends { id: string }>(values: Iterable<T>) =>
  [...values].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function localPositions(batch: unknown): Position[] {
  if (!object(batch) || batch.observationV !== 1 || !Array.isArray(batch.observations)) return [];
  return batch.observations.flatMap(entry => {
    if (!object(entry)) return [];
    const supporting = Array.isArray(entry.basis) ? entry.basis.filter(object).map(row => row.at) : [];
    return [entry.at, ...supporting].filter(position);
  });
}

// The host supplies only text already read under the current task, pin and authorization.
// Neither the callback nor a submission can request a file read through this boundary.
export function verifyLocalObservations(task: string, origin: LocalOrigin, raw: unknown,
    provided: RawText[]): LocalObservations {
  const accepted = new Map<string, LocalObservation>();
  const locations = new Map<string, EvidenceLocation>();
  const limits = new Set<string>();
  if (!object(raw) || raw.observationV !== 1 || !Array.isArray(raw.observations) || !optionalTexts(raw.limits)) {
    return { observations: [], locations: [], limits: ['局部观察版本或批次格式不支持'] };
  }
  for (const reason of raw.limits ?? []) limits.add(reason);
  const textsByMember = new Map<string, { first: number; lines: string[]; version: string }[]>();
  for (const document of provided) {
    if (!document.version) continue;
    const lines = document.text.split(/\r?\n/);
    const bounds = document.lines && /^([1-9]\d*)-([1-9]\d*)$/.exec(document.lines);
    if (document.lines && !bounds) continue;
    const first = bounds ? Number(bounds[1]) : 1;
    if (bounds && lines.length !== Number(bounds[2]) - first + 1) continue;
    if (!bounds && lines.at(-1) === '') lines.pop();
    const key = memberKey(document);
    const parts = textsByMember.get(key) ?? [];
    parts.push({ first, lines, version: document.version });
    textsByMember.set(key, parts);
  }
  function locate(at: Position) {
    for (const { first, lines, version } of textsByMember.get(memberKey(at)) ?? []) {
      const start = at.line - first;
      const end = at.end - first;
      if (start < 0 || end >= lines.length || at.column > lines[start]!.length + 1) continue;
      return evidence(task, at.source, at.path, at.line + '-' + at.end, version, lines.slice(start, end + 1).join('\n'));
    }
  }
  for (const entry of raw.observations) {
    if (!object(entry) || !localFact(entry.fact) || !position(entry.at) ||
        !optionalTexts(entry.premises) || !optionalTexts(entry.limits) ||
        entry.material !== undefined && !oneOf(entry.material, ['production', 'test', 'log', 'comment', 'generated']) ||
        entry.basis !== undefined && (!Array.isArray(entry.basis) ||
          entry.basis.some(part => !object(part) || !text(part.role) || !position(part.at)))) {
      limits.add('局部观察类型或字段不支持，需另核原文');
      continue;
    }
    const { at, fact, material, premises, limits: unresolved } = entry as LocalObservationInput;
    const occurrence = locate(at);
    const supporting = (entry.basis as LocalObservationInput['basis'] ?? []).map(part =>
      ({ role: part.role, at: part.at, proof: locate(part.at) }));
    if (!occurrence || supporting.some(part => !part.proof)) {
      limits.add('局部观察位置未在同版获准原文中证实');
      continue;
    }
    const refs = [occurrence, ...supporting.map(part => part.proof!)];
    for (const ref of refs) locations.set(ref.id, ref);
    const basis = supporting.map(({ role, at, proof }) => ({ role, at, evidence: proof!.id }));
    const site = digest(canonical([at.source, at.path, at.line, at.column, fact.kind]));
    const value = { ...origin, at, fact, material, premises, limits: unresolved, basis,
      evidence: [...new Set(refs.map(ref => ref.id))] };
    const id = digest(canonical([site, value]));
    accepted.set(id, { id, site, ...structuredClone(value) });
  }
  return { observations: byId(accepted.values()), locations: byId(locations.values()), limits: [...limits].sort() };
}

export function installedObservations(task: string, input: Input, version: string,
    port: Ports['localObservations']): LocalObservations {
  const empty = { observations: [], locations: [], limits: [] };
  if (!port) return empty;
  if (port.observationV !== 1 || !text(port.version) || typeof port.observe !== 'function') {
    return { ...empty, limits: ['未识别安装的局部观察能力版本'] };
  }
  try {
    const raw = port.observe({ ...input });
    if (raw === undefined) return empty;
    return verifyLocalObservations(task, { by: 'managed', method: port.version, processing: input.processing }, raw,
      [{ ...input, version }]);
  } catch {
    return { ...empty, limits: ['安装的局部观察未能取得，可回查原文'] };
  }
}

// Compare like occurrences, ignoring execution identity and source revision. Distinct readings at one
// site and a structured observation present on only one route remain explicit.
export function compareLocalObservations(program: LocalObservation[], reading: LocalObservation[]) {
  const value = (item: LocalObservation) => canonical([item.fact, [...item.premises ?? []].sort(), [...item.limits ?? []].sort(), item.material,
    item.basis.map(({ role, at }) => [role, at.source, at.path, at.line, at.end, at.column]).map(canonical).sort()]);
  const groups = new Map<string, { scan: LocalObservation[]; read: LocalObservation[] }>();
  for (const [route, rows] of [['scan', program], ['read', reading]] as const) {
    for (const row of rows) {
      const group = groups.get(row.site) ?? { scan: [], read: [] };
      group[route].push(row);
      groups.set(row.site, group);
    }
  }
  return [...groups.keys()].sort().map(site => {
    const { scan, read } = groups.get(site)!;
    const values = (rows: LocalObservation[]) => [...new Set(rows.map(value))].sort();
    const snapshots = (rows: LocalObservation[]) => [...new Set(rows.flatMap(row =>
      [row.at, ...row.basis.map(ref => ref.at)].map(at => canonical([at.source, at.snapshot, row.processing]))))].sort();
    return { site, scan: byId(scan).map(row => row.id), read: byId(read).map(row => row.id),
      state: !scan.length ? 'only_read' : !read.length ? 'only_scan' :
        canonical(snapshots(scan)) !== canonical(snapshots(read)) ? 'different_scope' :
        canonical(values(scan)) === canonical(values(read)) ? 'matched' : 'changed' };
  });
}
