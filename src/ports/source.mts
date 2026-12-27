import { canonical, digest, Problem } from '../shared/values.mjs';

export type SourceSelection = { version: string; paths: string[]; limits?: string[];
  records?: { path: string; subject: string; operations: string[]; kind: 'observation' | 'decision' | 'metric' }[] };
export type LegacySource = (target: { id: string; kind: 'git' | 'directory'; commit?: string }) =>
  SourceSelection | undefined;

export type Member = { path: string; key: string | null; size: number; skipped?: string; remote?: SourceMember };
export type SourceReceipt = { next?: string; limits: string[] };
export type SourcePin = { revision: string; scope: string };
export type SourceMember = { path: string; locator: string; sha256: string; bytes: number };
export type SourceChange =
  { kind: 'added'; after: SourceMember } |
  { kind: 'removed'; before: SourceMember } |
  { kind: 'changed' | 'renamed'; before: SourceMember; after: SourceMember };
export type SourceCoverage = { status: 'ok' } | { status: 'partial'; limits: string[] };
export type SourceFailure = { status: 'denied' | 'missing_history' | 'version_mismatch' | 'unavailable' | 'unsupported' };
type Answer<T> = (SourceCoverage & T) | SourceFailure;
type AtSource = { id: string; pin: SourcePin };

// A statically installed implementation owns authentication and the reader's scope.
export type SourceProvider = {
  sourceV: 1;
  version: string;
  open(request: { id: string; revision?: string }): Answer<{ pin: SourcePin }>;
  list(request: AtSource & { cursor?: string; limit: number }): Answer<{
    pin: SourcePin; members: SourceMember[]; next?: string;
  }>;
  read(request: AtSource & { member: SourceMember }): Answer<{
    pin: SourcePin; member: SourceMember; text: string;
  }>;
  diff(request: AtSource & { previous: SourcePin; cursor?: string; limit: number }): Answer<{
    pin: SourcePin; previous: SourcePin; changes: SourceChange[]; next?: string;
  }>;
};

export function relativePath(value: string) {
  const path = value.replaceAll('\\', '/');
  if (path.split('/').some(part => !part || part === '..' || part === '.' ||
      ['.git', '.kb'].includes(part.toLowerCase()) || /[:\x00-\x1f]/.test(part))) {
    throw new Problem('out_of_scope', '路径超出获准来源');
  }
  return path;
}

export function selection(ports: { source?: LegacySource } | undefined, source: { id: string; kind: 'git' | 'directory' | 'managed'; commit?: string }) {
  if (!ports?.source || source.kind === 'managed') return undefined;
  const result = ports.source({ id: source.id, kind: source.kind, commit: source.commit });
  if (!result) throw new Problem('out_of_scope', '受管安装未授权此来源');
  if (typeof result.version !== 'string' || !result.version.trim() || !Array.isArray(result.paths) ||
      result.paths.some(path => typeof path !== 'string' || !path) ||
      result.limits && (!Array.isArray(result.limits) || result.limits.some(limit => typeof limit !== 'string')) ||
      result.records && (!Array.isArray(result.records) || result.records.some(row =>
        !result.paths.includes(row.path) || !row.subject || !['observation', 'decision', 'metric'].includes(row.kind) ||
        !Array.isArray(row.operations) || !row.operations.every(op => typeof op === 'string' && op)))) {
    throw new Error('Invalid source selection');
  }
  return result;
}

export const maxBatchBytes = 4 * 1024 * 1024;
export const maxBatchMembers = 32;
export const maxParseBytes = 2 * 1024 * 1024;
export const maxVerifiableBytes = 16 * 1024 * 1024;
export const maxExcerptBytes = 256 * 1024;
export const oversizedMember = '文件超过 2 MiB';
export const unverifiableMember = '文件超过可核验的 16 MiB 上限';

export function sourceSnapshot(source: { managed?: SourcePin; commit?: string; snapshot?: unknown;
    files?: Record<string, string | null> }) {
  return source.managed?.revision ?? source.commit ?? (typeof source.snapshot === 'string' ?
    source.snapshot : digest(canonical(source.files)));
}
