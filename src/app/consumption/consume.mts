import { advance, classifyStep, type Action, type Obligation, type Reply } from '../../investigation/advance.mjs';
import { canonical, digest } from '../../shared/values.mjs';
import { eventDateFormat, knownAtFormat, validKnownAt } from '../../shared/reading-time.mjs';
import { supportGroups } from '../../knowledge/model/result-support.mjs';
import { active, date, normalizeEffect, unique } from '../../knowledge/model/semantics.mjs';
import { text } from './legacy/consume-contract.mjs';
import { authorizedScopeGap, type ReadV2 } from '../../ports/reading.mjs';
import { assessment, consequences, meaning, questionKey, questionPrompt, rowFor, scopeFor } from './assessment.mjs';
import { verifyArtifact } from './artifact.mjs';
import { traceHandoff } from './handoff-trace.mjs';
import { consumeV2, validV2, type ConsumeRegistrationV2, type ConsumeRequestV2, type ConsumeResponseV2, type SearchSummary, type SuiteBinding } from './contract.mjs';
import { enterDomain } from './domain-starts.mjs';
import type { ReadDomain } from '../../ports/domain.mjs';
import { readFindings, type Findings } from './reading.mjs';

type BindingPort = (target: string, task: string) => SuiteBinding | undefined;
const fingerprint = (value: unknown) => digest(canonical(value ?? null));
const byValue = (list: unknown[]) => list.map(canonical).sort();
const resultId = (clause: string, slot: string) => 'result:' + fingerprint([clause, slot]);
const searchLimits: Partial<Record<SearchSummary['action'], string>> = {
  retry: '本次检索没有取得有效应答，未命中不能说明知识中没有相关内容',
  resolve: '本次检索没有返回完整候选，可能还有相关内容未列出',
  rebind: '检索结果不属于本次固定的知识版本，未采用。已指明的成员仍按原版本核实',
};
const searchSteps: Partial<Record<SearchSummary['action'], string>> = {
  retry: '在同一版本重试检索，或用已知的正式引用直接取证',
  rebind: '重新打开原请求的知识版本后再检索，保留已核实的引用',
  refine: '换用业务对象、入口或上下游的说法再检索，也可从已核实的引用反查关系',
  resolve: '本次检索结果不完整，用已知的正式引用或关系继续取证',
  stop: '检索仍未恢复，先按已核实的内容回答，并保留未查清的范围',
};
const stableRef = (ref: string) => ref.slice(ref.indexOf('/') + 1).replace(/@\d+$/, '');

