import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';

// The original suite passes its authorized reader and task binding. The installed reader performs the checks.
export async function openSuiteReader({ installation, readingRoot, authorize }) {
  if (![installation, readingRoot].every(root => typeof root === 'string' && isAbsolute(root)) ||
      typeof authorize !== 'function') throw new Error('The host must select the installed kit, reading configuration and task authority.');
  const file = name => pathToFileURL(join(installation, 'kit/api', name + '.mjs')).href;
  const { negotiate, installationV2, installationDomain } = await import(file('access'));
  const { assembleEnterpriseAccess } = await import(file('enterprise-access'));
  if (negotiate({ providerV: 2, consume: 'kb.consume/2' }).status !== 'ok') {
    throw new Error('The installed reader does not support the suite protocol.');
  }
  const provider = request => ({ ...request, status: 'unsupported', snapshot: null, items: [], gaps: [] });
  provider.binding = (target, task) => authorize(target, task);
  return assembleEnterpriseAccess({ provider, providerV2: installationV2(readingRoot),
    providerDomain: installationDomain(readingRoot) });
}
