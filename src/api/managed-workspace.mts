import { directory } from '../adapters/workspace/registration.mjs';
import { readConventionRecord } from '../adapters/workspace/convention-store.mjs';
import { parseInput, parseSaved } from '../app/configuration.mjs';
import { conventionCheckKey, conventionPreparationInput, parseConventionUses, requireCheckedUses } from
  '../app/production/convention-use.mjs';
import type { ConventionChecks, PreparedConventionUse } from '../app/production/convention-use.mjs';
import { advance, type History } from '../app/production/item.mjs';
import { parseOrganize } from '../app/organize.mjs';
import { coverageDelivery, preparationSelection } from '../app/production/coverage-delivery.mjs';
import { mergeProductionCandidates } from '../app/production/coverage.mjs';
import { observedConventionUses, reviewCoverageImpact, type CoverageChange } from '../app/production/coverage-impact.mjs';
import { workspace as applyWorkspace, workspaceContext, workspaceWrite } from '../app/production/workspace.mjs';
import { loadTaskContext, loadWriteScope, writeHistories } from '../app/production/tasks.mjs';
import { sourcePosition } from '../app/production/authoring-form.mjs';
import { beginWrite, completeWrite, readWriteRequest, receiptItems } from '../app/production/write-service.mjs';
import { applyScope } from '../knowledge/conventions/scope.mjs';
import type { ConventionUse, ConventionUseReference } from '../ports/convention-installation.mjs';
import type { ConventionTaskPin, ConventionTaskSelection, ConventionWorkspaceHost } from '../ports/convention-workspace.mjs';
import type { ConventionFrame, ConventionResult } from '../ports/conventions.mjs';
import type { Ports } from '../ports/workspace.mjs';
import { canonical, canonicalDigest, Problem } from '../shared/values.mjs';
import type { assembleConventionInstallation } from './convention-installation.mjs';
import { assembleWorkspaceConventions, type WorkspaceConventionReceipt } from './convention-workspace.mjs';
import { conventionsV, recognizeConventions, summarizeConventionEvidence } from './conventions.mjs';
import { productionRuntime as standalone } from './production-runtime.mjs';
import { parseCommand } from './workspace-request.mjs';
import { assemble, bindLauncher, workspaceResponse, workspaceResponseWithUseCheck } from './workspace.mjs';
import { trialStore } from '../adapters/workspace/try-read-store.mjs';
import { candidateContents } from '../app/production/try-read-view.mjs';
import { parseTrial, runTrial, trialAuthorScope, trialFailure, trialFirstAnswer } from './try-read.mjs';
import type { TrialAuthority, TrialObservationSession, TrialOriginal, TrialSession } from '../ports/try-read.mjs';
import { loadTrialContext, readTrialInput, trialSession } from './try-read-workspace.mjs';
import { bindTrialObserver } from './try-read-observer.mjs';
import { authorCheckFrame, authorCheckRows } from './use-check-frame.mjs';
import type { AuthorCheckAccess } from './use-check-frame.mjs';
import { parseUseCheck } from './use-check-request.mjs';
import { automaticCheckResult, automaticUseCheck, checkpoint, computeAuthorCheck, displayCheckPage, limitCheck,
  readUseCheck, saveAuthorCheck } from './use-check-workspace.mjs';
import type { UseCheckCapture } from '../ports/use-check.mjs';
import type { WorkspaceAction } from '../app/production/workspace.mjs';
import type { WriteDraftQuery, WriteRequest } from '../ports/authoring.mjs';
import type { WriteOutputOptions } from '../app/production/write-output.mjs';

/** Every command of a managed workspace answers to the installation, not to what the workspace says about itself. */
function productionRuntime(...given: Parameters<typeof standalone>) {
  const runtime = standalone(...given);
  runtime.production.managed = true;
  return runtime;
}
export type { WriteOutputOptions } from '../app/production/write-output.mjs';

type Installation = Pick<ReturnType<typeof assembleConventionInstallation>, 'select' | 'recheck'>;
const raw = (reason: Extract<ConventionUse, { status: 'raw' }>['reason']): ConventionUse => ({ status: 'raw', reason });
const stale = () => new Problem('stale_input', '技术约定的现行资格或实际证据已变化，请重查对应输出');
const denied = () => new Problem('out_of_scope', '技术约定不在当前任务授权范围');
const equal = (left: unknown, right: unknown) => canonical(left) === canonical(right);

