import { lstatSync, mkdirSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { assemble as assembleFragments } from '../../access/fragments.mjs';
import { productionRuntime } from '../../api/production-runtime.mjs';
import { workspaceContext } from '../../app/production/workspace.mjs';
import { contains } from '../../adapters/workspace/inspection.mjs';
import { projectPublished, bindPublished } from '../../adapters/publication/enterprise-projection.mjs';
import { ledger } from '../../adapters/publication/ledger.mjs';
import { publish, retry } from '../../adapters/publication/assembly.mjs';
import { activate, key, reconcile, restore, resume, verify, withdraw } from '../../publication/lifecycle.mjs';
import { contents } from '../../publication/plan.mjs';
import type { Publication, Request, Target } from '../../publication/contracts.mjs';
import type { ProjectionFile, ProjectionKey } from '../../ports/enterprise-reading.mjs';
import { ProjectionReadFailure } from '../../ports/enterprise-reading.mjs';
import type { Manifest } from '../../ports/legacy-reading.mjs';
import type { PublicationReadback, ReadbackRequest } from '../../ports/publication.mjs';
import type { Ports } from '../../ports/workspace.mjs';
import { canonical, digest, Problem } from '../../shared/values.mjs';
import { projectionFile } from '../../shared/projection-events.mjs';
import { createGraphReader } from '../graph/read/client.mjs';
import { createGraphWriter, graphPreflight, type GraphIssue, type GraphRetentionEvidence, type GraphRetentionLine } from '../graph/write/client.mjs';
import { graphSettings, type GraphConnection, type GraphReporter } from '../graph/shared/connection.mjs';
import { assembleGitReview, type GitReviewPort } from './git-review.mjs';
import { artifactPath, immutableArtifact, readArtifact } from './graph-artifacts.mjs';
import { formalGraphMembers } from './graph-formal.mjs';
import { deliveryReceiver } from './graph-receipts.mjs';

type Principal = { tenant: string; reader: string };
type ReadGrant = Omit<Request, 'action'> & { action: 'read' };
type Draft = Parameters<NonNullable<Target['prepareReadback']>>[0];
type Seal = { view: Manifest; file: ProjectionFile; candidate: string; baseline: string | null;
  group: string; batch: string; removed: string[] };

export type GraphPublicationInstallation = {
  root: string;
  receivingRoot: string;
  connection: GraphConnection;
  scope: { target: string; audience: string; approval: string; namespace: string; policy: string; semanticVersion: string };
  expiresAt?: string;
  review?: GitReviewPort;
  ports?: Ports;
  allowed?: string[];
  partition?: Target['partition'];
  together?: Target['together'];
  coverageGaps?: Target['coverageGaps'];
  coverageVersions?: Target['coverageVersions'];
  authorize: Target['authorize'];
  authorizeRead: (request: ReadGrant, principal?: Principal) => boolean;
  /** Evidence for the authorized isolated line, from a trusted operator or an actual service inventory. Undefined holds new writes. */
  retained?: (line: GraphRetentionLine) => readonly string[] | undefined;
  /** The installation must attest that this receiving root is the sole writer for the isolated line. */
  exclusiveLine: (line: GraphRetentionLine) => boolean;
  /** Additional snapshots that must survive a full load. Current and candidate snapshots are protected by the assembler. */
  protect?: () => readonly string[];
  report?: GraphReporter;
};

const reject = (reason: string) => new Problem('stale_input', reason);
const proofOf = (page: Manifest['pages'][number]) => ({ object: page.object, revision: page.version, digest: page.digest, parts: page.count });
const complete = (page: Manifest['pages'][number], pieces: Parameters<typeof assembleFragments>[1]) => {
  const result = assembleFragments(page, pieces);
  return !!pieces.length && pieces.length === page.count && !result.mismatch && !result.missing?.length;
};

export function assembleGraphPublication(options: GraphPublicationInstallation) {
  if (options.connection.mode === 'managed-gateway' || options.connection.authorization !== undefined ||
      !isAbsolute(options.root) || !isAbsolute(options.receivingRoot)) {
    throw new Problem('out_of_scope', 'Graph publication requires an authorized isolated trial installation');
  }
  const root = realpathSync(options.root);
  const storage = realpathSync(options.receivingRoot);
  const scope = { ...options.scope };
  const connection = graphSettings({ ...options.connection, trial: options.connection.trial && { ...options.connection.trial } });
  const expires = options.expiresAt === undefined ? undefined : Date.parse(options.expiresAt);
  if (expires !== undefined && !Number.isFinite(expires)) throw new Problem('invalid_arguments', 'Invalid trial authorization expiry');
  const active = () => expires === undefined || expires > Date.now();
  const { target, audience, approval, namespace, policy, semanticVersion } = scope;
  if (![target, audience, approval, namespace, policy, semanticVersion].every(value => typeof value === 'string' && !!value.trim())) {
    throw new Problem('invalid_arguments', 'The graph installation must pin its audience and publication scope');
  }
  const pinned = workspaceContext(productionRuntime(root, options.ports));
  const knowledgeRoot = pinned.check.knowledgeRoot;
  const knowledge = pinned.check.knowledge;
  if (!knowledgeRoot || !knowledge.id || !knowledge.ref || [root, knowledgeRoot, ...pinned.check.sourceRoots.values()]
    .some(path => contains(path, storage) || contains(storage, path))) {
    throw new Problem('out_of_scope', 'Receiving storage must be separate from W, K and registered sources');
  }

  const sealed = join(storage, 'expected');
  mkdirSync(sealed, { recursive: true });
  if (realpathSync(sealed) !== sealed) throw new Problem('out_of_scope', 'Expected projections must stay within receiving storage');
  immutableArtifact(storage, join(storage, 'publication-scope.json'),
    { workspace: pinned.current.workspace, knowledge: knowledge.id, ref: knowledge.ref, scope,
      endpoint: digest(canonical([connection.baseUrl, connection.mode, connection.trial])) });
  const receive = deliveryReceiver(storage);
  const authority = ledger(root);
  const point = (snapshot: string): ProjectionKey => ({ target, audience, snapshot });
  const sameLine = (identity: ProjectionKey) => identity.target === target && identity.audience === audience;
  const fileAt = (identity: ProjectionKey) => artifactPath(sealed, point(identity.snapshot), 'expected');
  const attemptAt = (identity: ProjectionKey) => artifactPath(sealed, identity, 'attempt');
  const readSeal = (identity: ProjectionKey) => {
    if (!sameLine(identity)) return;
    const row = readArtifact<Seal>(fileAt(identity));
    if (!row) return;
    if (!sameLine(row.file.view) || row.file.view.snapshot !== identity.snapshot ||
        projectionFile(row.file.view, row.file.events).digest !== row.file.digest) {
      throw reject('The independently sealed projection no longer matches its snapshot');
    }
    return row;
  };
  function source() {
    const live = workspaceContext(productionRuntime(root, options.ports));
    const scope = live.check.knowledge;
    if (live.current.workspace !== pinned.current.workspace || live.check.knowledgeRoot !== knowledgeRoot ||
        scope.id !== knowledge.id || scope.ref !== knowledge.ref || scope.status !== 'resolved' || !scope.commit) {
      throw reject('The registered formal knowledge ref is no longer available');
    }
    return { id: knowledge.id!, root: knowledgeRoot!, ref: knowledge.ref!, commit: scope.commit };
  }

  const readAuthorized = (request: ReadGrant, principal?: Principal) => active() && options.authorizeRead(request, principal);
  const reader = createGraphReader({ connection, report: options.report,
    authorize: identity => sameLine(identity) && !!readSeal(identity) &&
      readAuthorized({ action: 'read', target, audience, manifest: identity.snapshot }),
  });
  const inspect = (identity: ProjectionKey) => reader.query({ ...identity, access: { withdrawn: [] }, select: { kind: 'inspect' } });
  const query: NonNullable<PublicationReadback['projection']>['query'] = request => {
    const stored = readSeal(request);
    if (!stored) throw new ProjectionReadFailure('version_mismatch');
    const observed = reader.query(request);
    if (!observed) throw new ProjectionReadFailure('unavailable');
    if (observed.projectionDigest !== undefined && observed.projectionDigest !== stored.file.digest) {
      throw new ProjectionReadFailure('inconsistent');
    }
    return observed;
  };

  let writing: { identity: ProjectionKey; line: GraphRetentionLine; keep: string[]; evidence?: GraphRetentionEvidence; claimed?: boolean } | undefined;
  function retentionPath(line: GraphRetentionLine) {
    return artifactPath(sealed, line, 'retained');
  }
  const writeScope = {
    purpose: 'disposable-trial' as const, target, audience, approval, expiresAt: options.expiresAt,
    authorizeNew(identity: ProjectionKey) {
      if (!active() || !writing || canonical(writing.identity) !== canonical(identity) || !options.exclusiveLine(writing.line)) return false;
      // A durable intent survives a lost HTTP response and prevents blind re-use of an apparently missing key.
      const attempt = attemptAt(identity);
      try { writeFileSync(attempt, canonical(identity), { flag: 'wx', mode: 0o600 }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false; throw error; }
      writing.claimed = true;
      const evidence = retentionPath(writing.line);
      if (lstatSync(evidence, { throwIfNoEntry: false })) unlinkSync(evidence);
      return true;
    },
    protectedSnapshots: (line: GraphRetentionLine) => writing && canonical(writing.line) === canonical(line) ? writing.keep : [],
    retentionEvidence: (line: GraphRetentionLine) => writing && canonical(writing.line) === canonical(line) ? writing.evidence : undefined,
  };
  const writer = createGraphWriter({ connection, inspect, report: options.report, scope: writeScope });

  function confirmDelivery(row: Seal) {
    const reception = receive.observed(row.batch);
    if (!reception || reception.delivery.target !== target || reception.delivery.audience !== audience ||
        reception.delivery.group !== row.group || canonical(reception.delivery.remove) !== canonical(row.removed) ||
        row.removed.some(id => row.view.pages.some(page => page.object === id))) return;
    if (row.view.pages.some(page => !complete(page, receive.fetch(page, target, audience)))) return;
    return reception;
  }
  const exact: PublicationReadback['exact'] = (request: ReadbackRequest) => {
    if (!request.projectionSnapshot) return;
    const identity = { target: request.target, audience: request.audience, snapshot: request.projectionSnapshot };
    const row = readSeal(identity);
    const receipt = row && confirmDelivery(row);
    if (!row || !receipt) return;
    const published = request.candidate === request.projectionSnapshot && request.baseline === request.projectionSnapshot;
    if (!published && (request.candidate !== row.candidate || request.baseline !== row.baseline ||
        request.group !== row.group || canonical(request.removed.slice().sort()) !== canonical(row.removed))) return;
    const members = new Map(row.view.pages.map(page => [page.object, proofOf(page)]));
    if (request.members.some(member => canonical(member) !== canonical(members.get(member.object)))) return;
    return { target, audience, candidate: request.candidate, baseline: request.baseline, group: request.group,
      members: request.members.map(member => members.get(member.object)!),
      removed: published ? [] : row.removed, projectionSnapshot: row.view.snapshot,
      coverage: ['body', 'clauses', 'evidence', 'forward', 'reverse', 'directory'],
      proof: digest(canonical([receipt.proof, row.file.digest, request.members])) };
  };

  // Other groups observed by the same verify call may not have reached the ledger yet.
  const checkedInOperation = new Set<string>();
  const limits: { snapshot: string; issues: GraphIssue[] }[] = [];
  function hold(identity: ProjectionKey, issues: GraphIssue[]) {
    limits.push({ snapshot: identity.snapshot, issues });
    throw new Problem('unavailable', 'The isolated graph view is not ready');
  }
  const portTarget: Target = {
    id: target, audience, mode: 'copy', allowed: options.allowed?.slice(), partition: options.partition?.map(row => ({ ...row })),
    together: options.together?.map(row => [...row]), coverageGaps: options.coverageGaps, coverageVersions: options.coverageVersions,
    authorize: request => active() && options.authorize(request), authorizeRead: readAuthorized,
    send: receive.send,
    receipt(id) {
      const record = receive.observed(id);
      return record ? { id, status: 'accepted', proof: record.proof } : undefined;
    },
    fetch: page => receive.fetch(page, target, audience),
    search(question, view) {
      return view.pages.filter(page => {
        const result = assembleFragments(page, receive.fetch(page, target, audience));
        return !result.mismatch && !result.missing?.length && !!result.content?.includes(question);
      }).map(page => page.object);
    },
    readback: { commitment: 'independent', exact, projection: { expected: identity => readSeal(identity)?.file, query } },
    retainVerifiedCandidate: true,
    prepareReadback(draft: Draft) {
      const state = authority.read(key(portTarget), { manifests: 'active', candidates: 'pending' });
      const candidate = state.candidates.find(row => row.id === draft.candidate);
      const group = candidate?.groups.find(row => row.group.id === draft.group);
      if (!candidate || !group || (state.active?.snapshot ?? null) !== draft.baseline) {
        throw reject('The originally approved publication group or its active baseline has changed');
      }
      const active = source();
      const identity = point(draft.view.snapshot);
      const existing = readSeal(identity);
      const load = formalGraphMembers(active.root, active.commit, namespace, draft.view);
      const file = projectPublished(draft.view, {
        knownAt: existing?.file.view.knownAt ?? new Date().toISOString(), namespace,
        lineage: active.ref, policy, semanticVersion,
      }, load, [], draft.withdrawn, draft.coverageGaps);
      const row: Seal = { view: draft.view, file, candidate: draft.candidate, baseline: draft.baseline,
        group: draft.group, batch: group.batch, removed: group.group.removed.slice().sort() };
      const received = confirmDelivery(row);
      // The core can reuse the very same unfinished delivery when a later intent widens the selected groups.
      const deliveryPlan = received?.delivery.plan;
      const originalPlan = deliveryPlan === candidate.plan.key || state.candidates.some(original =>
        original.plan.key === deliveryPlan && original.plan.scope === candidate.plan.scope &&
        original.plan.revision === candidate.plan.revision && original.plan.rollback === candidate.plan.rollback &&
        original.groups.some(item => item.batch === group.batch && canonical(item.group) === canonical(group.group)));
      if (!received || !originalPlan || received.delivery.revision !== candidate.plan.revision ||
          group.group.pages.some(page => !complete(page, received.delivery.pieces.filter(piece => piece.object === page.object)))) {
        throw reject('The complete received body or its removal receipt is missing');
      }
      const problems = graphPreflight(file);
      if (problems.length) hold(identity, problems);
      immutableArtifact(sealed, fileAt(identity), row);

      const required = new Set(options.protect?.() ?? []);
      if (draft.baseline) required.add(draft.baseline);
      if (!identity.snapshot.startsWith('candidate-') && group.observation?.projectionSnapshot) required.add(group.observation.projectionSnapshot);
      for (const snapshot of checkedInOperation) required.add(snapshot);
      for (const intent of state.candidates) for (const item of intent.groups) {
        if (!item.promoted && !item.superseded && item.checked && item.observation?.projectionSnapshot &&
            item.observation.baseline === draft.baseline) required.add(item.observation.projectionSnapshot);
      }
      required.delete(identity.snapshot);
      const line = { target, audience, lineage: file.view.lineage };
      if (!options.exclusiveLine(line)) throw new Problem('out_of_scope', 'The graph line is not authorized as an exclusive trial');
      let external: readonly string[] | undefined;
      try { external = options.retained?.(line); }
      catch { /* A failed inventory lookup allows reconciliation only. */ }
      const cached = options.retained ? undefined : readArtifact<GraphRetentionEvidence>(retentionPath(line));
      const available = external ?? (cached && cached.target === target && cached.audience === audience &&
        cached.lineage === line.lineage ? cached.kept : undefined);
      const evidence = available && { ...line, kept: [...available] };
      writing = { identity, line, keep: [...required], evidence };
      try {
        // Reconciliation of an existing key remains possible even when a new write would endanger a protected snapshot.
        const canLoad = (!options.retained || available !== undefined) && required.size < 3 &&
          (!required.size || available && new Set(available).size < 3 && [...required].every(snapshot => available.includes(snapshot)));
        const result = canLoad ? writer.load(file) : writer.reconcile(file);
        if (result.status === 'loaded' && result.retention?.kept.includes(identity.snapshot)) {
          immutableArtifact(sealed, retentionPath(line), { ...line, kept: result.retention.kept });
          checkedInOperation.add(identity.snapshot);
          return;
        }
        if (result.status === 'reconciled') {
          checkedInOperation.add(identity.snapshot);
          return;
        }
        const rejectedBeforeLoad = result.status === 'rejected' && !result.receipt &&
          result.issues?.length && result.issues.every(issue => issue.code === 'E_RETENTION');
        if (writing.claimed && (result.receipt?.operation === 'validate' || rejectedBeforeLoad)) {
          // P3 can reject its retention precondition or fail validation without issuing a load.
          unlinkSync(attemptAt(identity));
          if (cached) immutableArtifact(sealed, retentionPath(line), cached);
        }
        hold(identity, result.issues?.length ? result.issues : [
          { code: canLoad ? 'E_GRAPH_UNVERIFIED' : 'E_RETENTION' },
        ]);
      } finally { writing = undefined; }
    },
  };
  const publication: Publication = { ledger: authority, target: alias => alias === target ? portTarget : undefined };
  // A local SQLite lock spans the core lifecycle operation. It holds no publication state and is released on process exit.
  function exclusive<T>(work: () => T): T {
    const guard = new DatabaseSync(join(storage, 'writer.sqlite'));
    try {
      guard.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE');
      try { return work(); } finally {
        checkedInOperation.clear();
        limits.length = 0;
        guard.exec('ROLLBACK');
      }
    } finally { guard.close(); }
  }

  return {
    health: reader.health,
    close() { writer.close(); reader.close(); receive.close(); },
    publish(task: string, preparation: string, optionsForPublish: { revision?: string; items?: string[]; preview?: boolean } = {}) {
      return exclusive(() => {
        const review = assembleGitReview(root, { ports: options.ports, review: options.review })(task,
          { format: 'kb.git-review/1', action: 'reconcile', preparation, revision: optionsForPublish.revision });
        if (!('publishable' in review) || !review.publishable || options.review && review.review?.state !== 'approved') {
          throw reject('The formal K ref has not visibly adopted an approved preparation');
        }
        const formal = source();
        if (formal.commit !== review.publishable.revision) throw reject('The formal ref has advanced');
        const result = publish(publication, formal, { target, revision: formal.commit, items: optionsForPublish.items ?? [],
          preview: optionsForPublish.preview });
        return { ...result, adoption: review.publishable.key };
      });
    },
    progress(manifest: string) {
      const state = authority.read(key(portTarget), { manifests: 'active', candidates: { id: manifest } });
      const candidate = state.candidates.find(row => row.id === manifest);
      if (!candidate || !portTarget.authorize({ action: 'verify', target, audience, manifest, revision: candidate.plan.revision,
        objects: candidate.groups.flatMap(item => item.group.objects) })) {
        throw new Problem('out_of_scope', 'The graph publication intent is not available');
      }
      return { revision: candidate.plan.revision, plan: candidate.plan.key, current: state.active?.snapshot,
        groups: candidate.groups.map(item => ({ group: item.group.id, promoted: item.promoted })) };
    },
    verify: (selection: { manifest?: string; revision?: string; items?: string[] }) => exclusive(() => {
      const result = verify(publication, { target, ...selection, items: selection.items ?? [] });
      return { ...result, ...(limits.length ? { graphLimits: limits.slice() } : {}) };
    }),
    activate: (candidate: string, group: string) => exclusive(() => {
      try { return activate(publication, target, candidate, group); }
      catch (error) {
        if (!(error instanceof Problem) || !limits.length) throw error;
        throw new Problem(error.result, error.message + ' [' + limits.flatMap(row => row.issues.map(issue => issue.code)).join(', ') + ']');
      }
    }),
    reconcile: (candidate: string, group: string) => exclusive(() => reconcile(publication, target, candidate, group)),
    retry: (candidate: string, group: string) => exclusive(() => retry(publication, source(), target, candidate, group)),
    rollback: (revision: string) => exclusive(() => {
      const formal = source();
      const state = authority.read(key(portTarget), { manifests: 'all', candidates: 'none' });
      if (!state.versions.some(view => contents(view).some(page => page.version === revision))) throw reject('The rollback revision was not published');
      return publish(publication, formal, { target, revision, items: [] }, true);
    }),
    resume: (revision: string) => exclusive(() => resume(publication, target, revision)),
    withdraw: (objects: string[]) => exclusive(() => withdraw(publication, target, objects)),
    restore: (revision: string, objects: string[]) => exclusive(() => {
      if (source().commit !== revision) throw reject('Restoration requires the current formal ref');
      return restore(publication, target, revision, objects);
    }),
    bind(principal: Principal) {
      source();
      const live: Publication = { ledger: authority, target: alias => alias === target ? {
        ...portTarget, authorizeRead: request => readAuthorized(request, principal),
      } : undefined };
      const binding = bindPublished(live, target, principal, identity =>
        query({ ...identity, access: { withdrawn: [] }, select: { kind: 'inspect' } })?.view);
      return binding && binding.views.some(view => view.snapshot === binding.current) ? binding : undefined;
    },
    capabilities: { exact: 'isolated-trial', semantic: 'unavailable', domain: 'unsupported', production: 'unavailable' } as const,
  };
}
