import { projectionIndex, ProjectionMismatch } from '../../access/enterprise-index.mjs';
import { readFailure, validRead } from '../../access/reading.mjs';
import { readCursor, sealScope } from '../../access/read-cursor.mjs';
import { projectAudience } from '../publication/enterprise-projection.mjs';
import { renderRecord } from '../records/read/codec.mjs';
import { citations } from '../../knowledge/ownership.mjs';
import { identities } from '../../knowledge/projection/formal-identity.mjs';
import { recordBody } from '../../knowledge/projection/pages.mjs';
import type { RecordPage } from '../../knowledge/records.mjs';
import type { EvidenceLocation } from '../../knowledge/reconstruction/model.mjs';
import type { FormalMember, ProjectedMember } from '../../ports/projection.mjs';
import type { ReadStatus, RuleContextV2, SendV2, Slice } from '../../ports/reading.mjs';
import { trialReadOps, type TrialReaderGrant } from '../../ports/try-read.mjs';
import { projectionFileQuery } from '../../shared/projection-query.mjs';
import { canonical, digest } from '../../shared/values.mjs';
import { candidateViewRevision, trialIssue, type CandidateContents } from '../../app/production/try-read-view.mjs';

const unique = <T,>(list: Iterable<T>) => [...new Set(list)];
const publicEvidence = (row: RecordPage): RecordPage => ({
  id: row.id, type: row.type, name: '同版候选依据', evidence: [],
});

