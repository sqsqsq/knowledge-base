import { resolve } from 'node:path';
import { installedReadingTargets } from '../adapters/providers/indexed.mjs';
import { directory, load } from '../adapters/workspace/registration.mjs';
import { question } from '../app/ask.mjs';
import { parseSaved } from '../app/configuration.mjs';
import { workspace as applyWorkspace, workspaceWrite, type WorkspaceAction } from '../app/production/workspace.mjs';
import { assemble as assembleAccess, installation, installationV2, provider } from './access.mjs';
import { productionRuntime } from './production-runtime.mjs';
import type { Ports } from '../ports/workspace.mjs';
import { workspaceApiVersion, workspaceCompatibility, type WorkspaceVersions } from '../ports/workspace-version.mjs';
import { Problem } from '../shared/values.mjs';
import { parseCommand, validProbeSelection, workspaceCommands } from './workspace-request.mjs';
import { fitsJson } from '../app/production/review-output.mjs';
import { localTryRead, readTrialInput } from './try-read-workspace.mjs';
import { workspaceHandoff } from './handoff-workspace.mjs';
import type { HandoffInput } from '../app/production/handoff-comparison.mjs';
import type { WriteRequest } from '../ports/authoring.mjs';
import { parseUseCheck } from './use-check-request.mjs';
import { authorCheckFrame } from './use-check-frame.mjs';
import { automaticCheckResult, automaticUseCheck, computeAuthorCheck, computeAuthorCheckFromEvidence, displayCheckPage, limitCheck, readUseCheck,
  saveAuthorCheck } from './use-check-workspace.mjs';
import type { UseCheckCapture, UseCheckRequest, UseCheckSelection, UseCheckSummary } from '../ports/use-check.mjs';
import type { WorkspaceRuntime } from '../app/production/workspace.mjs';

export { parseCommand } from './workspace-request.mjs';
export type { Advice, Input, Investigation, Ports, SourceSelection } from '../ports/workspace.mjs';
export type { SourceChange, SourceCoverage, SourceFailure, SourceMember, SourcePin, SourceProvider } from '../ports/source.mjs';
export { ledger as publicationLedger } from '../adapters/publication/ledger.mjs';
export { activate, reading as publicationReader, reconcile, restore, resume, retry, withdraw } from '../publication/release.mjs';
export type { Publication, PublicationChanges, Target as PublicationTarget } from '../publication/contracts.mjs';
export type { PublicationCoverageGap, PublicationReadback, ReadbackRequest } from '../ports/publication.mjs';
export { applyProjectionDifference, bindPublished, projectAudience, projectPublished, projectionDifference } from '../adapters/publication/enterprise-projection.mjs';
export type { WorkspaceVersions } from '../ports/workspace-version.mjs';
export type { TrialAuthority, TrialDisclosure, TrialQuestion, TrialReaderGrant, TrialSession, TryReadRequest } from '../ports/try-read.mjs';
export type { AuthoringIdentity, WriteDraft, WriteDraftQuery, WriteIntent, WriteItem, WriteReference, WriteRequest } from '../ports/authoring.mjs';
export type { UseCheckRequest, UseCheckSummary, UseFeedbackPort } from '../ports/use-check.mjs';
export type { HandoffInput } from '../app/production/handoff-comparison.mjs';

export const capabilities = Object.freeze({
  role: 'workspace', apiVersion: workspaceApiVersion, ...workspaceCompatibility, commands: workspaceCommands,
});

export function negotiate(versions: WorkspaceVersions = {}) {
  const { apiVersion, workspaceFormat, migration, useCheckV, handoffCompareV } = versions;
  if (apiVersion !== undefined && apiVersion !== capabilities.apiVersion ||
      workspaceFormat !== undefined && workspaceFormat !== capabilities.workspaceFormat ||
      migration !== undefined && migration !== capabilities.migration ||
      useCheckV !== undefined && useCheckV !== capabilities.useCheckV ||
      handoffCompareV !== undefined && handoffCompareV !== capabilities.handoffCompareV) {
    return { status: 'unsupported' as const, capabilities };
  }
  return { status: 'ok' as const, capabilities };
}

type Request = ReturnType<typeof parseCommand>;