function taskPin(history: History, step = advance(history).next): ConventionTaskPin {
  const { workspace, task, item, guide } = history.task;
  return { workspace, task, item, processing: guide, input: step.input, revision: step.revision, question: step.question };
}

function groupOf(result: ConventionResult, use: ConventionUseReference) {
  return result.groups.find(group => equal(group.identity, use.output));
}

// The optional host binding can associate authorized rules with current frame evidence.
// Running rules and guidance still come from the installation's current eligible view.
function frameUse(live: Exclude<ConventionUse, { status: 'raw' }>, scoped: ConventionUse): ConventionUse {
  if (scoped.status === 'raw') return scoped;
  if (scoped.pin !== live.pin || scoped.binding.installation !== live.pin ||
      scoped.binding.processing !== live.binding.processing || scoped.binding.conventionV !== conventionsV) return raw('recheck');
  const admitted = new Map(scoped.binding.rules.map(row => [row.reference, row]));
  const deniedOutputs = new Set(live.binding.rules.filter(row => {
    const bound = admitted.get(row.reference);
    return !bound?.evidence.length || !equal(row.rule, bound.rule);
  }).map(row => canonical(row.rule.identity)));
  const rules = live.binding.rules.filter(row => !deniedOutputs.has(canonical(row.rule.identity)))
    .map(row => ({ ...row, evidence: admitted.get(row.reference)!.evidence }));
  const guidance = live.guidance.filter(guide => scoped.guidance.some(candidate => equal(candidate, guide)));
  const limited = live.status === 'limited' || scoped.status === 'limited' ||
    rules.length !== live.binding.rules.length || guidance.length !== live.guidance.length;
  return { ...live, status: limited ? 'limited' : 'usable', binding: { ...live.binding, rules }, guidance };
}