export function candidateView(contents: CandidateContents, grant?: TrialReaderGrant) {
  const { task, pages, blocked, withheld, affected, evidence, byId, owner, changed } = contents;
  const visible = new Set<string>();
  const hidden = new Set<string>();
  const admitted = new Set<string>();
  let restricted = false;
  function allowed(record: RecordPage, member?: string) {
    if (!grant) return true;
    const location: EvidenceLocation | undefined = evidence.get(record.id);
    const entry = { record: record.id, type: record.type, member,
      ...(location ? { evidence: { source: location.source, path: location.path, lines: location.lines, version: location.version } } : {}) };
    return grant.disclose(entry) === true;
  }
  for (const { record } of pages) {
    if (!allowed(record)) { restricted = true; continue; }
    admitted.add(record.id);
    if (blocked.has(record.id)) continue;
    visible.add(record.id);
    for (const member of identities(record, '').slice(1)) {
      if (!allowed(record, member.id)) { hidden.add(member.id); restricted = true; }
    }
  }
  // A part without its dependencies cannot disclose the dependent statement.
  // projectFormal applies the same visibility to proofs, clauses and edges.
  const rows = pages.map(page => {
    const original = page.record;
    const record = original.type === 'Evidence' ? publicEvidence(original) : original;
    const showContent = visible.has(record.id) && !grant;
    const old = showContent && !changed.has(record.id) && original.type !== 'Evidence' && page.text;
    const composed = old || (showContent ? renderRecord(record) : '');
    // Generated headings such as “依据” belong to rendering, not natural search.
    const body = old && page.body?.trim() !== recordBody(record).trim() ? page.body ?? '' : '';
    return { record, path: page.path, content: composed, body, visible: visible.has(record.id) };
  });
  const issues = new Map<string, Set<keyof typeof trialIssue>>();
  for (const [id, reasons] of affected) {
    if (!visible.has(id)) continue;
    const disclosed = reasons.filter(({ from }) => {
      const record = byId.get(from);
      return !grant || record && admitted.has(from) && citations(record).every(ref => admitted.has(owner(ref) ?? ref));
    });
    if (disclosed.length) issues.set(id, new Set(disclosed.map(entry => entry.issue)));
  }
  const revision = candidateViewRevision(contents, grant, visible, hidden);
  const target = 'candidate:' + digest(canonical([task.workspace, task.task])).slice(0, 24);
  const members: FormalMember[] = rows.map(({ record, path, body, content, visible }) => ({
    record, visible, body, content,
    origin: { revision, namespace: target, path, blob: digest(content || canonical(record)) },
  }));
  // A reader cannot receive bodies in a restricted view. The projected proof
  // references are private candidate references rather than source locators.
  const projection = projectAudience({ target, audience: 'trial', snapshot: revision, namespace: target,
    lineage: target, semanticVersion: task.guide, policy: 'private-candidate', knownAt: '1970-01-01', restricted: !!grant || restricted },
    members, [], new Set([...hidden, ...withheld]));
  const projected = new Map(projection.events.flatMap(event => event.kind === 'member'
    ? [[event.value.member.id, event.value] as const] : []));
  for (const event of projection.events) {
    if (event.kind !== 'rule') continue;
    const { id, accesses, controls, data: { rule } } = event.value;
    const clause = projected.get(id)?.member;
    if (clause?.type !== 'BusinessRule' || rule.stage || !accesses.every(ref => projected.has(ref))) continue;
    for (const subject of [clause.page, controls, ...rule.use ?? []]) {
      if (!subject || (subject !== clause.page && !projected.has(subject))) continue;
      const reasons = issues.get(subject) ?? new Set<keyof typeof trialIssue>();
      reasons.add('stage');
      issues.set(subject, reasons);
    }
  }
  const queryFile = projectionFileQuery(projection);
  const query: typeof queryFile = request => {
    const result = queryFile(request);
    if (result && request.select.kind === 'search') return { ...result,
      events: result.events.filter(row => row.kind === 'member' && row.value.member.type !== 'Evidence') };
    if (!result || request.select.kind !== 'rule' || !request.select.point) return result;
    const point = request.select.point;
    return { ...result, events: result.events.filter(row => row.kind === 'rule' && row.value.stage === point.stage &&
      row.value.controls === point.controls && row.value.event === point.event) };
  };
  const haveRecord = projection.events.some(event => event.kind === 'member' &&
    event.value.member.kind === 'record' && event.value.member.type !== 'Evidence');
  const checkIssues = (ids: string[]) => unique(ids.flatMap(id => [...issues.get(owner(id) ?? id) ?? []]));
  const baselineGaps = [...contents.pending ? [trialIssue.pending] : [],
    ...!grant && contents.uncompiled ? [trialIssue.uncompiled] : []];
  return {
    revision, target, haveRecord, baselineGaps, restricted,
    *projectedMembers(): Generator<ProjectedMember & { context?: RuleContextV2 }, void> {
      const contexts = new Map(projection.events.flatMap(event => event.kind === 'rule' && event.value.accesses.every(id => projected.has(id))
        ? [[event.value.id, event.value.data.context] as const] : []));
      for (const row of projected.values()) {
        if (row.accesses.every(id => projected.has(id))) yield { ...row, context: contexts.get(row.member.id) };
      }
    },
    read(key: Uint8Array, question: string, reportIssue?: (issue: keyof typeof trialIssue) => void): SendV2 {
      const scope = sealScope(key, [target, revision, question, grant?.actor, grant?.scope]);
      return request => {
        const failure = (status: ReadStatus) => readFailure(request, status);
        if (!validRead(request)) return failure('invalid_request');
        if (request.target !== target) return failure('denied');
        if (!(trialReadOps as readonly string[]).includes(request.op) || request.op === 'open' && request.knownAt) {
          return failure('unsupported');
        }
        const selected = request.op === 'open' ? request.requestedSnapshot ?? revision : request.snapshot;
        if (selected !== revision) return failure('version_mismatch');
        try {
          const pager = readCursor(key, request, scope);
          const position = pager.read('cursor' in request ? request.cursor : undefined);
          if (!position) return failure('version_mismatch');
          const index = projectionIndex(projection.view, { withdrawn: [] }, query);
          if (!index.available()) return failure('unavailable');
          const { after } = position;
          const finish = (slice: Slice<object>, refs: string[] = []) => {
            if (slice.stale) return failure('version_mismatch');
            const found = checkIssues(refs);
            for (const issue of found) reportIssue?.(issue);
            const gaps = unique([...position.gaps, ...slice.gaps, ...found.map(issue => trialIssue[issue]),
              ...request.op === 'open' ? [] : baselineGaps]);
            return { providerV: 2, requestId: request.requestId, target, op: request.op, snapshot: revision,
              items: slice.items, status: gaps.length ? 'partial' : slice.items.length ? 'ok' : 'no_match',
              coverage: { scope: request.op, state: slice.next ? 'more' : gaps.length ? 'limited' : 'complete',
                restricted },
              gaps, ...(slice.candidateState ? { candidateState: slice.candidateState } : {}),
              ...(slice.next ? { nextCursor: pager.write(slice.next, gaps) } : {}) };
          };
          switch (request.op) {
            case 'open': return finish({ items: [{ semanticVersion: task.guide, capabilities: [...trialReadOps],
              readableScope: scope }], gaps: [] });
            case 'resolve': {
              const slice = index.resolve(request, after);
              return finish(slice, slice.items.map(row => row.id));
            }
            case 'search': return finish(index.search(request, after));
            case 'neighbors': {
              const slice = index.neighbors(request, after);
              return finish(slice, request.roots.flatMap(root => index.lookup(root)?.id ?? []));
            }
            case 'rulesFor': return finish(index.rulesFor(request, after), [index.lookup(request.controls)?.id ?? '']);
            case 'fetch': {
              const slice = index.fetch(request);
              return finish(slice, slice.items.map(row => row.member.id));
            }
            default: return failure('unsupported');
          }
        } catch (error) {
          return failure(error instanceof ProjectionMismatch ? 'version_mismatch' : 'unavailable');
        }
      };
    },
  };
}
