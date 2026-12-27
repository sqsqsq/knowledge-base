import { readFileSync } from 'node:fs';
import { canonical } from '../../shared/values.mjs';
import { projectionFile } from '../../shared/projection-events.mjs';
import { projectionFileQuery } from '../../shared/projection-query.mjs';
import { normalized } from '../../shared/search-terms.mjs';
import { projectionFormat, type ProjectionFile, type ProjectionKey,
  type QueryProjection } from '../../ports/enterprise-reading.mjs';

export const term = normalized;
export function projectionKey(view: ProjectionKey) { return canonical([view.target, view.audience, view.snapshot]); }

export function openProjectionFiles(paths: readonly string[]): QueryProjection {
  const indexes = new Map<string, ReturnType<typeof projectionFileQuery>>();
  for (const path of paths) {
    const file: ProjectionFile = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(readFileSync(path)));
    const key = projectionKey(file.view);
    if (file.view.format !== projectionFormat || !Array.isArray(file.events) ||
        projectionFile(file.view, file.events).digest !== file.digest || indexes.has(key)) {
      throw new Error('Invalid or duplicate projection file');
    }
    indexes.set(key, projectionFileQuery(file));
  }
  return request => indexes.get(projectionKey(request))?.(request);
}
