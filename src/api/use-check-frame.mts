import { candidateView } from '../adapters/providers/candidate.mjs';
import { parsePage, renderRecord } from '../adapters/records/read/codec.mjs';
import { trialStore } from '../adapters/workspace/try-read-store.mjs';
import { mergeProductionCandidates } from '../app/production/coverage.mjs';
import type { History, SourceVersion, Task } from '../app/production/item.mjs';
import { verifyUseCheckFrame, verifyUseCheckPredecessor } from '../app/production/tasks.mjs';
import { candidateContents, candidateEvidence, candidateViewRevision } from '../app/production/try-read-view.mjs';
import { workspaceContext, type WorkspaceRuntime } from '../app/production/workspace.mjs';
import { advance } from '../app/production/item.mjs';
import { evidenceSource, type AcceptedReplacement } from '../knowledge/merge.mjs';
import { excerpt } from '../knowledge/reconstruction/evidence.mjs';
import type { EvidenceLocation } from '../knowledge/reconstruction/model.mjs';
import type { Changes, Page } from '../knowledge/records.mjs';
import type { TrialReaderGrant } from '../ports/try-read.mjs';
import type { UseCheckBinding, UseCheckCapture, UseCheckPosition, UseCheckStore, UseCheckSubject, UseCheckTarget } from '../ports/use-check.mjs';
import { maxParseBytes, sourceSnapshot } from '../ports/source.mjs';
import { canonical, canonicalDigest, digest, Problem } from '../shared/values.mjs';

export type AuthorCheckAccess = {
  scope: string; original: boolean; managed?: boolean; actor?: string;
  predecessor?: { task: string; scope: string; questionAuthority?: string };
  items?: readonly string[];
  trialScope?: string;
  questionAuthority?: string;
};
type PreparedCapture = Extract<UseCheckCapture, { kind: 'prepared' }>;
type ReviewedCapture = Extract<UseCheckCapture, { kind: 'reviewed' }>;
const emptyChanges = (): Changes => ({ added: [], modified: [], unchanged: [], excluded: [],
  pending: [], unknown: [], decisions: [], affected: [], retest: [], conflicts: [], deviations: [] });

function questionScope(task: Task, authority?: string) {
  return authority && canonicalDigest([authority, task.sources.map(source =>
    [source.id, source.kind, source.root, source.selection, source.managed?.scope]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))]);
}

export function authorCheckRows(runtime: WorkspaceRuntime, task: string) {
  const context = workspaceContext(runtime);
  const rows = context.io.state.histories(context.current.workspace, task, undefined, true);
  const first = rows[0];
  if (!first) throw new Problem('out_of_scope', '当前任务不可用');
  if (!first.task.scan && context.io.state.scan(first.task.workspace, task).pending()) {
    throw new Problem('stale_input', '来源清点尚未完成，请用 resume 接续');
  }
  return { context, rows, first };
}

export const unavailableCheck = (reason: 'denied' | 'stale_input' | 'unavailable') =>
  ({ v: 'kb.use-check/1' as const, stop: reason === 'stale_input' ? 'stale_input' as const : 'limited' as const,
    coverage: reason === 'denied' ? 'denied' as const : reason === 'stale_input' ? 'wrong_version' as const : 'unknown' as const,
    more: false });

function permittedRows(rows: History[], access: AuthorCheckAccess) {
  if (!access.items) return rows;
  const admitted = new Set(access.items);
  const visible = rows.filter(row => admitted.has(row.task.item));
  if (visible[0] !== rows[0]) throw new Problem('out_of_scope', '当前任务不可用');
  const scan = rows[0]!.task.scan;
  if (!scan) return visible;
  const items = scan.items.filter(item => admitted.has(item.item));
  const proofs = new Set([...items.flatMap(item => item.evidence), ...visible.flatMap(row => row.observations.map(proof => proof.id))]);
  const included = new Set(items.flatMap(item => item.rows));
  const locations = scan.locations.filter(row => proofs.has(row.id));
  const paths = new Set(locations.map(row => canonical([row.source, row.path])));
  const scoped = { ...scan, items, locations,
    inventory: scan.inventory.filter(row => included.has(row.id)),
    facts: scan.facts.filter(row => row.evidence.length > 0 && row.evidence.every(id => proofs.has(id))),
    ranges: scan.ranges.filter(row => paths.has(canonical([row.source, row.path]))),
    localObservations: scan.localObservations?.filter(row => row.evidence.length > 0 && row.evidence.every(id => proofs.has(id))),
  };
  return visible.map(row => ({ ...row, task: { ...row.task, scan: scoped } }));
}

function preparationPages(official: Page[], selected: Changes) {
  const originals = new Map(official.map(page => [page.record.id, page]));
  for (const change of [...selected.added, ...selected.modified]) {
    const page = parsePage(change.path, renderRecord(change.after, originals.get(change.id)));
    if (!page) throw new Problem('unavailable', '拟采用记录暂不可读取');
    originals.set(change.id, page);
  }
  return [...originals.values()];
}

