import type { ProjectedPayload } from '../../../ports/projection.mjs';
export { legacyFieldKey } from '../../../ports/projection.mjs';
import type { MemberV2 } from '../../../ports/reading.mjs';
import type { DatabaseSync } from 'node:sqlite';

export const indexFormat = 2;
export const indexSemantics = 'kb.reading/1';
export type IndexInfo = {
  format: typeof indexFormat; semanticVersion: string; target: string; audience: string;
  snapshot: string; lineage: string; namespace: string; processor: string; revision: string; knownAt: string; scope: string; restricted: boolean; records: number; reused: number;
  projection?: { mode: "full" | "incremental"; family: 1; recomputed: number; copiedBytes: number; copyMs: number; reason?: string };
  rebases?: Record<string, string>;
  sources?: { namespace: string; lineage: string; revision: string }[]; parsed?: number; blobBytes?: number; changes?: { previous: string; paths: number; addedPaths: number;
    removedPaths: number; added: number; removed: number; moved: number; modified: number };

};
export type MemberRow = {
  id: string; ref: string; page: string; revision: string; digest: string;
  name: string; kind: MemberV2['kind']; type: string; payload: string;
};
export type Payload = ProjectedPayload;
export const memberColumns = 'm.id, m.ref, m.page, m.revision, m.digest, m.kind, m.type, m.name';
export function info(db: DatabaseSync): IndexInfo {
  const row = db.prepare('SELECT value FROM metadata WHERE name = ?').get('sealed');
  if (typeof row?.value !== 'string') throw new Error('Unsealed index');
  const data = JSON.parse(row.value) as IndexInfo;
  if (data.format !== indexFormat || typeof data.snapshot !== 'string' || data.semanticVersion !== indexSemantics ||
      typeof data.namespace !== 'string' || !/^[a-f0-9]{64}$/.test(data.processor)) {
    throw new Error('Invalid index format');
  }
  return data;
}

export { normalized, tokens } from '../../../shared/search-terms.mjs';
