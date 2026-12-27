import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { installationFixture } from './convention-installation.mjs';
import { framework } from './production-source.mjs';

const file = fileURLToPath(import.meta.url);

export const ports = { version: 'synthetic-workspace', localObservations: framework({ local: true }, []).localObservations };

export async function product(root) {
  const load = name => import(pathToFileURL(join(root, 'kit', name + '.mjs')));
  return {
    ...await load('api/workspace'),
    ...await load('api/managed-workspace'),
    ...await load('api/convention-installation'),
    ...await load('api/conventions'),
    ...await load('api/convention-collaboration'),
    ...await load('knowledge/convention-collaboration/compose'),
  };
}

export function managed(api, root, fixture, options = {}) {
  const installation = api.assembleConventionInstallation(fixture.port, fixture.collaboration, fixture.evaluator);
  const workspace = api.assembleManagedWorkspace(root, { ...ports, version: options.version ?? ports.version }, installation, {
    conventionWorkspaceV: 1,
    tryRead: options.tryRead,
    grant() {
      return { actor: 'synthetic-actor', scope: 'synthetic-workspace-scope' };
    },
    projection: {
      version: 'synthetic-routing-interpretation',
      observe(material) {
        if (material.site.route !== 'managed' || material.site.local.fact.kind !== 'registration') return;
        const { fact } = material.site.local;
        return {
          unit: 'synthetic-router-unit', dimensions: ['lane'],
          context: { lane: { state: 'known', value: fact.key[0], evidence: [material.site.evidence] } },
          fields: { service: fixture.db.get('withhold-evidence') ? { state: 'restricted' } :
            { state: 'known', value: fact.target, evidence: [material.site.evidence] } },
        };
      },
    },
    async use(pin, frame) {
      const db = new DatabaseSync(join(root, '.kb', 'tasks.sqlite'), { readOnly: true });
      let record;
      try {
        record = db.prepare('SELECT data FROM tasks WHERE id=? AND workspace=?').get(pin.task, pin.workspace);
      } finally {
        db.close();
      }
      const release = record && JSON.parse(record.data).convention?.pin;
      if (!release) return { status: 'raw', reason: 'inactive' };
      const current = await installation.recheck(release);
      if (current.status === 'raw') return current;
      const evidence = frame.fields.service?.evidence ?? frame.context.lane?.evidence ?? [];
      return { ...current, binding: { ...current.binding,
        rules: current.binding.rules.map(entry => ({ ...entry, evidence })),
      } };
    },
  });
  return { installation, workspace };
}

if (process.argv[1] === file) {
  const request = JSON.parse(readFileSync(0, 'utf8'));
  const api = await product(request.root);
  const fixture = installationFixture(request.state, api, request.environment);
  try {
    const { workspace } = managed(api, request.root, fixture);
    console.log(JSON.stringify({ result: await workspace[request.operation](...request.args) }));
  } catch (error) {
    if (!error.result) throw error;
    console.log(JSON.stringify({ error: error.result }));
  } finally {
    fixture.db.close();
  }
}
