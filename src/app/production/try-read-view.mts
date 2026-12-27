import { storedEvidence, type AcceptedReplacement } from '../../knowledge/merge.mjs';
import { owners } from '../../knowledge/ownership.mjs';
import { identities, unversionedRef } from '../../knowledge/projection/formal-identity.mjs';
import { recordBody } from '../../knowledge/projection/pages.mjs';
import type { Changes, Page, RecordPage } from '../../knowledge/records.mjs';
import type { Candidate } from '../../knowledge/revisions.mjs';
import { sourceSnapshot } from '../../ports/source.mjs';
import type { TrialReaderGrant } from '../../ports/try-read.mjs';
import { canonical, canonicalDigest, Problem } from '../../shared/values.mjs';
import { mergeProductionCandidates, overlayCandidates } from './coverage.mjs';
import { localReading, type History } from './item.mjs';
import type { Context } from './tasks.mjs';

export const trialIssue = {
  pending: '候选仍有未决项',
  conflict: '候选存在未裁决的竞争或冲突',
  uncompiled: '当前没有可读的候选记录',
  stage: '部分条款的作用阶段未登记',
  body: '部分前版的自定义正文需要与候选结构分别核对',
};
type Issue = keyof typeof trialIssue;
type Block = NonNullable<Changes['blocked']>[number];

function recordPositions(record: RecordPage) {
  const { claims, fields, links, scenarios, premises, states, evidence: _proofs, ...recordData } = record;
  const entries = [...claims ?? [], ...fields ?? [], ...links ?? [], ...scenarios ?? [], ...premises ?? [], ...states ?? []];
  return new Map([['', canonical(recordData)], ...entries.map(row => [row.id, canonical(row)] as const)]);
}

function positionsBetween(left: RecordPage | undefined, right: RecordPage | undefined) {
  if (!left || !right) return left || right ? [''] : [];
  const old = recordPositions(left);
  const next = recordPositions(right);
  const changed = [...new Set([...old.keys(), ...next.keys()])].filter(key => old.get(key) !== next.get(key));
  if (!changed.length && canonical(left.evidence) !== canonical(right.evidence)) return [''];
  return changed;
}

function unresolvedCompetition(context: Context, rows: History[], prior: Page[]) {
  const conflicts: Block[] = [];
  for (const [index, row] of rows.entries()) {
    if (!row.submissions.some(submission => submission.revision === null)) continue;
    const accepted = row.submissions.filter(submission => submission.revision !== null);
    function records(submissions: History['submissions']) {
      const lineage = rows.map((entry, at) => at === index ? { ...entry, submissions } : entry);
      const changes = mergeProductionCandidates(lineage, prior, context.ports);
      return new Map(overlayCandidates(prior, changes).filter(page => page.record.type !== 'Evidence')
        .map(page => [page.record.id, page.record]));
    }
    let latest: ReturnType<typeof records> | undefined;
    for (const [offset, branch] of row.submissions.entries()) {
      if (branch.revision !== null) continue;
      const proposal = JSON.parse(branch.raw) as Candidate;
      const prefix = row.submissions.slice(0, offset).filter(submission => submission.revision !== null);
      const ancestor = prefix.filter(submission => submission.revision! <= proposal.revision);
      const proposed = records([...ancestor, { ...branch, revision: proposal.revision + 1 }]);
      const original = records(ancestor);
      const incumbent = ancestor.length === prefix.length ? original : records(prefix);
      const now = prefix.length === accepted.length ? incumbent : (latest ??= records(accepted));
      for (const id of new Set([...original.keys(), ...proposed.keys()])) {
        const base = original.get(id);
        const proposal = proposed.get(id);
        const intent = positionsBetween(base, proposal);
        if (!intent.length) continue;
        const added = !base && proposal ? recordPositions(proposal) : undefined;
        const different = positionsBetween(incumbent.get(id), proposal);
        const fixed = positionsBetween(incumbent.get(id), now.get(id));
        for (const member of different) {
          if (member && (added ? !added.has(member) : !intent.includes('') && !intent.includes(member))) continue;
          if (fixed.includes('') || (member ? fixed.includes(member) : fixed.length &&
              intent.every(part => part && fixed.includes(part)))) continue;
          conflicts.push({ record: id, ...(member ? { member } : {}), reason: 'conflict' });
        }
      }
    }
  }
  return conflicts;
}

export function candidateEvidence(rows: History[]) {
  const all = [...(rows[0]?.task.scan?.locations ?? []), ...rows.flatMap(row => row.observations),
    ...localReading(rows).locations];
  return new Map(all.filter(row => row.digest && row.version).map(row => [storedEvidence(row).id, row]));
}

