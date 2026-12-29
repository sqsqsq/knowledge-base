import { candidateView } from '../adapters/providers/candidate.mjs';
import { parsePage, renderRecord } from '../adapters/records/read/codec.mjs';
import { trialStore } from '../adapters/workspace/try-read-store.mjs';
import { mergeProductionCandidates } from '../app/production/coverage.mjs';
import type { History, Observation, SourceVersion, Task } from '../app/production/item.mjs';
import { verifyUseCheckFrame, verifyUseCheckPredecessor } from '../app/production/tasks.mjs';
import { candidateContents, candidateEvidence, candidateViewRevision, type CandidateContents } from '../app/production/try-read-view.mjs';
import { deliveryView, previousDeliveryView } from '../app/production/delivery-view.mjs';
import { acceptedDraftReplacements, precedingDraft, writeDelivery } from '../app/production/delivery-review.mjs';
import { compareDelivery } from '../app/production/use-check-comparison.mjs';
import { workspaceContext, type WorkspaceRuntime } from '../app/production/workspace.mjs';
import { evidenceSource, storedEvidence, type AcceptedReplacement } from '../knowledge/merge.mjs';
import { excerpt } from '../knowledge/reconstruction/evidence.mjs';
import type { EvidenceLocation } from '../knowledge/reconstruction/model.mjs';
import { revisions } from '../knowledge/reconstruction/revisions.mjs';
import type { Rule } from '../knowledge/reconstruction/rules.mjs';
import { wordsOf, type Draft } from '../knowledge/reconstruction/source-distinctions.mjs';
import type { Changes, Page } from '../knowledge/records.mjs';
import type { TrialReaderGrant } from '../ports/try-read.mjs';
import type { UseCheckBinding, UseCheckCapture, UseCheckItem, UseCheckPosition, UseCheckStore, UseCheckSubject, UseCheckTarget } from '../ports/use-check.mjs';
import { maxParseBytes, sourceSnapshot } from '../ports/source.mjs';
import { canonical, canonicalDigest, digest, Problem } from '../shared/values.mjs';

