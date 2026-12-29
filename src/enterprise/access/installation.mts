import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isAbsolute, join, parse } from 'node:path';
import { installationDomain, installationV2 } from '../../api/access.mjs';
import type { EnterpriseReadingPorts } from '../../api/enterprise-access.mjs';

const load = createRequire(import.meta.url);
export const readingRootVariable = 'KB_ENTERPRISE_READING_ROOT';

type Installation = { status: 'missing' | 'invalid'; ports?: undefined } |
  { status: 'configured'; mode: 'sqlite'; ports: EnterpriseReadingPorts };

export function localReadingInstallation(root?: string): Installation {
  if (root === undefined) return { status: 'missing' };
  if (!isAbsolute(root) || /^[\\/]$/.test(parse(root).root)) return { status: 'invalid' };
  if (!existsSync(join(root, 'kb.reading.json'))) return { status: 'invalid' };
  try {
    // Hosts using another backend need no embedded database.
    const { installedReadingTargets } = load('../../adapters/providers/indexed.mjs') as
      typeof import('../../adapters/providers/indexed.mjs');
    const targets = installedReadingTargets(root);
    return { status: 'configured', mode: 'sqlite', ports: {
      providerV2: installationV2(root), providerDomain: installationDomain(root),
      queryTarget: targets.length === 1 ? targets[0] : undefined,
    } };
  } catch {
    return { status: 'invalid' };
  }
}