export function candidateContents(context: Context, rows: History[], previous?: Page[], merged?: Changes) {
  const task = rows[0]!.task;
  const prior = previous ?? context.io.knowledge.pages(task.knowledge);
  const replacements: AcceptedReplacement[] = [];
  const changes = merged ?? mergeProductionCandidates(rows, prior, context.ports, pair => replacements.push(pair));
  const pages = overlayCandidates(prior, changes).sort((left, right) => left.record.id.localeCompare(right.record.id));
  const byId = new Map(pages.map(page => [page.record.id, page.record]));
  const byMember = new Map<string, string>();
  const parts = new Map<string, string>();
  for (const { record } of pages) {
    for (const identity of identities(record, '')) {
      byMember.set(identity.id, record.id);
      if (identity.kind !== 'record') parts.set(record.id + ':' + identity.id.split('/').at(-1), identity.id);
    }
    for (const part of [...record.claims ?? [], ...record.fields ?? [], ...(record.unknown ?? []).filter(row =>
      typeof row !== 'string')]) {
      if (!byMember.has(part.id)) byMember.set(part.id, record.id);
    }
  }
  const byRef = owners([...byId.values()]);
  const owner = (ref: string) => byMember.get(ref) ?? byMember.get(unversionedRef(ref)) ?? byRef(ref);
  const partIn = (id: string, member: string) => parts.get(id + ':' + member.split('/').at(-1));
  const blocked = new Set<string>();
  const withheld = new Set<string>();
  const affected = new Map<string, { from: string; issue: Issue }[]>();
  function note(id: string, issue: Issue, from = id) {
    const reasons = affected.get(id) ?? [];
    reasons.push({ from, issue });
    affected.set(id, reasons);
  }
  function hold(id: string, reason: 'pending' | 'conflict', member?: string) {
    const part = member && partIn(id, member);
    if (part) withheld.add(part);
    else blocked.add(id);
    note(id, reason);
    const record = byId.get(id);
    if (!record) return;
    if (record.controls) note(record.controls, reason, id);
    for (const use of [record.applies_to ?? []].flat()) note(use, reason, id);
  }
  for (const row of changes.blocked ?? []) hold(row.record, row.reason, row.member);
  for (const conflict of changes.conflicts) {
    if (!conflict || typeof conflict !== 'object') continue;
    const row = conflict as { id?: unknown; kind?: string; before?: { id?: unknown }; after?: { id?: unknown } };
    const alternatives = row.kind === 'local_identity' ? [row.before, row.after] : [row.before?.id, row.after?.id];
    for (const ref of [row.id, ...alternatives]) {
      if (typeof ref !== 'string') continue;
      const id = owner(ref);
      if (!id || blocked.has(id)) continue;
      const part = partIn(id, ref);
      if (part && withheld.has(part)) continue;
      hold(id, 'conflict', id === ref ? undefined : ref);
    }
  }
  const competing = unresolvedCompetition(context, rows, prior);
  for (const { record, member, reason } of competing) {
    if (member && !partIn(record, member)) note(record, reason);
    else hold(record, reason, member);
  }
  const changed = new Set([...changes.added, ...changes.modified].map(row => row.id));
  const old = new Map(prior.map(page => [page.record.id, page]));
  for (const page of pages) {
    const before = old.get(page.record.id);
    if (changed.has(page.record.id) && before?.body?.trim() && before.body.trim() !== recordBody(before.record).trim()) {
      note(page.record.id, 'body');
    }
  }
  const evidence = candidateEvidence(rows);
  const pending = !!(changes.pending.length || changes.unknown.length || changes.decisions.length || changes.conflicts.length ||
    competing.length);
  const hasCandidate = pages.some(({ record }) => record.type !== 'Evidence' && changed.has(record.id));
  const uncompiled = !hasCandidate && !prior.some(({ record }) => record.type !== 'Evidence');
  const binding = [task.workspace, task.task, task.version, task.guide, task.knowledge,
    task.convention, task.sources.map(source => [source.id, sourceSnapshot(source), source.selection, source.managed?.scope])];
  const contentRevision = canonicalDigest(['candidate-content', binding, pages.map(page =>
    [page.path, page.record, changed.has(page.record.id) ? undefined : page.body]),
    changes.pending.slice().sort(), changes.unknown.slice().sort(), [...blocked].sort(), [...withheld].sort(), pending]);
  return { task, pages, changed, blocked, withheld, affected, evidence, byId, owner, pending, uncompiled, contentRevision,
    replacements: replacements.filter(({ after }) => {
      const record = byId.get(owner(after) ?? '');
      return !!record && !blocked.has(record.id) && !withheld.has(after) &&
        record.claims?.some(clause => record.id + '/' + clause.id === after);
    }),
    submissions: rows.flatMap(row => row.submissions) };
}

export type CandidateContents = ReturnType<typeof candidateContents>;

export function candidateViewRevision(contents: CandidateContents, grant?: TrialReaderGrant, visible?: Set<string>, hidden?: Set<string>) {
  return canonicalDigest(['candidate-view', contents.contentRevision, grant?.actor, grant?.scope,
    visible ? [...visible] : contents.pages.filter(page => !contents.blocked.has(page.record.id)).map(page => page.record.id),
    [...new Set([...contents.withheld, ...hidden ?? []])].sort()]);
}

export function requireTrialTarget({ task }: History) {
  if (!task.knowledge.id || !task.knowledge.root || !task.knowledge.ref ||
      !['empty', 'resolved'].includes(task.knowledge.status)) {
    throw new Problem('unavailable', '需要登记固定的知识基线');
  }
}
