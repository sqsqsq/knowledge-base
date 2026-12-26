import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ancestor, hasCommit } from '../adapters/records/read/git.mjs';
import { adoption, createPatch, loadPages } from '../adapters/knowledge.mjs';
import { productionSources } from '../adapters/sources/production.mjs';
import { parseBatch } from '../adapters/syntax/production.mjs';
import { inspect } from '../adapters/workspace/inspection.mjs';
import { installed } from '../adapters/workspace/installed.mjs';
import { processingFingerprint } from '../adapters/workspace/processing.mjs';
import { openScan } from '../adapters/workspace/scan-store.mjs';
import { createTask, histories, record, savePreparation, submit } from '../adapters/workspace/tasks.mjs';
import { directory, load, retired, save } from '../adapters/workspace/registration.mjs';
import { migrate } from '../adapters/workspace/migration.mjs';
import type { Production } from '../app/production/io.mjs';
import type { WorkspaceRuntime } from '../app/production/workspace.mjs';
import type { Ports } from '../ports/workspace.mjs';
import { publish, verify } from '../publication/release.mjs';
import { runtimeKit, workspaceVersion } from '../shared/resources.mjs';
import { canonical, digest } from '../shared/values.mjs';

let processing: string | undefined;
const kit = runtimeKit(import.meta.url);
const version = workspaceVersion(import.meta.url);

export function productionRuntime(root: string, provided?: Ports, init = false): WorkspaceRuntime {
  const local = init ? undefined : installed(root);
  const ports = provided ? { ...local, ...provided, source: provided.source ?? local?.source } : local;
  const state: Production['state'] = {
    newId: randomUUID,
    fingerprint() {
      processing ??= processingFingerprint(kit);
      const values = [processing, process.version, ports?.version, digest(readFileSync(join(root, '.agents', 'kb', 'guide.md'))),
        ports?.semantics, ports?.fieldRoutes, ports?.sourceProvider?.sourceV, ports?.sourceProvider?.version];
      return digest(canonical(values));
    },
    feedbackText: path => new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path)),
    histories: (workspace, id, item, all) => histories(root, workspace, id, item, all),
    create: (task, plan) => createTask(root, task, plan),
    scan: (workspace, task) => openScan(root, workspace, task),
    record: (task, observation) => record(root, task, observation),
    submit: (task, input, proposal, gaps) => submit(root, task, input, proposal, gaps),
    savePreparation: (history, prepared) => savePreparation(root, history, prepared),
  };
  const publication = ports?.publication;
  return {
    version, runtime: process.version, ports,
    load: () => load(root),
    save: (previous, registration) => save(root, previous, registration),
    inspect: config => inspect(root, config, ports?.sourceProvider),
    sameRoot(old, candidate) {
      if (old === candidate) return true;
      try {
        return directory(resolve(root, old)) === directory(resolve(root, candidate));
      } catch {
        return false;
      }
    },
    retired: () => retired(root),
    migrate: options => migrate(root, options),
    publish: publication && ((source, selection) => publish(publication, source, selection)),
    verify: publication && (selection => verify(publication, selection)),
    production: {
      state,
      sources: productionSources(root, ports),
      syntax: { supported: inputs => parseBatch(inputs, ports?.facts) },
      knowledge: {
        pages: loadPages,
        patch: (target, pages, changes, sources) => createPatch(root, target, pages, changes, sources),
        adoption,
        historical: (repository, revision, head) => hasCommit(repository, revision) && ancestor(repository, revision, head),
      },
    },
  };
}