export type AuthorCheckAccess = {
  scope: string; original: boolean; managed?: boolean; actor?: string;
  predecessor?: { task: string; scope: string; questionAuthority?: string; original?: boolean;
    originalItems?: readonly { item: string; scope: string }[] };
  originalItems?: readonly { item: string; scope: string }[];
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

function sameSource(previous: SourceVersion, current: SourceVersion) {
  return current.id === previous.id && current.root === previous.root && current.kind === previous.kind &&
    canonical(current.selection) === canonical(previous.selection) &&
    canonical(current.managed?.scope) === canonical(previous.managed?.scope);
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
  let selectedContents: CandidateContents | undefined;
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
    selectedContents = candidateContents(context, historicalRows, pages, emptyChanges());
    selectedContents.evidence = candidateEvidence(rows);
    selectedContents.contentRevision = canonicalDigest([prepared.key, selectedContents.contentRevision]);
    const selectedMembers = new Set([...selected.added, ...selected.modified].flatMap(({ after }) =>
      (after.claims ?? []).map(clause => after.id + '/' + clause.id)));
    selectedContents.replacements = accepted.filter(pair => selectedMembers.has(pair.after));
    subject = target;
    held = !!(prepared.held?.length || prepared.coverage?.held.length);
  } else if (!ready) {
    const candidate = rows === storedRows && reviewed?.candidate || candidateContents(context, rows, official);
    if (candidate.pages.some(({ record }) => record.type !== 'Evidence' && candidate.changed.has(record.id) &&
        !candidate.blocked.has(record.id))) {
      selectedContents = candidate;
      subject = { kind: 'candidate' };
    }
  }
  const contents = selectedContents ?? candidateContents(context, historicalRows, official, emptyChanges());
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
  const receiptFor = (result: Record<string, unknown>) => typeof result.request === 'string'
    ? context.io.state.write?.read(binding.workspace, task, result.request) : undefined;
  let readable: ReturnType<typeof candidateView> | undefined;
  const readView = () => readable ??= candidateView(contents, disclosure);
  let baselineContents: CandidateContents | undefined, baselineRead: ReturnType<typeof candidateView> | undefined;
  const baseline = () => baselineContents ??= candidateContents(context, historicalRows, official, emptyChanges());
  const beforeView = () => baselineRead ??= candidateView(baseline(), disclosure);
  const snapshot = (from: typeof contents, view = candidateView(from, disclosure)) =>
    deliveryView(from, view.revision, view.projectedMembers(), access.original);

  function preceding(response: Record<string, unknown>) {
    const receipt = receiptFor(response);
    const previous = precedingDraft(rows, response, receipt);
    return { response, receipt, previous, draft: previous && candidateContents(context, previous.before, official) };
  }
  let last: ReturnType<typeof preceding> | undefined;
  const beforeAction = (response: Record<string, unknown>) => last?.response === response ? last : last = preceding(response);

  function previousAuthorRevision(result: Record<string, unknown>) {
    if (subject.kind !== 'candidate' || disclosure || access.items) return;
    const { draft } = beforeAction(result);
    return draft && candidateViewRevision(draft);
  }

  function deliveryItems(response?: Record<string, unknown>): UseCheckItem[] {
    const prepared = subject.kind === 'prepared' && first.prepared;
    if (!prepared && !response) return [];
    if (disclosure || access.items || managed.size) return [{ id: 'delivery-scope', kind: 'task', basis: prepared ? 'prepared' : 'candidate',
      observation: 'incomplete', coverage: 'limited', support: 'unknown', refs: [], summary: '当前披露范围不足以核对交付前后。' }];
    if (prepared) {
      const draft = candidateContents(context, rows, official);
      const held = new Set([...(prepared.held ?? []), ...(prepared.coverage?.held ?? [])]);
      const reversed = draft.replacements.map(pair => ({ before: pair.after, after: pair.before }));
      const actual = snapshot(contents, readView());
      const comparison = compareDelivery(snapshot(draft), actual, 'preparation', reversed, held);
      const changed = new Set(prepared.changes.filter(pin => pin.before !== null).map(pin => pin.id));
      if (!changed.size) return comparison;
      const formal = previousDeliveryView(snapshot(baseline(), beforeView()), baseline(), { changed }, first.task.knowledge.commit);
      return [...comparison, ...compareDelivery(formal, actual, 'formal-preparation', contents.replacements)];
    }
    if (!response) return [];
    const { receipt, previous, draft } = beforeAction(response);
    if (!draft || !previous) return [{ id: 'delivery-previous', kind: 'task', basis: 'candidate', observation: 'unobserved',
      support: 'unknown', refs: [], summary: '本次接纳前的可比修订暂不可核。' }];
    const before = snapshot(draft);
    const after = snapshot(contents, readView());
    const written = receipt && writeDelivery(receipt, previous.before, rows, before, after);
    const formal = official.some(({ record }) => draft.changed.has(record.id)) ? snapshot(baseline(), beforeView()) : undefined;
    const prior = previousDeliveryView(before, draft, contents, first.task.knowledge.commit, formal);
    const replacements = [...acceptedDraftReplacements(previous.entries, before, after), ...written ? written.pairs : [],
      ...contents.replacements.filter(pair => prior.formalMembers.has(pair.before))];
    return [...written ? written.items : [], ...compareDelivery(prior, after, 'revision', replacements)];
  }
  const predecessor = first.task.incremental?.previous;
  function previous<T, Result>(read: (task: Task, rows: Iterable<{ item: string; observation: Observation }>) => T,
      use: (found: T) => Result) {
    if (!predecessor || access.managed && access.predecessor?.task !== predecessor) return undefined;
    try {
      const found = context.io.state.recordedTask(binding.workspace, predecessor, (earlier, observations) => {
        if (!earlier.sources.every(source => first.task.sources.some(current => sameSource(source, current))) ||
            !access.managed && (earlier.convention?.pin || earlier.sources.some(source => source.managed))) return undefined;
        verifyUseCheckPredecessor(context, earlier);
        return read(earlier, observations);
      });
      // Do not open a second database reader while the predecessor transaction holds a shared lock.
      return found === undefined ? undefined : use(found);
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      return undefined;
    }
  }

  // The caller supplies evidence from the actual readback and verifies any current excerpt before use.
  function predecessorEvidence(wanted: ReadonlySet<string>): ReadonlyMap<string, EvidenceLocation> {
    const result = new Map<string, EvidenceLocation>();
    if (!wanted.size || !access.original || access.items || access.managed && (!access.actor || !access.predecessor?.original)) return result;
    const expected = new Map(official.flatMap(({ record }) => record.type === 'Evidence' && wanted.has(record.id) &&
      !privateRecord(record.id) ? [[record.id, record] as const] : []));
    if (!expected.size) return result;
    const candidates = new Map<string, EvidenceLocation>();
    function admit({ id, source, path, lines, version, digest }: EvidenceLocation) {
      if (!version || !digest) return;
      const pin = { id, source, path, lines, version, digest };
      const formal = storedEvidence(pin);
      const record = expected.get(formal.id);
      if (!record || candidates.has(formal.id) || record.source !== formal.source || record.version !== version ||
          record.location !== formal.location || record.digest !== digest) return;
      candidates.set(formal.id, pin);
    }
    previous((earlier, observations) => {
      const allowedItems = new Set([earlier.item, ...(access.predecessor?.originalItems ?? []).map(row => row.item)]);
      for (const { item, observation } of observations) {
        if (access.managed && !allowedItems.has(item) || observation.query) continue;
        admit(observation);
        if (candidates.size === expected.size) break;
      }
      return { earlier };
    }, ({ earlier }) => {
      // A short draft names its places in the submission itself, without a separate registered reading.
      if (!access.managed && candidates.size < expected.size) for (const row of context.io.state.histories(binding.workspace, earlier.task)) {
        for (const { dependencies } of row.submissions) dependencies.forEach(admit);
      }
      if (!candidates.size) return;
      const before = context.io.state.scan(binding.workspace, earlier.task);
      const current = context.io.state.scan(binding.workspace, binding.task);
      const oldSources = new Map(earlier.sources.map(source => [source.id, source]));
      const sourceAccess = new Map<string, boolean>();
      const memberVersions = new Map<string, string | undefined>();
      for (const [id, pin] of candidates) {
        const { source, path, version } = pin;
        const old = oldSources.get(source);
        if (!old || !sources.has(source)) continue;
        try {
          if (!sourceAccess.has(source)) {
            sourceAccess.set(source, false);
            sourceAccess.set(source, context.io.sources.check(old, true));
          }
          if (!sourceAccess.get(source)) continue;
          const key = canonical([source, path]);
          if (!memberVersions.has(key)) {
            const saved = before.member(source, path);
            const present = saved?.key ? current.member(source, path) : undefined;
            const comparable = saved?.key && present?.key && (!old.managed || saved.remote && present.remote);
            memberVersions.set(key, comparable ? old.managed?.revision ?? old.commit ?? saved.key! : undefined);
          }
          if (memberVersions.get(key) !== version) continue;
          result.set(id, pin);
        } catch (error) {
          if (!(error instanceof Problem)) throw error;
        }
      }
    });
    return result;
  }

  /** Formal members this author has already rewritten or withdrawn. Their former wording will not be there after the merge. */
  const edits = () => {
    const work = rows.flatMap(({ submissions }) => revisions(submissions).current ?? []);
    // A rule or a field names what it replaces by the member alone.
    const replaced = work.flatMap(row => row.claims ?? []).flatMap(claim => claim.form === 'rule' ? (claim as Rule).detail.branches :
      claim.form === 'field' ? [claim.detail as { replaces?: string }] : []).flatMap(({ replaces }) => replaces ?? []);
    const named = new Set([...replaced, ...work.flatMap(row => row.recordEdits ?? []).map(({ record, collection, member }) => canonical([record, collection, member]))]);
    return (record: string, collection: string, member: string) => named.has(member) || named.has(canonical([record, collection, member]));
  };

  /** Everything formal knowledge will still say beside this author's own work, conditions, fields and relations included. */
  function formalStatements(): Draft[] {
    if (disclosure || access.items) return [];
    const gone = edits();
    return baseline().pages.flatMap(({ record }) => record.type === 'Evidence' ? [] : (['claims', 'fields', 'links'] as const).flatMap(collection =>
      (record[collection] ?? []).filter(row => !gone(record.id, collection, row.id))
        .map(({ evidence = [], ...row }) => ({ text: wordsOf(row), refs: evidence, about: record.name }))));
  }

  /** Statements in force before this task registered its material: formal ones, and those its predecessor kept. */
  function earlierStatements(): Draft[] {
    if (disclosure || access.items) return [];
    const kept = access.managed ? undefined : previous(earlier => earlier.task, id => context.io.state.histories(binding.workspace, id)
      .flatMap(row => revisions(row.submissions).current?.claims ?? []));
    const names = new Map((kept ?? []).flatMap(claim => claim.form === 'object' ? [[claim.subject, claim.text] as const] : []));
    const gone = edits();
    const statements: Draft[] = [
      ...baseline().pages.flatMap(({ record }) => record.type === 'Evidence' ? [] :
        (record.claims ?? []).flatMap(({ id, text, evidence = [] }) => text && !gone(record.id, 'claims', id) ? [{ text, refs: evidence, about: record.name }] : [])),
      ...(kept ?? []).flatMap(claim => claim.form !== 'object' && claim.form !== 'link' && claim.text ?
        [{ text: claim.text, refs: claim.evidence, about: names.get(claim.subject) }] : [])];
    return [...new Map(statements.map(row => [row.text, row])).values()];
  }

  function preciseOriginal(ref: string, owner?: string) {
    const allowed = new Set(access.originalItems?.map(row => row.item));
    if (access.original) for (const row of rows) {
      if (owner && row.task.item !== owner || access.managed && row.task.item !== first.task.item && !allowed.has(row.task.item)) continue;
      const original = row.observations.find(value => value.id === ref && !value.query && value.version && value.digest);
      const source = original && sources.get(original.source);
      if (original?.version && original.digest && source) return { original, source, item: row.task.item };
    }
    throw new Problem('out_of_scope', '所选线索的普通取证不在当前获准工作项范围内');
  }

  return { context, rows, first, official, contents, store, guard, binding, held, access, disclosure, checkedProofs, preciseOriginal,
    previousAuthorRevision, deliveryItems, predecessorEvidence, earlierStatements, formalStatements,
    predecessorChangedWork: () => !disclosure && access.original && !access.items && !!previous(
      earlier => earlier.task, task => store.priorChangedWork?.({ ...binding, task, scope: access.predecessor?.scope ?? binding.scope })),
    predecessorQuestions: () => {
      if (!predecessor) return { questions: [] };
      if (access.managed && disclosure) return { questions: [], limited: true };
      const found = previous(earlier => earlier, earlier => store.priorQuestions({ ...binding, task: predecessor,
        scope: access.predecessor?.scope ?? binding.scope,
        questionScope: questionScope(earlier, access.predecessor?.questionAuthority) }));
      return found ? { questions: found } : { questions: [], limited: true };
    },
    beforeView,
    readView,
    verify: () => {
      const now = workspaceContext(runtime);
      if (now.current.workspace !== binding.workspace) throw new Problem('out_of_scope', '当前任务范围已变化');
      verifyUseCheckFrame(now, first.task);
    },
  };
}

export type AuthorCheckFrame = ReturnType<typeof authorCheckFrame>;