export function workspace(root: string, action: WorkspaceAction, input?: string, ports?: Ports) {
  if (action.probe !== undefined && (action.command !== 'try-read' || !action.useCheck)) {
    throw new Problem('invalid_arguments', '局部线索须通过 try-read --check 续查');
  }
  if (action.command === 'try-read' && action.task) {
    if (action.useCheck) return workspaceUseCheck(root, productionRuntime(root, ports), action, input);
    if (action.evidence !== undefined) throw new Problem('invalid_arguments', '指定复核依据时需要 --check');
    return localTryRead(root, productionRuntime(root, ports), action.task, readTrialInput(input ?? ''));
  }
  const runtime = productionRuntime(root, ports, action.command === 'init');
  if (action.handoff) return workspaceHandoff(runtime, action, input);
  let capture: UseCheckCapture | undefined;
  runtime.production.captureUseCheck = event => { capture = event; };
  const result = workspaceResponse(applyWorkspace(runtime, action, input), action);
  return withLocalUseCheck(root, runtime, action, result, capture);
}

const localAccess = { scope: 'author_check', original: true };

function workspaceUseCheck(root: string, runtime: WorkspaceRuntime, action: WorkspaceAction, input: unknown) {
  if (action.probe !== undefined && !validProbeSelection(action.evidence, action.probe)) {
    throw new Problem('invalid_arguments', '局部线索需要本次取证编号');
  }
  if (action.evidence !== undefined && (action.requestFile !== undefined || action.useCheckPage)) {
    throw new Problem('invalid_arguments', '复核依据简写须与完整请求及明细查询分开');
  }
  const call = parseUseCheck(input, action.requestFile, action.useCheckPage);
  const selected = call.mode === 'page' ? call.selector?.subject : call.request?.subject;
  const frame = authorCheckFrame(root, runtime, action.task!, localAccess, selected);
  if (call.mode === 'page') return displayCheckPage(frame, call);
  const computed = action.evidence === undefined ? computeAuthorCheck(frame, call.request, true) :
    computeAuthorCheckFromEvidence(frame, action.evidence, action.probe);
  return { workspace: frame.binding.workspace, task: frame.binding.task, result: 'ok',
    useCheck: saveAuthorCheck(frame, computed) };
}

function withLocalUseCheck<T extends object>(root: string, runtime: WorkspaceRuntime, action: WorkspaceAction, result: T,
    capture?: UseCheckCapture): T & { useCheck?: UseCheckSummary } {
  const reading = readUseCheck(action, result, true);
  if (reading) return workspaceResponseWithUseCheck(result, reading);
  const work = automaticUseCheck(action, result, capture);
  if (!work) return result;
  try {
    const prepared = capture?.kind === 'prepared' ? capture : undefined;
    const frame = authorCheckFrame(root, runtime, work.task, localAccess,
      prepared && { kind: 'prepared', key: prepared.key }, prepared, capture?.kind === 'scan-ready',
      capture?.kind === 'reviewed' ? capture : undefined);
    const observed = automaticCheckResult(frame, work, result as Record<string, unknown>);
    return observed ? workspaceResponseWithUseCheck(result, 'entry' in observed ? saveAuthorCheck(frame, observed) : observed) : result;
  } catch (error) {
    return workspaceResponseWithUseCheck(result, limitCheck(error));
  }
}

export function workspaceResponseWithUseCheck<T extends object>(response: T, useCheck: UseCheckSummary): T & { useCheck: UseCheckSummary } {
  // Keep identity and the review together in JSON previews, before any long receipt fields.
  const heading: Record<string, unknown> = {};
  for (const key of ['workspace', 'task', 'result', 'item', 'request', 'at', 'revision', 'version', 'key', 'base'] as const) {
    if (Object.hasOwn(response, key)) heading[key] = response[key as keyof T];
  }
  return Object.assign({ ...heading, useCheck }, response, { useCheck });
}

