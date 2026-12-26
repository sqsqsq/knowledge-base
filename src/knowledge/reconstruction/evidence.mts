import { canonical, digest, Problem } from '../../shared/values.mjs';
import type { EvidenceLocation } from './model.mjs';

export function excerpt(content: string, lines?: string) {
  if (!lines) return content;
  const range = /^([1-9]\d*)-([1-9]\d*)$/.exec(lines);
  const rows = content.split(/\r?\n/);
  if (rows.at(-1) === '') rows.pop();
  const start = Number(range?.[1]);
  const end = Number(range?.[2]);
  if (!range || start > end || end > rows.length) throw new Problem('invalid_arguments', '行号范围无效');
  return rows.slice(start - 1, end).join('\n');
}

export function evidence(task: string, source: string, path: string, lines: string | undefined,
  version: string | undefined, content: string | undefined): EvidenceLocation {
  return evidenceIdentity(task, source, path, lines, version, content === undefined ? undefined : digest(content));
}

export function evidenceIdentity(task: string, source: string, path: string, lines: string | undefined,
    version: string | undefined, checksum: string | undefined): EvidenceLocation {
  const facts = { source, path, lines, version, digest: checksum };
  return { ...facts, id: digest(canonical([task, facts])) };
}
