import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function runtimeKit(moduleUrl: string): string {
  let current = dirname(fileURLToPath(moduleUrl));
  while (basename(current) !== 'kit') {
    const parent = dirname(current);
    if (parent === current) throw new Error('Cannot locate the installed kit');
    current = parent;
  }
  return current;
}

export function workspaceVersion(moduleUrl: string): string {
  const { version } = JSON.parse(readFileSync(join(runtimeKit(moduleUrl), 'version.json'), 'utf8'));
  if (typeof version !== 'string' || !version.trim()) throw new Error('Invalid workspace version');
  return version;
}
