import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Ports } from '../../ports/workspace.mjs';
import { vocabulary } from '../../knowledge/model/vocabulary.mjs';
import { fieldRoutes } from '../../knowledge/reconstruction/transfer.mjs';

export function installed(root: string): Ports | undefined {
  const path = join(root, 'kb.sources.json');
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (!file) return;
  if (!file.isFile()) throw new Error('Invalid installation');
  const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path)));
  if (data.format !== 1 || !Array.isArray(data.sources) || typeof data.version !== 'string' ||
      new Set(data.sources.map((row: { id: string }) => row.id)).size !== data.sources.length) throw new Error('Invalid installation');
  return { version: data.version, semantics: vocabulary(data.semantics), fieldRoutes: fieldRoutes(data.fieldRoutes),
    source: ({ id }) => data.sources.find((row: { id: string }) => row.id === id) };
}
