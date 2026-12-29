import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ancestor, hasCommit } from '../adapters/records/read/git.mjs';
import { adoption, createPatch, loadPages } from '../adapters/knowledge.mjs';
import { formalHistory, loadStatements } from '../adapters/domain.mjs';
import { audienceRecords } from '../adapters/publication/enterprise-projection.mjs';
import { readingStore } from '../adapters/layout.mjs';
import { productionSources } from '../adapters/sources/production.mjs';
import { conventionMembership } from '../adapters/sources/convention-membership.mjs';
import { reviewSourceCoverage } from '../app/production/coverage.mjs';
import { parseBatch } from '../adapters/syntax/production.mjs';
import { inspect } from '../adapters/workspace/inspection.mjs';
import { installed } from '../adapters/workspace/installed.mjs';
import { processingFingerprint } from '../adapters/workspace/processing.mjs';
import { openScan } from '../adapters/workspace/scan-store.mjs';
import { commitWrite, createTask, histories, listWrites, readWrite, record, recordedTask, savePreparation, submit, taskIds } from '../adapters/workspace/tasks.mjs';
import { trialStore } from '../adapters/workspace/try-read-store.mjs';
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
        ports?.semantics, ports?.fieldRoutes, ports?.sourceProvider?.sourceV, ports?.sourceProvider?.version,
        ports?.localObservations?.observationV, ports?.localObservations?.version];
      if (ports?.sourceCoverage?.version) values.push(ports.sourceCoverage.version);
      return digest(canonical(values));
    },
    feedbackText: path => new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path)),
    taskIds: (workspace, id) => taskIds(root, workspace, id),
    histories: (workspace, id, item, all, read) => histories(root, workspace, id, item, all, read),
    recordedTask: (workspace, id, read) => recordedTask(root, workspace, id, read),
    create: (task, plan) => createTask(root, task, plan),
    scan: (workspace, task) => openScan(root, workspace, task),
    record: (task, observation) => record(root, task, observation),
    submit: (task, input, proposal, gaps) => submit(root, task, input, proposal, gaps),
    savePreparation: (rows, prepared) => savePreparation(root, rows, prepared),
    write: { read: (workspace, task, request) => readWrite(root, workspace, task, request),
      list: (workspace, task) => listWrites(root, workspace, task),
      commit: batch => commitWrite(root, batch) },
    trialReviewed: trialStore(root).reviewed,
  };
  const publication = ports?.publication;
  const runtime: WorkspaceRuntime = {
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
    audience: (pages, visible) => audienceRecords(pages.map(({ record, path }) => ({ record, visible: visible.has(record.id), content: '', body: '',
      origin: { namespace: 'reading', revision: '0'.repeat(40), path, blob: '' } }))),
    publish: publication && ((source, selection) => publish(publication, source, selection)),
    verify: publication && (selection => verify(publication, selection)),
    production: {
      state,
      sources: productionSources(root, ports),
      syntax: { supported: inputs => parseBatch(inputs, ports?.facts) },
      knowledge: {
        pages: loadPages,
        patch: (target, pages, changes, sources, reading, statements) => createPatch(root, target, pages, changes, sources, reading, statements),
        domain: target => ({ ...loadStatements(target), history: formalHistory(target) }),
        reading: readingStore(root),
      patchIntact({ patch }) {
        const expected = /^\.kb\/changes\/([a-f0-9]{64})\.patch$/.exec(patch)?.[1];
        if (!expected || !lstatSync(join(root, '.kb', 'changes'), { throwIfNoEntry: false })?.isDirectory()) return false;
        const file = join(root, patch);
        return lstatSync(file, { throwIfNoEntry: false })?.isFile() === true && digest(readFileSync(file)) === expected;
      },
        adoption,
        historical: (repository, revision, head) => hasCommit(repository, revision) && ancestor(repository, revision, head),
      },
    },
  };
  const coverage = ports?.sourceCoverage;
  if (coverage) runtime.production.coverage = (check, histories, views) =>
    reviewSourceCoverage(runtime, check, histories, coverage, conventionMembership(ports.sourceProvider), views);
  return runtime;
}