export function assembleManagedWorkspace(root: string, ports: Ports | undefined, installation: Installation,
    host: ConventionWorkspaceHost & { tryRead?: TrialAuthority }) {
  const base = directory(root);
  const legacy = ports ? assemble(base, ports) : (args: string[], input?: string) => bindLauncher(base, args)!.run(input);
  const runtime = productionRuntime(base, ports);
  const { state } = runtime.production;

  function registration() {
    if (runtime.retired()) throw new Problem('stale_input', '原工作区已经停写');
    const saved = runtime.load();
    if (!saved) throw new Problem('invalid_arguments', '请先登记工作区');
    return parseSaved(saved);
  }

  function history(selection: ConventionTaskSelection, all = false) {
    const rows = state.histories(registration().workspace, selection.task, selection.item, all);
    if (!rows[0]) throw new Problem('invalid_arguments', '任务不存在');
    return rows;
  }

  async function liveUse(pin: ConventionTaskPin): Promise<ConventionUse> {
    const [current] = history(pin);
    if (!current || !equal(taskPin(current), pin)) return raw('recheck');
    const { convention, version, guide } = current.task;
    if (!convention?.pin) return raw('inactive');
    if (version !== runtime.version || guide !== state.fingerprint() || convention.projection !== host.projection?.version) {
      return raw('recheck');
    }
    const found = await installation.recheck(convention.pin);
    if (found.status === 'raw') return found;
    return found.pin === convention.pin && found.binding.installation === convention.pin &&
      found.binding.processing === guide && found.binding.conventionV === conventionsV ? found : raw('recheck');
  }

  async function use(pin: ConventionTaskPin, frame: ConventionFrame): Promise<ConventionUse> {
    let live = await liveUse(pin);
    if (live.status === 'raw' || !host.use) return live;
    const scoped = await host.use(pin, frame);
    live = await liveUse(pin);
    return live.status === 'raw' ? live : frameUse(live, scoped);
  }

  const conventions = assembleWorkspaceConventions(base, ports, { ...host, use });
  const reviewFrames = assembleWorkspaceConventions(base, ports, { ...host, use,
    grant: pin => host.grant(pin, 'review') });

  async function verifyUse(current: History, dependency: ConventionUseReference) {
    const pin = taskPin(current);
    const saved = readConventionRecord<WorkspaceConventionReceipt>(base, pin.workspace, 'use', dependency.receipt);
    if (!saved || saved.pin.workspace !== pin.workspace || saved.pin.task !== pin.task || saved.pin.item !== pin.item ||
        saved.pin.processing !== pin.processing || saved.baseline.installation !== current.task.convention?.pin) throw stale();
    const original = groupOf(saved.baseline, dependency);
    if (!original || original.state === 'needs_more' || original.state === 'conflict') throw stale();
    const grant = await host.grant(pin, 'review');
    if (!grant?.actor || grant.scope !== saved.scope) throw denied();
    const observed = await reviewFrames.frame({ task: pin.task, item: pin.item, site: saved.site }, pin.input);
    if (!equal(observed.pin, pin)) throw stale();
    const live = await use(pin, observed.frame);
    if (live.status === 'raw') throw stale();
    const recalculated = groupOf(recognizeConventions(live.binding, observed.frame), dependency);
    if (!equal(recalculated, original)) throw stale();
    return { use: dependency, pin, site: saved.site, installation: live.pin, group: original };
  }

  async function checks(rows: readonly History[], uses: readonly PreparedConventionUse[], strict: boolean) {
    const verified = new Set<string>();
    const recheck: PreparedConventionUse[] = [];
    const observed: Awaited<ReturnType<typeof verifyUse>>[] = [];
    for (const use of uses) {
      const current = rows.find(row => row.task.item === use.item);
      try {
        if (!current) throw stale();
        observed.push(await verifyUse(current, use));
        verified.add(conventionCheckKey(current, use, advance(current).next));
      } catch (error) {
        if (strict || !(error instanceof Problem)) throw error;
        recheck.push(use);
      }
    }
    return { verified, recheck, observed };
  }

  function currentUses(rows: readonly History[]): PreparedConventionUse[] {
    return rows.flatMap(row => (advance(row).candidate?.conventionUses ?? []).map(use => ({ ...use, item: row.task.item })));
  }

  async function reviewAuthority(task: string) {
    const [first] = history({ task });
    const pin = taskPin(first!);
    const grant = await host.grant(pin, 'review');
    if (!grant?.actor || !grant.scope) throw denied();
    return { pin, grant };
  }

  async function writeAuthority(rows: History[], rootGrant: Awaited<ReturnType<typeof reviewAuthority>>['grant']) {
    const grants = [rootGrant, ...await Promise.all(rows.slice(1).map(row => host.grant(taskPin(row), 'review')))];
    const access = new Map(rows.flatMap((row, index) => {
      const grant = grants[index];
      return grant?.actor === rootGrant.actor && grant.scope ? [[row.task.item, canonicalDigest([grant.actor, grant.scope])] as const] : [];
    }));
    return { binding: canonicalDigest([rootGrant.actor, rootGrant.scope]), access };
  }

  async function recheckedAuthoring(task: string, requested: readonly string[] = [], receipt?: string, positions = false) {
    const { pin, grant } = await reviewAuthority(task);
    const context = workspaceContext(runtime);
    const saved = receipt && state.write?.read(pin.workspace, task, receipt);
    const items = [...requested, ...(saved ? receiptItems(saved) : [])];
    const rows = writeHistories(context, task, items);
    if (!equal(taskPin(rows[0]!), pin)) throw stale();
    const authority = await writeAuthority(rows, grant);
    const allowed = rows.filter(row => authority.access.has(row.task.item));
    const verified = await checks(allowed, currentUses(allowed), false);
    const originals = new Set<string>();
    if (positions) for (const row of allowed) {
      const read = await host.grant(taskPin(row), 'investigate');
      if (read?.actor === grant.actor && read.scope) originals.add(row.task.item);
    }
    const rootGrant = await host.grant(pin, 'review');
    if (!rootGrant?.actor || !rootGrant.scope || canonicalDigest([rootGrant.actor, rootGrant.scope]) !== authority.binding) throw denied();
    const fresh = writeHistories(workspaceContext(runtime), task, items).filter(row => authority.access.has(row.task.item));
    if (!equal(fresh.map(taskHistoryPin), allowed.map(taskHistoryPin))) throw stale();
    const execution = productionRuntime(base, ports);
    execution.production.conventions = verified;
    execution.production.authoringAuthority = authority.binding;
    execution.production.authoringAccess = authority.access;
    execution.production.authoringOriginals = originals;
    return execution;
  }

  async function managedWrite(task: string, value: unknown, recover?: string, draft?: WriteDraftQuery, output?: WriteOutputOptions) {
    const request = recover === undefined && !draft ? readWriteRequest(value) : undefined;
    const items = request?.intents.flatMap(intent => intent.item ?? []) ?? (draft?.item ? [draft.item] : []);
    const inspect = !!(recover || draft || request?.format || request?.intents.some(intent =>
      intent.op === 'select' && intent.target?.startsWith('path-') ||
      [...intent.basis ?? [], ...intent.stageBasis ?? []].some(value => sourcePosition(value) || value.startsWith('path-'))));
    const execution = await recheckedAuthoring(task, items, recover ?? (request?.mode === 'apply' ? request.request : undefined), inspect);
    if (!request) return workspaceWrite(execution, task, undefined, recover, draft, output);
    const store = execution.production.state.write;
    if (!store) throw new Problem('unavailable', '当前工作区未接入编写存储');
    const attempt = beginWrite(store, requested => loadWriteScope(workspaceContext(execution), task, requested), request, output);
    const readback = attempt.kind === 'receipt' && attempt.receipt.groups.some(group => group.steps.length)
      ? await recheckedAuthoring(task, [], request.request, inspect) : execution;
    const result = completeWrite(attempt, requested => loadWriteScope(workspaceContext(readback), task, requested));
    return withManagedUseCheck({ command: 'write', sources: [], apply: false, task, recover, writeDraft: draft,
      writeOutput: output }, result);
  }

  async function checkAuthority(task: string, receipt?: string, predecessorOnly = false,
      reviewed?: Extract<UseCheckCapture, { kind: 'reviewed' }>): Promise<AuthorCheckAccess> {
    const { rows, first } = reviewed ? { rows: reviewed.rows, first: reviewed.rows[0]! } : authorCheckRows(runtime, task);
    const store = trialStore(base).useChecks;
    const inspected = reviewed && store.capture(first.task.workspace, task);
    const pin = taskPin(first);
    const grant = await host.grant(pin, 'review');
    if (!grant?.actor || !grant.scope) throw denied();
    const authority = await writeAuthority(rows, grant);
    const allowed = rows.filter(row => authority.access.has(row.task.item));
    const items = allowed.length === rows.length ? undefined : allowed.map(row => row.task.item);
    if (receipt) {
      const saved = state.write?.read(pin.workspace, task, receipt);
      if (!saved || saved.scope !== canonicalDigest([pin.workspace, task, authority.binding]) ||
          Object.entries(saved.access ?? {}).some(([item, scope]) => authority.access.get(item) !== scope)) throw denied();
    }
    if (!predecessorOnly) {
      if (first.task.convention?.pin && (await liveUse(pin)).status === 'raw') throw stale();
      const uses = currentUses(allowed);
      if (uses.length) await checks(allowed, uses, true);
    }
    const original = await host.grant(pin, 'investigate');
    const canRead = original?.actor === grant.actor && !!original.scope;
    const originalItems = canRead && (!predecessorOnly || !items) ? (await Promise.all(allowed.slice(1)
      .filter(row => row.observations.some(observation => !observation.query && observation.digest))
      .map(async row => {
        try {
          const entry = await host.grant(taskPin(row), 'investigate');
          return entry?.actor === grant.actor && entry.scope ? { item: row.task.item, scope: entry.scope } : undefined;
        } catch (error) {
          if (!(error instanceof Problem)) throw error;
          return undefined;
        }
      }))).filter(entry => entry !== undefined) : undefined;
    if (reviewed ? store.capture(pin.workspace, task) !== inspected :
        !equal(authorCheckRows(runtime, task).rows.map(taskHistoryPin), rows.map(taskHistoryPin))) throw stale();
    let predecessor: AuthorCheckAccess['predecessor'];
    const earlier = first.task.incremental?.previous;
    if (!predecessorOnly && !reviewed && earlier) {
      try {
        const prior = await checkAuthority(earlier, undefined, true);
        if (prior.actor === grant.actor && !prior.items && !items) predecessor = { task: earlier, scope: prior.scope,
          questionAuthority: prior.questionAuthority, original: prior.original, originalItems: prior.originalItems };
      } catch (error) {
        if (!(error instanceof Problem)) throw error;
      }
    }
    return { scope: canonicalDigest([authority.binding, [...authority.access].sort(), canRead ? original.scope : null]),
      original: canRead, managed: true, actor: grant.actor, predecessor, items, originalItems,
      questionAuthority: items ? undefined : canonicalDigest([trialAuthorScope(grant), canRead ? original.scope : null]),
      trialScope: items ? undefined : trialAuthorScope(grant) };
  }

  async function managedUseCheck(action: WorkspaceAction, input: unknown) {
    const task = action.task!;
    const call = parseUseCheck(input, action.requestFile, action.useCheckPage);
    const access = await checkAuthority(task);
    const frame = authorCheckFrame(base, runtime, task, access, call.mode === 'page' ? call.selector?.subject : call.request?.subject);
    if (call.mode === 'page') return displayCheckPage(frame, call);
    const computed = computeAuthorCheck(frame, call.request, true);
    if (!equal(await checkAuthority(task), access)) throw denied();
    return { workspace: frame.binding.workspace, task, result: 'ok', useCheck: saveAuthorCheck(frame, computed) };
  }

  async function withManagedUseCheck<T extends object>(action: WorkspaceAction, result: T, capture?: UseCheckCapture) {
    const reading = readUseCheck(action, result);
    if (reading) return workspaceResponseWithUseCheck(result, reading);
    const work = automaticUseCheck(action, result, capture);
    if (!work) return result;
    const response = result as Record<string, unknown>;
    const receipt = action.command === 'write' && typeof response.request === 'string' ? response.request : undefined;
    try {
      const reviewed = capture?.kind === 'reviewed' ? capture : undefined;
      const access = await checkAuthority(work.task, receipt, false, reviewed);
      const prepared = capture?.kind === 'prepared' ? capture : undefined;
      const frame = authorCheckFrame(base, runtime, work.task, access,
        prepared && { kind: 'prepared', key: prepared.key }, prepared, capture?.kind === 'scan-ready', reviewed);
      const observed = automaticCheckResult(frame, work, response);
      if (!observed) return result;
      const open = checkpoint(frame, capture, observed);
      // Everything taken from an original is shown only while the same grants still hold.
      if (('entry' in observed || open) && !equal(await checkAuthority(work.task, receipt, false, reviewed), access)) throw denied();
      const shown = open?.();
      if (!('entry' in observed)) return workspaceResponseWithUseCheck(result, observed, undefined, shown);
      return workspaceResponseWithUseCheck(result, saveAuthorCheck(frame, observed), 'lead' in observed ? observed.lead : undefined, shown);
    } catch (error) {
      return workspaceResponseWithUseCheck(result, limitCheck(error));
    }
  }

  async function recheckedTrial(task: string, selection?: TrialSession) {
    const { pin, grant } = await reviewAuthority(task);
    const reader = selection && await host.tryRead?.reader(pin, selection.session);
    if (selection && (!reader?.actor || !reader.scope || typeof reader.disclose !== 'function')) throw denied();
    const loaded = loadTrialContext(runtime, task);
    if (!equal(taskPin(loaded.first), pin)) throw stale();
    if (loaded.first.task.convention?.pin && (await liveUse(pin)).status === 'raw') throw stale();
    const uses = currentUses(loaded.rows);
    if (uses.length) await checks(loaded.rows, uses, true);
    // Re-read production inputs after awaiting original authority.
    const current = uses.length || loaded.first.task.convention?.pin ? loadTrialContext(runtime, task) : loaded;
    if (!equal(loaded.rows.map(taskHistoryPin), current.rows.map(taskHistoryPin))) throw stale();
    return { ...current, grant, reader: selection && reader ? { grant: reader,
      questions: selection.questions, session: selection.session } : undefined };
  }

  async function managedTrial(task: string, input: unknown, selection?: TrialSession) {
    try {
      const request = parseTrial(input);
      const current = await recheckedTrial(task, selection);
      const contents = candidateContents(current.context, current.rows);
      return runTrial(trialStore(base), contents, request, current.reader, current.grant);
    } catch (error) {
      return trialFailure(input, task, !!selection, error);
    }
  }

  function taskHistoryPin(row: History) {
    return [taskPin(row), row.submissions.map(entry => [entry.revision, entry.raw])];
  }

  function observerEntry(selection: TrialSession, originals: readonly TrialOriginal[]) {
    return bindTrialObserver(base, runtime, selection, originals, async () => {
      const { pin } = await reviewAuthority(selection.task);
      if (history({ task: selection.task })[0]!.task.convention?.pin &&
          (await liveUse(pin)).status === 'raw') throw stale();
      return { pin, grant: await host.tryRead?.observer?.(pin, selection.session) };
    });
  }

  async function run(args: string[], input = '') {
    const action = parseCommand(args, 'managed');
    if (action.workspace && directory(action.workspace) !== base || action.knowledge) throw denied();
    if (action.handoff) throw new Problem('out_of_scope', '跨稿交接须取得双方当前披露授权');
    if (action.command === 'ask') return legacy(args, input);
    if (action.command === 'write' && action.task) return managedWrite(action.task, input, action.recover, action.writeDraft, action.writeOutput);
    if (action.command === 'try-read' && action.task) {
      return action.useCheck ? managedUseCheck(action, input) : managedTrial(action.task, readTrialInput(input));
    }
    if (action.command === 'organize') {
      const { action: step, target, base: from } = parseOrganize(input);
      const allow = async () => {
        const grant = await host.organize?.({ action: step, target, base: from });
        if (!grant?.actor || !grant.scope || 'records' in grant && !(Array.isArray(grant.records) && grant.records.every(id => typeof id === 'string'))) {
          throw new Problem('out_of_scope', '当前未获准组织正式知识');
        }
        return grant;
      };
      const grant = await allow();
      const answer = applyWorkspace({ ...productionRuntime(base, ports), readable: grant.records }, action, input);
      if (!equal(await allow(), grant)) throw stale();
      return answer;
    }
    if (action.command === 'doctor') {
      const execution = productionRuntime(base, ports);
      execution.production.authoringBlocked = true;
      return applyWorkspace(execution, action, input);
    }
    if (action.command === 'init') {
      let config;
      try { config = parseInput(input); } catch { /* The workspace reports configuration errors. */ }
      if (config?.authoring !== undefined || config?.domain !== undefined) throw new Problem('out_of_scope', '受管编写策略须从可信安装取得');
    }
    if (action.task && (action.command === 'read' || action.command === 'resume' && action.independent)) {
      const selection = { task: action.task, item: action.item ?? action.result };
      const pin = taskPin(history(selection)[0]!);
      const grant = await host.grant(pin, 'investigate');
      if (!grant?.actor || !grant.scope) throw new Problem('out_of_scope', '当前未获准读取任务来源');
      const current = history(selection)[0]!;
      if (!equal(taskPin(current), pin)) throw stale();
      const revision = action.result && current.submissions.find(row => row.revision === action.revision);
      if (revision && JSON.parse(revision.raw).authoring === true) {
        return applyWorkspace(await recheckedAuthoring(action.task), action, input, grant);
      }
      if (action.command === 'resume' && action.requestFile === '-') {
        return applyWorkspace(runtime, action, input, grant);
      }
    }
    let control: ConventionChecks | undefined;
    let recheck: PreparedConventionUse[] = [];
    let trialBlocked = false;
    let authoringAuthority: Awaited<ReturnType<typeof writeAuthority>> | undefined;
    if (action.command === 'build') {
      registration();
      const selected = await installation.select();
      const pin = selected.status !== 'raw' && selected.pin === selected.binding.installation &&
        selected.binding.conventionV === conventionsV && selected.binding.processing === state.fingerprint() ? selected.pin : null;
      control = { selected: { pin, projection: host.projection?.version } };
    } else if (action.command === 'submit' && action.task) {
      let body;
      try { body = JSON.parse(input); } catch { /* The workspace validates candidate JSON. */ }
      const uses = parseConventionUses(body?.conventionUses);
      if (uses.length) {
        const rows = history({ task: action.task, item: action.item });
        control = await checks(rows, uses.map(use => ({ ...use, item: action.item! })), true);
      }
    } else if (action.task && !action.independent && !action.uses &&
        ['prepare', 'status', 'resume', 'review'].includes(action.command)) {
      const rows = history({ task: action.task, item: action.item }, action.command !== 'resume');
      if (['prepare', 'review'].includes(action.command) || ports?.sourceCoverage && action.command === 'status') {
        const grant = await host.grant(taskPin(rows[0]!), 'review');
        if (!grant?.actor || !grant.scope) throw denied();
        if (action.command === 'review' && (!action.review?.section || /^\/(?:write|working)/u.test(action.review.section))) {
          authoringAuthority = await writeAuthority(rows, grant);
        }
      }
      const uses = currentUses(rows);
      const prepared = action.command === 'status' ? rows[0]!.prepared?.conventionUses ?? [] : [];
      const needed = [...new Map([...uses, ...prepared].map(use => [canonical(use), use])).values()];
      const checked = await checks(rows, needed, action.command === 'prepare');
      control = checked;
      recheck = checked.recheck;
      trialBlocked = !!recheck.length || action.command === 'review' && !!rows[0]!.task.convention?.pin &&
        (await liveUse(taskPin(rows[0]!))).status === 'raw';
      if (authoringAuthority && !equal(history({ task: action.task }, true).map(taskHistoryPin), rows.map(taskHistoryPin))) throw stale();
    }
    const execution = productionRuntime(base, ports, action.command === 'init');
    if (control) {
      execution.production.conventions = control;
      execution.production.trialBlocked = trialBlocked;
      execution.production.authoringAuthority = authoringAuthority?.binding;
      execution.production.authoringAccess = authoringAuthority?.access;
      execution.production.authoringBlocked = action.command === 'review' && !authoringAuthority;
    }
    let capture: UseCheckCapture | undefined;
    execution.production.captureUseCheck = event => { capture = event; };
    const answer = await withManagedUseCheck(action, workspaceResponse(applyWorkspace(execution, action, input), action), capture);
    if ((action.command === 'resume' || action.command === 'status') && action.task && !action.independent && !action.uses) {
      const pin = taskPin(history({ task: action.task, item: action.item })[0]!);
      const grant = await host.grant(pin, 'investigate');
      if (grant?.actor && grant.scope) {
        const current = await liveUse(pin);
        const convention = current.status === 'raw' ? current : { status: current.status, pin: current.pin };
        return { ...answer, convention, conventionRecheck: recheck.length ? recheck : undefined };
      }
    }
    return answer;
  }

  async function investigate(selection: ConventionTaskSelection, expected: string) {
    const result = await conventions.observe(selection, expected);
    const questions = result.baseline.groups.flatMap(group => group.state === 'needs_more' || group.state === 'conflict'
      ? [{ output: group.identity, question: '请核对原位配置、匹配范围和前驱证据', limits: group.contributions
        .filter(row => row.reason).map(row => row.reason!) }] : []);
    return { ...result, questions, ...(ports?.sourceCoverage ? { coverageUses: observedConventionUses(result.baseline) } : {}) };
  }

  async function guidance(selection: ConventionTaskSelection, expected: string) {
    const observed = await conventions.frame(selection, expected);
    const current = await use(observed.pin, observed.frame);
    if (current.status === 'raw') return current;
    const { context, evidence } = observed.frame;
    const guides = current.guidance.filter(guide => applyScope(guide.scope, Object.keys(context), name => {
      const value = Object.hasOwn(context, name) ? context[name] : undefined;
      if (value?.state === 'known' && value.evidence.length && !summarizeConventionEvidence(evidence, value.evidence).unresolved) return value;
    }).state === 'inside');
    return { status: current.status, pin: current.pin, guidance: guides };
  }

  async function beforeMerge(task: string, key: string) {
    const rows = history({ task }, true);
    const prepared = rows[0]!.prepared;
    if (!prepared || prepared.key !== key) throw stale();
    if (runtime.production.coverage && !prepared.coverage) {
      throw new Problem('stale_input', '来源覆盖要求已启用，请重新核对并准备');
    }
    const uses = prepared.conventionUses ?? [];
    if (!equal(uses, currentUses(rows))) throw stale();
    const grant = await host.grant(taskPin(rows[0]!), 'review');
    if (!grant?.actor || !grant.scope) throw denied();
    const verified = await checks(rows, uses, true);
    const fresh = history({ task }, true);
    if (fresh[0]?.prepared?.key !== key || !equal(uses, currentUses(fresh))) throw stale();
    if (prepared.conventionInput !== conventionPreparationInput(fresh.map(row => advance(row).next), uses)) throw stale();
    for (const [item, entries] of Map.groupBy(uses, entry => entry.item)) {
      const current = fresh.find(row => row.task.item === item)!;
      requireCheckedUses(current, entries, advance(current).next, verified);
    }
    const context = workspaceContext(runtime);
    const inspection = context.check;
    const target = inspection.knowledge;
    if (target.id !== prepared.target || target.ref !== prepared.ref || (target.commit ?? null) !== prepared.base ||
        !['empty', 'resolved'].includes(target.status)) throw stale();
    const loaded = loadTaskContext(context, task, undefined, true);
    if (loaded.gaps.length || !equal(loaded.rows.map(taskHistoryPin), fresh.map(taskHistoryPin))) throw stale();
    const previous = runtime.production.knowledge.pages(loaded.first.task.knowledge);
    const changes = mergeProductionCandidates(loaded.rows, previous, runtime.ports);
    const covered = runtime.production.coverage?.(inspection, loaded.rows, { previous, current: previous, changes });
    const delivery = covered && coverageDelivery(covered);
    const selected = preparationSelection(previous, changes, delivery);
    const records = selected.eligible.map(({ id, path, before, after }) => ({ id, path,
      before: before ? canonicalDigest(before) : null, after: canonicalDigest(after) }));
    if (!equal(records, prepared.changes) || changes.conflicts.length ||
        !equal([...selected.held].sort(), prepared.coverage?.held ?? prepared.held ?? []) ||
        delivery?.fingerprint !== prepared.coverage?.fingerprint || !runtime.production.knowledge.patchIntact(prepared)) {
      throw new Problem('stale_input', '拟采纳组合、来源覆盖或证据已变化，请重新准备');
    }
    return prepared.coverage ? { ...prepared, checkedConventionUses: verified.observed } : prepared;
  }

  return {
    run, investigate, guidance, beforeMerge, conventions,
    write: (task: string, request: WriteRequest, output?: WriteOutputOptions) => managedWrite(task, request, undefined, undefined, output),
    recoverWrite: (task: string, request: string, output?: WriteOutputOptions) => managedWrite(task, undefined, request, undefined, output),
    draftWrite: (task: string, query: WriteDraftQuery = {}) => managedWrite(task, undefined, undefined, query),
    bindTryRead(input: TrialSession) {
      const selection = trialSession(input);
      return Object.freeze({ run: (request: unknown) => managedTrial(selection.task, request, selection) });
    },
    bindTrialObserver(input: TrialObservationSession, originals: readonly TrialOriginal[]) {
      const { read, retain } = observerEntry(trialSession(input), originals);
      return Object.freeze({ read, retain });
    },
    async compareTrial(input: { reader: TrialSession; observer: TrialObservationSession; originals: readonly TrialOriginal[];
        questionId: string; revision: string }) {
      const source = trialSession(input.observer);
      const target = trialSession(input.reader);
      const question = target.questions.find(row => row.id === input.questionId);
      if (source.task !== target.task || source.session === target.session || !question ||
          !source.questions.some(row => equal(row, question))) throw denied();
      const original = await observerEntry(source, input.originals).first(question.id);
      const current = await recheckedTrial(target.task, target);
      const answer = trialFirstAnswer(trialStore(base), candidateContents(current.context, current.rows),
        current.reader!, question.id, input.revision);
      return original && answer ? { status: 'ok' as const, original, answer } : { status: 'pending' as const };
    },
    async coverageImpact(change: CoverageChange) {
      const port = ports?.sourceCoverage?.impact;
      if (!port) throw new Problem('unavailable', '未接入受管来源使用回执');
      return reviewCoverageImpact(port, change);
    },
    async verifyUse(selection: ConventionTaskSelection, dependency: ConventionUseReference) {
      const [use] = parseConventionUses([dependency]);
      return verifyUse(history(selection)[0]!, use!);
    },
  };
}