export function authorCheckFrame(base: string, runtime: WorkspaceRuntime, task: string,
    access: AuthorCheckAccess, target?: UseCheckTarget, captured?: PreparedCapture, ready = false, reviewed?: ReviewedCapture) {
  const store: UseCheckStore = trialStore(base).useChecks;
  const current = workspaceContext(runtime);
  const preparedKey = target?.kind === 'prepared' ? target.key : undefined;
  const guard = store.capture(current.current.workspace, task, preparedKey);
  if (reviewed && !reviewed.candidate) throw new Problem('stale_input', '本次评审的使用复核范围尚不可核');
  const { context, rows: storedRows } = reviewed ? { context: current, rows: reviewed.rows } : authorCheckRows(runtime, task);
  const rows = permittedRows(storedRows, access);
  const first = rows[0]!;
  if (!access.managed && (first.task.convention?.pin || first.task.sources.some(row => row.managed))) {
    throw new Problem('out_of_scope', '此任务须通过受管工作区核对');
  }
  verifyUseCheckFrame(context, first.task);
  const official = captured?.official ?? reviewed?.official ?? context.io.knowledge.pages(first.task.knowledge);
  const historicalRows: History[] = rows.map(row => ({ ...row, submissions: [] }));
  let subject: UseCheckSubject = { kind: 'baseline' };
  let contents;
  let held = false;
  if (target?.kind === 'prepared') {
    const prepared = first.prepared;
    if (prepared?.key !== target.key || prepared.target !== first.task.knowledge.id ||
        prepared.ref !== first.task.knowledge.ref || prepared.base !== (first.task.knowledge.commit ?? null)) {
      throw new Problem('stale_input', '原准备组合已不可用');
    }
    const accepted: AcceptedReplacement[] = [...captured?.replacements ?? []];
    const changes = captured?.key === prepared.key ? captured.eligible : (() => {
      const merged = mergeProductionCandidates(rows, official, context.ports, pair => accepted.push(pair));
      return [...merged.added, ...merged.modified];
    })();
    const available = new Map(changes.map(row => [row.id, row]));
    const selected = emptyChanges();
    for (const pin of prepared.changes) {
      const record = available.get(pin.id);
      if (!record || record.path !== pin.path || canonicalDigest(record.after) !== pin.after ||
          (record.before ? canonicalDigest(record.before) : null) !== pin.before) {
        throw new Problem('stale_input', '原准备组合的记录已变化');
      }
      (record.before ? selected.modified : selected.added).push(record);
    }
    const pages = preparationPages(official, selected);
    if (captured && canonical(pages.map(page => page.record)) !== canonical(captured.records)) {
      const byId = new Map(captured.records.map(row => [row.id, canonical(row)]));
      if (byId.size !== pages.length || pages.some(page => byId.get(page.record.id) !== canonical(page.record))) {
        throw new Problem('stale_input', '准备选择与保存内容不一致');
      }
    }
    contents = candidateContents(context, historicalRows, pages, emptyChanges());
    contents.evidence = candidateEvidence(rows);
    contents.contentRevision = canonicalDigest([prepared.key, contents.contentRevision]);
    const selectedMembers = new Set([...selected.added, ...selected.modified].flatMap(({ after }) =>
      (after.claims ?? []).map(clause => after.id + '/' + clause.id)));
    contents.replacements = accepted.filter(pair => selectedMembers.has(pair.after));
    subject = target;
    held = !!(prepared.held?.length || prepared.coverage?.held.length);
  } else if (!ready) {
    const candidate = rows === storedRows && reviewed?.candidate || candidateContents(context, rows, official);
    if (candidate.pages.some(({ record }) => record.type !== 'Evidence' && candidate.changed.has(record.id) &&
        !candidate.blocked.has(record.id))) {
      contents = candidate;
      subject = { kind: 'candidate' };
    }
  }
  contents ??= candidateContents(context, historicalRows, official, emptyChanges());
  const managed = new Set(first.task.sources.filter(source => source.managed).map(source => source.id));
  const managedProofs = new Set([...managed].map(evidenceSource));
  const sources = new Map(first.task.sources.map(source => [source.id, source]));
  const hiddenProofs = new Set<string>();
  const checkedProofs: UseCheckPosition[] = [];
  const members = new Map<string, { fixed: SourceVersion; proofs: { id: string; original: EvidenceLocation }[] }>();
  for (const { record } of contents.pages) {
    if (record.type !== 'Evidence') continue;
    const original = contents.evidence.get(record.id);
    const fixed = original && sources.get(original.source);
    if (!fixed?.managed && !managedProofs.has(record.source ?? '') && !managed.has(record.source ?? '')) continue;
    hiddenProofs.add(record.id);
    if (!access.original || !original?.digest || !fixed?.managed || original.version !== fixed.managed.revision ||
        !fixed.members?.[original.path]) continue;
    const pin = canonical([fixed.id, original.path, fixed.managed, fixed.members[original.path]]);
    const entry = members.get(pin) ?? { fixed, proofs: [] };
    entry.proofs.push({ id: record.id, original });
    members.set(pin, entry);
  }
  for (const { fixed, proofs } of members.values()) {
    const { path } = proofs[0]!.original;
    const descriptor = fixed.members![path]!;
    const representative = proofs.find(proof => proof.original.lines)?.original ?? proofs[0]!.original;
    const lines = descriptor.bytes > maxParseBytes ? representative.lines : undefined;
    try {
      // managedRead rechecks the member grant, version and whole-file digest even for a line request.
      const { content, observation } = context.io.sources.read(task, fixed, path, lines);
      if (content === undefined || !observation.digest || observation.version !== representative.version ||
          lines && observation.digest !== representative.digest) continue;
      for (const { id, original } of proofs) {
        if (!lines && digest(excerpt(content, original.lines)) !== original.digest) continue;
        hiddenProofs.delete(id);
      }
      checkedProofs.push({ ...representative, snapshot: sourceSnapshot(fixed) });
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
    }
  }
  // Whole pages carrying official material need a full review scope. A scoped author
  // can still read the newly built, authorized records and their actual dependencies.
  const officialIds = access.items && new Set(official.map(page => page.record.id));
  const privateRecord = (id: string) => hiddenProofs.has(id) || !!officialIds?.has(id);
  const disclosure: TrialReaderGrant | undefined = hiddenProofs.size || access.items ?
    { actor: access.scope, scope: access.scope, disclose: entry => !privateRecord(entry.record) } : undefined;
  const revision = disclosure ? candidateViewRevision(contents, disclosure,
    new Set(contents.pages.map(page => page.record.id).filter(id => !contents.blocked.has(id) && !privateRecord(id))))
    : candidateViewRevision(contents);
  const binding: UseCheckBinding = { workspace: first.task.workspace, task, scope: access.scope, revision, subject,
    questionScope: disclosure ? undefined : questionScope(first.task, access.questionAuthority) };
  function previousAuthorRevision(result: Record<string, unknown>) {
    if (subject.kind !== 'candidate' || disclosure || access.items) return;
    const previous = new Map<string, { before: number; after: number }>();
    if (typeof result.revision === 'number' && typeof result.item === 'string') {
      previous.set(result.item, { before: result.revision - 1, after: result.revision });
    } else if (typeof result.request === 'string') {
      const receipt = context.io.state.write?.read(binding.workspace, task, result.request);
      for (const group of receipt?.groups ?? []) for (const step of group.steps) {
        const prior = previous.get(step.item);
        previous.set(step.item, { before: prior?.before ?? step.revision - 1, after: step.revision });
      }
    }
    if (!previous.size || [...previous].some(([item, bound]) => {
      const row = rows.find(history => history.task.item === item);
      return !row || advance(row).next.revision !== bound.after;
    })) return;
    const preceding = rows.map(row => {
      const bound = previous.get(row.task.item);
      return bound ? { ...row, submissions: row.submissions.filter(entry => entry.revision === null || entry.revision <= bound.before) } : row;
    });
    return candidateViewRevision(candidateContents(context, preceding, official));
  }
  return { context, rows, first, official, contents, store, guard, binding, held, access, disclosure, checkedProofs,
    previousAuthorRevision,
    predecessorQuestions: () => {
      const predecessor = first.task.incremental?.previous;
      if (!predecessor) return { questions: [] };
      if (access.managed && (disclosure || access.predecessor?.task !== predecessor)) return { questions: [], limited: true };
      try {
        const earlier = authorCheckRows(runtime, predecessor);
        const sameSources = earlier.first.task.sources.every(source => first.task.sources.some(current =>
          current.id === source.id && current.root === source.root && current.kind === source.kind &&
          canonical(current.selection) === canonical(source.selection) &&
          canonical(current.managed?.scope) === canonical(source.managed?.scope)));
        if (!sameSources || !access.managed && (earlier.first.task.convention?.pin ||
            earlier.first.task.sources.some(source => source.managed))) return { questions: [], limited: true };
        verifyUseCheckPredecessor(earlier.context, earlier.first.task);
        return { questions: store.priorQuestions({ ...binding, task: predecessor, scope: access.predecessor?.scope ?? binding.scope,
          questionScope: questionScope(earlier.first.task, access.predecessor?.questionAuthority) }) };
      } catch (error) {
        if (!(error instanceof Problem)) throw error;
        return { questions: [], limited: true };
      }
    },
    beforeView: () => candidateView(candidateContents(context, historicalRows, official, emptyChanges()), disclosure),
    readView: () => candidateView(contents, disclosure),
    verify: () => {
      const now = workspaceContext(runtime);
      if (now.current.workspace !== binding.workspace) throw new Problem('out_of_scope', '当前任务范围已变化');
      verifyUseCheckFrame(now, first.task);
    },
  };
}

export type AuthorCheckFrame = ReturnType<typeof authorCheckFrame>;
