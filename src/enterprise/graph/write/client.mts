import type { ProjectionFile, ProjectionKey, ProjectionSlice } from '../../../ports/enterprise-reading.mjs';
import { object } from '../../../knowledge/model/semantics.mjs';
import { eventKey, projectionFile } from '../../../shared/projection-events.mjs';
import { canonical } from '../../../shared/values.mjs';
import { graphSettings, notifyGraph, type GraphConnection, type GraphDiagnostic, type GraphReporter } from '../shared/connection.mjs';
import { graphEvent, graphView, hash, strings, text } from '../shared/encoding.mjs';
import { graphTransport } from '../shared/transport.mjs';

export type GraphRetentionLine = Pick<ProjectionFile['view'], 'target' | 'audience' | 'lineage'>;
export type GraphRetentionEvidence = GraphRetentionLine & { kept: readonly string[] };

export type GraphTrialWriteScope = {
  purpose: 'disposable-trial';
  target: string;
  audience: string;
  approval: string;
  expiresAt?: string;
  authorizeNew: (key: ProjectionKey) => boolean;
  protectedSnapshots?: (line: GraphRetentionLine) => readonly string[];
  /** Complete current retained set from the trusted, serialized trial writer. Undefined means unknown. */
  retentionEvidence?: (line: GraphRetentionLine) => GraphRetentionEvidence | undefined;
};

export type GraphIssue = { code: string; field?: string; index?: number };
export type GraphDifferences = { missing: unknown[]; unexpected: unknown[]; mismatch: unknown[] };
export type GraphWriteResult = {
  status: 'validated' | 'loaded' | 'reconciled' | 'rejected' | 'denied' | 'mismatch' | 'unknown';
  issues?: GraphIssue[];
  receipt?: GraphDiagnostic;
  retention?: { kept: string[]; evicted: string[] };
  differences?: GraphDifferences;
};

export type GraphWriteOptions = {
  connection: GraphConnection;
  scope: GraphTrialWriteScope;
  inspect: (key: ProjectionKey) => ProjectionSlice | undefined;
  report?: GraphReporter;
};

export function graphPreflight(file: ProjectionFile): GraphIssue[] {
  if (!graphView(file.view) || !Array.isArray(file.events) || !file.events.every(graphEvent) || !hash(file.digest) ||
      new Set(file.events.map(eventKey)).size !== file.events.length || projectionFile(file.view, file.events).digest !== file.digest) {
    return [{ code: 'E_PROJECTION', field: 'view/events/digest' }];
  }
  const members = new Set(file.events.flatMap(event => event.kind === 'member' ? [event.value.member.id] : []));
  const issues: GraphIssue[] = [];
  if (!file.view.revisions.length) issues.push({ code: 'E_VIEW', field: 'view.revisions' });
  else if (!members.size) issues.push({ code: 'E_VIEW', field: 'events' });
  for (const [index, event] of file.events.entries()) {
    if (event.kind === 'rule' && !event.value.controls?.trim()) {
      issues.push({ code: 'E_MISSING_REQUIRED', index, field: 'value.controls' });
    }
    if (event.kind === 'edge' && event.value.edge.relation === 'depends_on' && !members.has(event.value.edge.to)) {
      issues.push({ code: 'E_DANGLING_EDGE', index, field: 'value.edge.to' });
    }
  }
  return issues;
}

type Reply = ReturnType<ReturnType<typeof graphTransport>['request']>;
const counts = (value: unknown, size: number) => Number.isSafeInteger(value) && value === size;
const retentionLimit = 3;

