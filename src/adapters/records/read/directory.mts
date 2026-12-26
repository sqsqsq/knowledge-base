import { realpathSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

export function directory(path: string): string {
  const root = realpathSync.native(resolve(path));
  if (!statSync(root).isDirectory()) {
    throw Object.assign(new Error('Expected a directory'), { code: 'ENOTDIR' });
  }
  return root;
}
