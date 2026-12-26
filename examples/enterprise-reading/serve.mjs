import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function composeReading(accessKit, configPath, query, search) {
  const api = await import(pathToFileURL(join(accessKit, 'api/access.mjs')).href);
  const config = () => JSON.parse(readFileSync(configPath, 'utf8'));
  const setup = config();
  const catalog = query ?? api.openProjectionFiles(setup.files.map(file => resolve(dirname(configPath), file)));
  const v2 = api.enterpriseReading({
    cursorKey: Buffer.from(setup.key, 'hex'),
    bind: target => {
      const provision = config().reader;
      return provision?.target === target ? provision : undefined;
    },
    query: catalog,
    search,
  });
  return { api, config, v2 };
}

export async function compose(accessKit, configPath, query, search) {
  const { api, config, v2 } = await composeReading(accessKit, configPath, query, search);
  const legacy = () => { throw new Error('No legacy provider is configured'); };
  legacy.binding = (target, task) => {
    const provision = config();
    if (provision.reader?.target === target && provision.task === task) return { task, canAsk: true };
  };
  return api.assemble(legacy, v2);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [kit, binding] = process.argv.slice(2);
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const call = await compose(resolve(kit), resolve(binding));
  process.stdout.write(JSON.stringify(call(input)) + '\n');
}