export function createGraphWriter({ connection, scope, inspect, report }: GraphWriteOptions) {
  const settings = graphSettings(connection);
  const expires = scope.expiresAt === undefined ? undefined : Date.parse(scope.expiresAt);
  if (expires !== undefined && !Number.isFinite(expires) || settings.mode === 'managed-gateway' || scope.purpose !== 'disposable-trial' ||
      ![scope.target, scope.audience, scope.approval].every(text) || typeof scope.authorizeNew !== 'function' ||
      settings.trial && (settings.trial.target !== scope.target || settings.trial.audience !== scope.audience ||
        settings.trial.approval !== scope.approval)) {
    throw new Error('Graph write requires an authorized disposable trial scope');
  }
  const transport = graphTransport(new URL('./worker.mjs', import.meta.url), connection);
  const attempted = new Set<string>();
  const retained = new Map<string, readonly string[] | null>();
  const { target, audience, authorizeNew, protectedSnapshots, retentionEvidence } = scope;
  const permitted = (file: ProjectionFile) => file.view?.target === target && file.view?.audience === audience &&
    (expires === undefined || expires > Date.now());

  function result(reply: Reply, status: GraphWriteResult['status'], reason?: GraphDiagnostic['reason'],
      serviceStatus?: number, details?: Pick<GraphWriteResult, 'issues' | 'retention' | 'differences'>): GraphWriteResult {
    const { requestId, operation, elapsedMs, httpStatus } = reply;
    const reported = status === 'validated' || status === 'loaded' || status === 'reconciled' ? 'ok'
      : status === 'mismatch' ? 'inconsistent' : status;
    const receipt = { requestId, operation, elapsedMs, httpStatus, status: reported, reason, serviceStatus } satisfies GraphDiagnostic;
    notifyGraph(report, receipt);
    return { status, receipt, ...details };
  }
  function send(file: ProjectionFile, action: 'validate' | 'load' | 'reconcile', keep: readonly string[] = []): GraphWriteResult {
    const reply = transport.request(action, file);
    if (reply.httpStatus === 401 || reply.httpStatus === 403) return result(reply, 'denied', 'http');
    if (reply.httpStatus !== undefined && (reply.httpStatus < 200 || reply.httpStatus >= 300)) {
      return result(reply, 'unknown', 'http');
    }
    if ('reason' in reply) return result(reply, 'unknown', reply.reason);
    const body = reply.body;
    if (!object(body)) return result(reply, 'unknown', 'invalid_reply');
    if (body.exitCode === 2 || body.exitCode === 3) {
      const issues = Array.isArray(body.errors) ? body.errors.flatMap(error => object(error) &&
        typeof error.code === 'string' && /^E_[A-Z0-9_]{1,60}$/.test(error.code) ?
        [{ code: error.code, ...(typeof error.field === 'string' && /^[\w.\[\]\/-]{1,120}$/.test(error.field) ? { field: error.field } : {}),
          ...(Number.isSafeInteger(error.index) ? { index: error.index as number } : {}) }] : []) : undefined;
      return result(reply, 'rejected', 'service', body.exitCode, { issues });
    }
    if (body.exitCode === 4) return result(reply, 'unknown', 'service', 4);
    const { missing, unexpected, mismatch } = body;
    const differences = Array.isArray(missing) && Array.isArray(unexpected) && Array.isArray(mismatch)
      ? { missing, unexpected, mismatch } : undefined;
    if (body.exitCode === 5) return result(reply, 'mismatch', 'service', 5, { differences });
    if (body.exitCode !== 0) return result(reply, 'unknown', 'invalid_reply');
    if (action === 'validate') return body.ok === true && object(body.stats) ? result(reply, 'validated', undefined, 0) :
      result(reply, 'unknown', 'invalid_reply', 0);
    if (!differences || body.result !== 'PASS' && body.result !== 'FAIL') {
      return result(reply, 'unknown', 'invalid_reply', 0);
    }
    if (body.result === 'FAIL' || differences.missing.length || differences.unexpected.length || differences.mismatch.length) {
      return result(reply, 'mismatch', 'service', 0, { differences });
    }
    if (action === 'reconcile') return result(reply, 'reconciled', undefined, 0);
    if (!counts(body.expectedCount, file.events.length) || !counts(body.actualCount, file.events.length)) {
      return result(reply, 'mismatch', 'invalid_reply', 0);
    }
    const retention = body.retention;
    if (!object(retention) || !strings(retention.kept) || !strings(retention.evicted) ||
        retention.kept.length > retentionLimit || new Set(retention.kept).size !== retention.kept.length) {
      return result(reply, 'unknown', 'invalid_reply', 0);
    }
    const { kept, evicted } = retention;
    if (keep.some(snapshot => evicted.includes(snapshot)) || kept.some(snapshot => evicted.includes(snapshot))) {
      return result(reply, 'mismatch', 'service', 0, { retention: { kept, evicted } });
    }
    if (keep.some(snapshot => !kept.includes(snapshot))) {
      return result(reply, 'unknown', 'invalid_reply', 0, { retention: { kept, evicted } });
    }
    return result(reply, 'loaded', undefined, 0, { retention: { kept, evicted } });
  }

  function validate(file: ProjectionFile): GraphWriteResult {
    if (!permitted(file)) return { status: 'denied' };
    const issues = graphPreflight(file);
    if (issues.length) return { status: 'rejected', issues };
    return send(file, 'validate');
  }
  function reconcile(file: ProjectionFile): GraphWriteResult {
    if (!permitted(file)) return { status: 'denied' };
    const issues = graphPreflight(file);
    if (issues.length) return { status: 'rejected', issues };
    return send(file, 'reconcile');
  }
  function expectedRetained(line: GraphRetentionLine, remembered: readonly string[] | null | undefined, keep: readonly string[]) {
    if (keep.length === 1) return remembered && remembered.length < retentionLimit ? [...new Set([...keep, ...remembered])] : keep;
    // After an unconfirmed write, this writer cannot establish the current set. The host can rebind with fresh evidence.
    if (remembered === null) return;
    let actual: readonly string[] | undefined;
    try {
      const evidence = retentionEvidence?.(line);
      if (retentionEvidence) {
        if (!evidence || evidence.target !== line.target || evidence.audience !== line.audience ||
            evidence.lineage !== line.lineage || !strings(evidence.kept) ||
            new Set(evidence.kept).size !== evidence.kept.length) return;
        actual = evidence.kept;
      }
    } catch { return; }
    if (actual === undefined && remembered === undefined) return;
    const occupied = new Set([...remembered ?? [], ...actual ?? []]);
    if (!occupied.has(keep[0]!) && occupied.size < retentionLimit && keep.slice(1).every(snapshot => occupied.has(snapshot))) {
      return [keep[0]!, ...occupied];
    }
  }

  function load(file: ProjectionFile): GraphWriteResult {
    if (!permitted(file)) return { status: 'denied' };
    const issues = graphPreflight(file);
    if (issues.length) return { status: 'rejected', issues };
    const key = { target: file.view.target, audience: file.view.audience, snapshot: file.view.snapshot };
    const id = canonical(key);
    try {
      const prior = inspect(key);
      if (!prior || !prior.complete) return { status: 'unknown' };
      if (canonical(prior.view) !== canonical(file.view) ||
          prior.projectionDigest !== undefined && prior.projectionDigest !== file.digest) return { status: 'mismatch' };
      return reconcile(file);
    } catch (error) {
      // The inspection port can be supplied by a separately installed read package.
      if (!object(error) || !object(error.diagnostic)) return { status: 'unknown' };
      const detail = error.diagnostic;
      if (detail.operation !== 'query' || detail.status !== error.status ||
          !text(detail.requestId) || typeof detail.elapsedMs !== 'number') return { status: 'unknown' };
      const receipt = detail as unknown as GraphDiagnostic;
      if (error.status === 'denied') return { status: 'denied', receipt };
      // A missing endpoint, wrong view or lost connection does not show that the snapshot key is free.
      if (error.status !== 'version_mismatch' || receipt.reason !== 'snapshot_missing' ||
          receipt.serviceStatus !== 'version_mismatch' || receipt.httpStatus !== 200 || attempted.has(id)) {
        return { status: 'unknown', receipt };
      }
    }
    if (!authorizeNew(key)) return { status: 'denied' };
    const line = { target, audience, lineage: file.view.lineage };
    const lineId = canonical(line);
    let keep: string[];
    try {
      const protectedSet = protectedSnapshots ? protectedSnapshots(line) : [];
      if (!strings(protectedSet)) return { status: 'rejected', issues: [{ code: 'E_RETENTION', field: 'protectedSnapshots' }] };
      keep = [...new Set([key.snapshot, ...protectedSet])];
    } catch { return { status: 'rejected', issues: [{ code: 'E_RETENTION', field: 'protectedSnapshots' }] }; }
    if (keep.length > retentionLimit) {
      return { status: 'rejected', issues: [{ code: 'E_RETENTION', field: 'protectedSnapshots' }] };
    }
    const remembered = retained.get(lineId);
    const expected = expectedRetained(line, remembered, keep);
    if (!expected) {
      return { status: 'rejected', issues: [{ code: 'E_RETENTION', field: 'retention.kept' }] };
    }
    const ready = send(file, 'validate');
    if (ready.status !== 'validated') return ready;
    if (!permitted(file)) return { status: 'denied' };
    attempted.add(id);
    retained.set(lineId, null);
    const loaded = send(file, 'load', expected);
    if (loaded.status === 'loaded' && loaded.retention) retained.set(lineId, loaded.retention.kept);
    else if (loaded.status === 'rejected' && [2, 3].includes(Number(loaded.receipt?.serviceStatus))) {
      if (remembered === undefined) retained.delete(lineId);
      else retained.set(lineId, remembered);
    }
    return loaded;
  }
  return { validate, load, reconcile, close: transport.close };
}