export function workspaceResponse(response: ReturnType<typeof applyWorkspace>, action: WorkspaceAction) {
  if (!['build', 'resume', 'status', 'submit'].includes(action.command) || !('task' in response) ||
      typeof response.task !== 'string' || fitsJson(response)) return response;
  const { task, workspace, result } = response;
  const continuation = 'next' in response ? response.next : undefined;
  const next = continuation && typeof continuation === 'object' && 'item' in continuation ? continuation : undefined;
  const blocked = continuation === null;
  const gaps = 'gaps' in response && Array.isArray(response.gaps) ? response.gaps : [];
  // Status appends current input failures after historical investigation gaps.
  const shownGaps = fitsJson(gaps, 256 * 1024) ? gaps :
    [...new Set([...gaps.slice(0, 8), ...gaps.slice(-12)])].map(gap => gap.length <= 2048 ? gap : gap.slice(0, 2048) + '…');
  const query = 'query' in response && fitsJson(response.query, 1024 * 1024) ? response.query : undefined;
  const review = 'review' in response && fitsJson(response.review, 1024 * 1024) ? response.review : undefined;
  const adoption = 'adoption' in response ? response.adoption : undefined;
  let shownAdoption = adoption;
  if (adoption && !fitsJson(adoption, 1024 * 1024) && typeof adoption === 'object' && 'result' in adoption) {
    shownAdoption = { result: adoption.result, commit: 'commit' in adoption ? adoption.commit : undefined,
      base: 'base' in adoption ? adoption.base : undefined,
      recordCount: 'records' in adoption && Array.isArray(adoption.records) ? adoption.records.length : undefined, limited: true };
  }
  return { task, workspace, result,
    item: 'item' in response ? response.item : next?.item,
    revision: 'revision' in response ? response.revision : undefined,
    replay: 'replay' in response ? response.replay : undefined,
    input: 'input' in response ? response.input : undefined,
    next: blocked ? null : next && { item: next.item, input: 'input' in next ? next.input : undefined,
      revision: 'revision' in next ? next.revision : undefined,
      kind: 'kind' in next ? next.kind : undefined,
      question: 'question' in next && fitsJson(next.question, 32 * 1024) ? next.question : undefined },
    query, review, adoption: shownAdoption, blocked: blocked || undefined, limited: true,
    gaps: [...shownGaps, '任务明细超过响应预算'], gapCount: gaps.length,
    recovery: blocked ? '核对阻塞原因后用 build 建立当前调查，可用 review --summary 检查原任务' :
      action.uses ? '用相同反查和 --section /query/members 分段读取查询结果' :
      '用 review --summary 或按工作项继续读取任务明细' };
}

function ask(root: string, request: Request, input: string, ports?: Ports) {
  if (request.knowledge && request.ref) {
    const send = provider([{ id: 'external', root: resolve(request.knowledge), ref: request.ref }]);
    return assembleAccess(send)(question(input, 'external', false));
  }
  const indexed = ports?.providerV2 ?? (ports?.provider ? undefined : installationV2(root));
  let legacyTarget;
  let send = ports?.provider;
  if (!send) try {
    const saved = load(root);
    legacyTarget = saved === undefined ? undefined : parseSaved(saved).knowledge;
    send = legacyTarget ? provider([{ ...legacyTarget, root: resolve(root, legacyTarget.root) }]) : installation(root);
  } catch {
    send = () => { throw new Error('Installation unavailable'); };
  }
  const run = assembleAccess(send, indexed);
  if (request.requestFile) {
    try { return run(JSON.parse(input)); } catch { return run(null); }
  }
  const explicit = request.target ?? ports?.queryTarget;
  if (explicit) return run(question(input, explicit, true));
  if (legacyTarget || ports?.provider) return run(question(input, legacyTarget?.id ?? 'external', false));
  if (!ports?.providerV2) {
    const targets = installedReadingTargets(root);
    if (targets.length === 1) return run(question(input, targets[0]!, true));
    if (targets.length > 1) return { status: 'invalid_request', gaps: ['请选择获准的查询目标'] };
  } else return { status: 'invalid_request', gaps: ['受管定向读取需要查询目标'] };
  return run(question(input, 'external', false));
}

function execute(root: string, request: Request, input?: string, ports?: Ports) {
  return request.command === 'ask' ? ask(root, request, input ?? '', ports) : workspace(root, request, input, ports);
}

export function bindLauncher(launcherRoot: string, args: string[]) {
  const request = parseCommand(args);
  const root = directory(launcherRoot);
  if (request.workspace !== undefined && directory(request.workspace) !== root) return undefined;
  return {
    command: request.command,
    useCheck: request.useCheck,
    handoff: request.handoff,
    file: request.file,
    requestFile: request.requestFile,
    run: (input?: string) => execute(root, request, input),
  };
}

export function assemble(root: string, ports: Ports) {
  const base = directory(root);
  if (typeof ports.version !== 'string' || !ports.version.trim()) throw new Error('Missing integration version');
  return (args: string[], input: string | WriteRequest | UseCheckRequest | UseCheckSelection | HandoffInput = '') => {
    const request = parseCommand(args);
    if (request.workspace && directory(request.workspace) !== base || request.knowledge) {
      throw new Problem('out_of_scope', '目标不在当前组合范围');
    }
    if (request.command === 'write') {
      const runtime = productionRuntime(base, ports);
      const result = workspaceWrite(runtime, request.task!, input, request.recover, request.writeDraft, request.writeOutput);
      return withLocalUseCheck(base, runtime, request, result);
    }
    if (request.useCheck) return workspaceUseCheck(base, productionRuntime(base, ports), request, input);
    if (request.handoff) return workspaceHandoff(productionRuntime(base, ports), request, input);
    if (typeof input !== 'string') throw new Problem('invalid_arguments', '此命令需要文本输入');
    return execute(base, request, input, ports);
  };
}
