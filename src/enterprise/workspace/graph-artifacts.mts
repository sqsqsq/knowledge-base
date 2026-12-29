import { randomUUID } from 'node:crypto';
import { linkSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonical, digest, Problem } from '../../shared/values.mjs';

export function readArtifact<T>(file: string): T | undefined {
  try { return JSON.parse(readFileSync(file, 'utf8')) as T; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export function immutableArtifact(root: string, file: string, data: unknown) {
  const text = canonical(data);
  const temp = join(root, '.receiving-' + randomUUID());
  writeFileSync(temp, text, { flag: 'wx', mode: 0o600 });
  try {
    try { linkSync(temp, file); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (readFileSync(file, 'utf8') !== text) throw new Problem('stale_input', '同一快照的封存原件已不同');
    }
  } finally { unlinkSync(temp); }
}

export function artifactPath(root: string, point: unknown, suffix: string) {
  return join(root, digest(canonical(point)) + '.' + suffix + '.json');
}
