import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { packageRole } from './package-role.mjs';
import { report } from './release.mjs';

export function packageAccess(destination) {
  return packageRole({ edition: 'standard', role: 'access' }, destination);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  report(packageAccess());
}