export function consume(input: unknown, read?: ReadV2, bind?: BindingPort, domain?: ReadDomain): ConsumeResponseV2 {
  const q = input as ConsumeRequestV2;
  const response: ConsumeResponseV2 = {
    v: consumeV2, op: text(q?.op) ? q.op : null, requestId: text(q?.requestId) ? q.requestId : null,
    target: text(q?.target) ? q.target : null, status: 'invalid_request', snapshot: null, findings: [], gaps: [], next: null,
  };
  if (!validV2(q)) {
    if (q?.knownAt !== undefined && !validKnownAt(q.knownAt)) response.gaps.push(knownAtFormat);
    if (q?.eventAt !== undefined && !date(q.eventAt)) response.gaps.push(eventDateFormat);
    return response;
  }
  if (!read || q.domainStarts && !domain) { response.status = 'unsupported'; return response; }
  try {
    const binding = q.task && bind ? bind(q.target, q.task) : undefined;
    if (q.task && binding?.task !== q.task) { response.status = 'denied'; return response; }
    const original = binding?.registration;
    if (original && original.knowledge.target !== q.target) { response.status = 'denied'; return response; }
    const checked = { ...q, changes: binding?.changes ?? q.changes };
    const currentRead = { ...checked, scope: [...checked.scope, ...binding?.scope ?? original?.scope ?? []] };
    const originalRefs = original?.rules.map(rule => q.op === 'receive' ? stableRef(rule.ref) : rule.ref);
    const local = readFindings(q.op === 'receive' ? { ...currentRead, snapshot: undefined } : currentRead, read, response, original?.knowledge, originalRefs,
      q.domainStarts && (snapshot => enterDomain(q, snapshot, domain!)));
    if (!local) return response;
    if (q.op === 'receive' && q.snapshot && q.snapshot !== local.snapshot && q.snapshot !== original?.knowledge.snapshot) {
      response.status = 'version_mismatch';
      return response;
    }
    let before: Findings | undefined;
    if (q.op === 'receive' && original) {
      if (original.knowledge.snapshot === local.snapshot) before = local;
      else {
        const old = { ...response };
        before = readFindings({ ...checked, snapshot: original.knowledge.snapshot, changes: original.changes,
          scope: original.scope }, read, old, original.knowledge, original.rules.map(rule => rule.ref));
      }
    }
    const scope = scopeFor(checked, local, binding);
    const registration: ConsumeRegistrationV2 = { knowledge: { target: q.target, snapshot: local.snapshot, ...local.confirmed }, scope,
      changes: checked.changes, rules: local.rules.map(rowFor), items: [] };
    const judgments = assessment(local, scope, q.values, q.eventAt ?? binding?.at, binding?.points);
    const gaps = new Set(local.gaps);
    // A failed or withheld search cannot show that a fact found earlier has disappeared.
    // With nothing named beforehand, an incomplete search also leaves the range of an explanation open.
    const undiscovered = local.search.action === 'retry' || local.search.action === 'rebind' ||
      !!q.purpose && !q.changes.length && !q.scope.length && local.search.candidateState === 'limited';
    if (undiscovered) gaps.add(searchLimits[local.search.action]!);
    for (const note of local.notes) gaps.add(note);
    if (local.restricted) gaps.add(authorizedScopeGap);
    if (!q.purpose && !checked.changes.length) gaps.add('尚未核对实际改动');
    if (!q.purpose && scope.some(row => row.state === '待定')) gaps.add('尚有用途待原任务选择');
    if (judgments.some(group => group.findings.some(row => row.state === 'unknown' ||
        row.state === 'hit' && row.pendingSlots))) gaps.add('部分结果的前提或有效依据待核实');
    if (judgments.some(group => group.disputes.length || group.cycles.length || group.undecided.length)) {
      gaps.add('有效要求或优先决定之间仍有分歧');
    }
    let artifact: ReturnType<typeof verifyArtifact> | undefined;
    let trace: ReturnType<typeof traceHandoff>;
    if (q.op !== 'prepare') {
      artifact = verifyArtifact(checked, local, scope, registration, binding, before);
      if (artifact.wrongVersion) { response.status = 'version_mismatch'; return response; }
      response.check = artifact.check;
      if (q.op === 'receive' && binding && (binding.readActual || artifact.natural)) {
        trace = traceHandoff(checked, local, before, scope, registration, binding, artifact);
        if (trace) {
          response.check.handoff = trace;
          if (trace.stages.some(stage => stage.state === 'unobserved' || stage.state === 'limited') ||
              trace.firstDifferences.some(issue => !issue.recovered)) {
            gaps.add('原任务交接链仍有待核实的实物或差异');
          }
          for (const issue of trace.firstDifferences) if (!issue.recovered) {
            artifact.check.reopen.push({ where: issue.where, why: issue.reason });
          }
          if (artifact.check.reopen.length) artifact.check.usable = false;
        }
      }
    }
    const item = fingerprint([q.target, q.task ?? null, q.op, q.stage]);
    const authority = fingerprint([local.auth, binding?.readerScope]);
    const revisionInput = fingerprint([q.target, q.task, q.goal, q.op, q.stage, local.snapshot, authority,
      local.semantics, q.knownAt, q.eventAt, q.values, byValue(scope), byValue(checked.changes),
      local.queries.map(query => [query.id, query.coverage, query.value, byValue(query.members)]).sort(),
      q.actual && [q.actual.revision, q.actual.purpose, digest(q.actual.content),
        ...(q.actual.attachments?.length ? [byValue(q.actual.attachments.map(({ id, where, revision, digest: checksum,
          coverage, contentDigest, content }) => [id, where, revision, checksum, coverage, contentDigest,
            content === undefined ? undefined : digest(content)]))] : [])], binding?.at, binding?.decisions,
      binding?.formal, binding?.points, trace]);
    const prior = binding?.checkpoint?.step.item === item ? binding.checkpoint : undefined;
    const step = { item, input: revisionInput, revision: (prior?.step.revision ?? 0) +
      (prior && prior.step.input !== revisionInput ? 1 : 0) };
    const actions: Action[] = [];
    const question = q.op === 'prepare' ? questionKey(local, checked, scope, binding) : undefined;
    if (question) actions.push({ id: 'choose-use', item, kind: 'question', equivalence: question,
      resolved: !scope.some(row => row.state === '待定'),
      reason: questionPrompt(local, scope) });
    if (artifact?.check.review.length) {
      actions.push({ id: 'reread', item, kind: 'review', equivalence: revisionInput,
        reason: '独立复读实际内容，绑定实物修订、核对值、位置与反例' });
    }
    if (q.op === 'receive') actions.push({ id: 'receipt', item, kind: 'receive',
      equivalence: revisionInput, resolved: !!artifact?.check.observed, reason: '请原应用核实实收副本、位置与内容核对值' });
    if ([...gaps].some(gap => gap !== '尚有用途待原任务选择') || artifact && !artifact.check.usable) {
      if (local.search.action === 'retry' && prior?.step.input === revisionInput) local.search.action = 'stop';
      actions.push({ id: 'investigate', item, kind: 'agent', equivalence: revisionInput,
        reason: [searchSteps[local.search.action], '继续核实当前缺口，从返回的证据与实际位置对照反例'].filter(Boolean).join('。') });
    }
    const suggest = q.suggestion;
    const suggested = suggest && suggest.evidence.every(ref => local.evidence.has(ref)) ?
      { item: suggest.item, input: suggest.input, revision: suggest.revision, action: suggest.action,
        kind: 'suggestion' as const, value: fingerprint([suggest.text, unique(suggest.evidence)]) } : undefined;
    const receipt = artifact?.check.observed;
    const trusted: Reply[] = (binding?.replies ?? []).filter(reply =>
      reply.kind !== 'received' || !!receipt && reply.value === (receipt.assemblyDigest ?? receipt.digest));
    const obligations: Obligation[] = local.rules.flatMap(row => {
      const id = row.rule.id;
      const results = Object.keys(normalizeEffect(row.rule.effect, !row.rule.structured) ?? {})
        .map((slot): Obligation => {
          const assessments = judgments.flatMap(group => {
            const finding = group.findings.find(item => item.rule.id === id);
            if (!finding) return [];
            const covered = group.covered.some(value => value.id === id && value.slot === slot);
            const blocked = group.undecided.some(pair => pair.ids.includes(id) && pair.slots.includes(slot));
            const decided = group.values.some(value => value.id === id && value.slot === slot) || covered;
            const pending = Object.hasOwn(finding.pendingSlots ?? {}, slot) ? finding.pendingSlots![slot] : undefined;
            const support = finding.state === 'hit' && !blocked && !pending &&
              (row.rule.kind !== 'requirement' || decided);
            return [{ use: group.use, coverage: group.coverage, state: finding.state, missing: finding.missing,
              pending, support, covered, blocked }];
          });
          const conflict = judgments.some(group => group.disputes.some(pair => pair.ids.includes(id) && pair.slots.includes(slot)) ||
            group.cycles.some(cycle => cycle.ids.includes(id) && cycle.slot === slot));
          const proof = row.rule.support && supportGroups(row.rule.support, slot);
          const refs = proof ? [...proof.shared.flat(), ...proof.local.flat()] : row.rule.evidence;
          return { id: resultId(row.member.id, slot), claim: fingerprint([meaning(row, local, slot), byValue(assessments)]),
            outcome: conflict ? 'conflict' : assessments.some(row => row.support) ? 'supported' :
              assessments.length && assessments.every(row => row.state === 'excluded') ? 'excluded' : 'unknown',
            evidence: unique(refs.flatMap(ref => local.evidence.get(ref)?.member.id ?? [])),
            queries: row.searches.map(id => ({ id })),
          };
        });
      const dispositions = judgments.flatMap(group => group.findings.filter(result => result.rule.id === id)
        .map(({ rule: _, ...finding }) => ({ use: group.use, ...finding, coverage: group.coverage,
          covered: group.covered.filter(value => value.id === id).map(value => value.slot),
          undecided: group.undecided.filter(pair => pair.ids.includes(id)),
        })));
      const conflicted = judgments.some(group => group.disputes.some(pair => pair.ids.includes(id)) ||
        group.cycles.some(cycle => cycle.ids.includes(id)));
      return [{
        id: row.member.id,
        claim: fingerprint([meaning(row, local), byValue(dispositions)]),
        outcome: conflicted ? 'conflict' : !dispositions.length ? 'unknown' :
          dispositions.some(result => result.state === 'hit' && !result.pendingSlots) ? 'supported' :
            dispositions.every(result => result.state === 'excluded') ? 'excluded' : 'unknown',
        evidence: unique(row.evidence.flatMap(ref => local.evidence.get(ref)?.member.id ?? [])),
        queries: row.searches.map(id => ({ id })),
      }, ...results];
    });
    obligations.push(...scope.map((row): Obligation => ({
      id: 'use:' + row.use, claim: fingerprint(row),
      outcome: row.state === '待定' ? 'unknown' : row.state === '不包含' ? 'excluded' : 'supported',
    })));
    // An entry chosen earlier, or a question that once had no answer, comes up again when what answers it has changed.
    if (response.domain) for (const { via, ref, state, members } of response.domain.starts) obligations.push({ id: 'domain:' + fingerprint([via, ref && stableRef(ref)]),
      claim: fingerprint([state, members.map(stableRef)]), outcome: state === 'held' || !ref && members.length ? 'supported' : ref ? 'unknown' : 'excluded',
      queries: [{ id: digest(canonical(['domain', via])) }] });
    if (gaps.size) obligations.push({ id: 'coverage', claim: fingerprint([...gaps].sort()),
      outcome: 'unknown', reasons: [...gaps] });
    const transition = advance(prior, {
      step, authority, pauseQuestions: q.op === 'prepare' && (!binding?.canAsk || local.gaps.length > 0),
      deferJudgmentChanges: undiscovered || q.op === 'prepare' && local.gaps.length > 0,
      partial: response.domain?.starts.some(row => row.ref !== undefined && row.state !== 'held'),
      obligations, actions, capabilities: ['agent', 'question', 'receive', ...(binding?.canReview ? ['review' as const] : [])],
      replies: [...trusted, ...suggested ? [suggested] : []],
      // The strict input still has exact refs. A judgment compares group membership and stable evidence content.
      queries: local.queries.map(query => ({ ...query, members: query.members.map(({ id }) => ({ id, value: id })) })),
      observations: [...local.evidence.values()].map(({ member }) => ({ id: member.id, value: member.digest, coverage: 'complete' })),
    });
    const questionContinued = transition.receipts.some(row => row.action === 'choose-use' &&
      ['accepted', 'replay'].includes(row.state));
    const knownProgress = q.progress && prior?.authority === authority && prior &&
      (classifyStep(prior.step, q.progress) === 'ready' || questionContinued && prior.actions.some(action =>
        action.kind === 'question' && classifyStep(action.step, q.progress!) === 'ready'));
    const stale = q.progress && (!knownProgress || q.progress.input !== step.input && !questionContinued) ||
      suggest && (!suggested || transition.receipts.some(row => row.kind === 'suggestion' && row.state === 'stale_input')) ||
      transition.receipts.some(row => row.state === 'stale_input');
    if (stale) gaps.add('原输入、动作或预期修订变化，迟到内容未接纳');
    if (artifact?.check.review.length && !binding?.canReview) gaps.add('当前原应用未提供独立复读能力');
    response.snapshot = local.snapshot;
    response.status = stale ? 'stale_input' : gaps.size || artifact && !artifact.check.usable ? 'partial' : 'ok';
    response.gaps = [...gaps];
    response.findings = [...consequences(local, scope),
      ...local.rules.map(row => ({ rule: rowFor(row), required: true, reasons: row.searches, uses: row.uses })),
      ...judgments.map(judgment => ({ judgment })),
      { starts: local.roots, ...local.unproven, evidence: [...local.evidence.values()], coverage: local.queries,
        ...(local.relationLimits.length ? { relationLimits: local.relationLimits } : {}) }];
    response.registration = registration;
    if (q.purpose) {
      response.findings.push({ materials: local.materials });
      response.grounding = { authority, complete: !local.gaps.length && !local.notes.length && !local.restricted && !undiscovered,
        items: [
          ...local.materials.map(({ member, record }) => ({ id: member.id, digest: fingerprint(record) })),
          ...local.rules.map(row => ({ id: row.member.id, digest: fingerprint([meaning(row, local),
            active(row.rule, q.eventAt), row.rule.effective && active(row.rule.effective, q.eventAt),
            row.priorities.map(edge => [edge.id, active(edge, q.eventAt)]).sort(),
          ]) })),
        ] };
    }
    response.progress = transition.checkpoint.step;
    // Report withdrawal once for the clause. Individual results are tracked for reopening.
    const removed = local.restricted || local.gaps.length ? [] :
      transition.removed.filter(id => id !== 'coverage' && !id.startsWith('result:'));
    const reopened = [...transition.reopened];
    if (prior && reopened.length) {
      const changed = new Set(reopened.map(item => item.id));
      const priorIds = new Set(prior.judgments.map(item => item.id));
      // A checkpoint written before result-level tracking held only the clause.
      for (const row of local.rules.filter(row => changed.has(row.member.id))) {
        for (const [slot, reasons] of Object.entries(row.rule.slotLimits ?? {})) {
          const id = resultId(row.member.id, slot);
          if (!priorIds.has(id)) reopened.push({ id, reasons });
        }
      }
    }
    response.investigation = {
      ...(binding ? { checkpoint: transition.checkpoint } : {}), reopened, removed,
      receipts: transition.receipts, next: transition.next, stop: transition.stop };
    response.next = transition.next[0] ?? null;
    if (suggested) {
      const disposition = transition.receipts.find(row => row.action === suggested.action && row.kind === 'suggestion');
      if (disposition?.state === 'accepted') response.findings.push({ suggestion: { text: suggest!.text,
        evidence: suggest!.evidence, disposition: 'requires_verification' } });
    }
    return response;
  } catch {
    return { v: consumeV2, op: response.op, requestId: response.requestId, target: response.target,
      snapshot: null, status: 'unavailable', findings: [], gaps: [], next: null };
  }
}
