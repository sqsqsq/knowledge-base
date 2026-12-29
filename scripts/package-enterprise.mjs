import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { packageRole } from './package-role.mjs';
import { releaseSource, report } from './release.mjs';

const work = { edition: 'enterprise', role: 'workspace' };
const access = { edition: 'enterprise', role: 'access' };
const enterprise = [work, access];
const all = [...enterprise, { edition: 'standard', role: 'workspace' }, { edition: 'standard', role: 'access' }];

export function packageEnterprise(destination, source = releaseSource(), options) {
  return enterprise.map(target => packageRole(target, destination, source, options));
}

export function packageAll(destination, source = releaseSource()) {
  return all.map(target => packageRole(target, destination, source));
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== '--all')) throw new Error('Usage: package-enterprise.mjs [--all]');
  for (const archive of args.length ? packageAll() : packageEnterprise()) report(archive);
}
