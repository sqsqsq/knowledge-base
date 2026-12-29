import { parseInput, parseSaved, type Configuration, type Registration } from '../configuration.mjs';
import { authoringIdentity, exploreTaskSources, investigate, listTasks, loadWriteScope, type Action, type Context } from './tasks.mjs';
import type { ExplorationAuthority } from './exploration.mjs';
import { canonical, Problem } from '../../shared/values.mjs';
import { choices } from '../../access/judge.mjs';
import { organize, parseOrganize } from '../organize.mjs';
import type { Page, RecordPage } from '../../knowledge/records.mjs';
import type { Ports } from '../../ports/workspace.mjs';
import type { Inspection, Production } from './io.mjs';
import { draftWrite, recoverWrite, writeTask } from './write-service.mjs';
import type { WriteDraftQuery } from '../../ports/authoring.mjs';
import type { WriteOutputOptions } from './write-output.mjs';
import { useCheckV, type UseCheckPage } from '../../ports/use-check.mjs';
import { domainWriteV, handoffCompareV, layoutV, proseV, workingV } from '../../ports/workspace-version.mjs';


export type Migration = { from: string; identity: string; apply: boolean; stopped: boolean; rollback: boolean };
export type WorkspaceAction = Action & { apply: boolean; migration?: Migration; useCheck?: boolean; useCheckPage?: UseCheckPage; probe?: string;
  handoff?: 'page' | 'compare' };
type Knowledge = { id: string; root: string; ref: string; commit: string };
type Selection = { target: string; revision?: string; manifest?: string; items: string[]; preview?: boolean };
type Operation = { result: string; [key: string]: unknown };

export type WorkspaceRuntime = {
  version: string; runtime: string; ports?: Ports; production: Production;
  load(): string | undefined;
  save(previous: string | undefined, registration: string): void;
  inspect(config: Configuration): Inspection;
  sameRoot(old: string, candidate: string): boolean;
  retired(): boolean;
  migrate(options: Migration): Operation;
  /** Cuts formal records to what one audience may read, by the rules of the machine projection. */
  audience?: (pages: Page[], visible: ReadonlySet<string>) => RecordPage[];
  /** Set by a managed host that discloses only part of K to this caller. */
  readable?: readonly string[];
  publish?: (source: Knowledge, selection: Selection) => Operation;
  verify?: (selection: Selection) => Operation;
};

export function workspaceContext(runtime: WorkspaceRuntime): Context {
  if (runtime.retired()) throw new Problem('stale_input', '此工作区已迁移，写端已停用');
  const saved = runtime.load();
  if (saved === undefined) throw new Problem('invalid_arguments', '请先登记工作区');
  const current = parseSaved(saved);
  return { current, check: runtime.inspect(current), version: runtime.version, io: runtime.production, ports: runtime.ports };
}

export function workspaceWrite(runtime: WorkspaceRuntime, task: string, input: unknown, recover?: string, draft?: WriteDraftQuery,
    output?: WriteOutputOptions) {
  const store = runtime.production.state.write;
  if (!store) throw new Problem('unavailable', '当前工作区未接入编写存储');
  const load = (items?: readonly string[]) => loadWriteScope(workspaceContext(runtime), task, items);
  if (draft) return draftWrite(load(draft.item ? [draft.item] : []), draft, output);
  return recover === undefined ? writeTask(store, load, input, output) : recoverWrite(store, load, recover, output);
}

function changes({ sameRoot }: WorkspaceRuntime, current: Registration | undefined, mapping: Configuration) {
  for (const old of current?.sources ?? []) {
    const candidate = mapping.sources.find(source => source.id === old.id);
    if (!candidate || old.kind !== candidate.kind || !sameRoot(old.root, candidate.root)) return undefined;
  }
  if (current?.knowledge) {
    const old = current.knowledge;
    const candidate = mapping.knowledge;
    if (!candidate || old.id !== candidate.id || old.ref !== candidate.ref ||
        !sameRoot(old.root, candidate.root)) return undefined;
  }
  return {
    create: !current,
    sources: mapping.sources.filter(source => !current?.sources.some(old => source.id === old.id)),
    knowledge: current?.knowledge ? null : mapping.knowledge ?? null,
    authoring: mapping.authoring === undefined || canonical(mapping.authoring) === canonical(current?.authoring) ?
      undefined : mapping.authoring,
    ...(mapping.domain === undefined || canonical(mapping.domain) === canonical(current?.domain) ? {} : { domain: mapping.domain }),
  };
}

export function workspace(runtime: WorkspaceRuntime, action: WorkspaceAction, input?: string, originalAuthority?: ExplorationAuthority) {
  const { version, ports, production } = runtime;
  const details = {
    version, runtime: runtime.runtime, capabilities: ['init', 'status', 'doctor', 'build', 'resume', 'read', 'submit',
      ...(production.state.write ? ['write'] : []), 'try-read', 'review', 'prepare', ...(production.knowledge.reading ? ['organize'] : []), 'ask', 'judge', 'migrate'],
    parsers: ['JavaScript/TypeScript', 'Python AST', 'Markdown'], hosts: 'unverified', useCheckV, handoffCompareV, proseV, workingV, layoutV, domainWriteV,
  };
  const { command, apply } = action;
  if (command === 'migrate' && action.migration) return runtime.migrate(action.migration);
  if (runtime.retired()) throw new Problem('stale_input', '此工作区已迁移，写端已停用');
  if (command === 'judge' && !action.task) return { result: 'ok', ...choices() };
  if (command === 'write' && action.task) {
    return workspaceWrite(runtime, action.task, input ?? '', action.recover, action.writeDraft, action.writeOutput);
  }
  if ((command === 'publish' || command === 'verify') && !runtime.publish) {
    throw new Problem('unavailable', '尚未接入受管发布端');
  }
  const previous = runtime.load();
  const current = previous === undefined ? undefined : parseSaved(previous);
  if (command !== 'init') {
    const list = command === 'doctor' || (command === 'status' && !action.task);
    if (!current) {
      if (!list) throw new Problem('invalid_arguments', '请先登记工作区');
      const empty = { result: 'not_initialized', gaps: [], next: 'init' };
      return command === 'doctor' ? { ...empty, ...details, tasks: [] } : empty;
    }
    if (command === 'resume' && action.task && action.independent && action.requestFile === '-') {
      return exploreTaskSources({ current, version, ports, io: production }, runtime.inspect, action.task, input ?? '', originalAuthority);
    }
    const check = runtime.inspect(current);
    const context = { current, check, version, ports, io: production };
    if (command === 'organize') {
      const { knowledge: io } = production;
      if (!io.reading || !runtime.audience) throw new Problem('unavailable', '当前工作区未接入阅读组织');
      if (!current.knowledge) throw new Problem('invalid_arguments', '请先登记知识目标');
      const target = { ...check.knowledge, root: check.knowledgeRoot };
      return organize({ target, pages: io.pages(target), reading: io.reading, patch: io.patch, audience: runtime.audience, allowed: runtime.readable,
        roots: [...check.sourceRoots.values()] }, parseOrganize(input ?? ''));
    }
    if (command === 'publish' || command === 'verify') {
      if (!action.target || command === 'publish' && !action.publishRevision ||
          command === 'verify' && (!!action.publishRevision === !!action.manifest || action.items?.length && action.items.length > 1)) {
        throw new Problem('invalid_arguments', '请指定目标和本次正式版本或候选清单');
      }
      const selection = { target: action.target, revision: action.publishRevision, manifest: action.manifest,
        items: action.items ?? [], preview: action.preview };
      if (command === 'verify') return runtime.verify!(selection);
      if (!current.knowledge || check.knowledge.status !== 'resolved' || !('commit' in check.knowledge) || !check.knowledge.commit) {
        throw new Problem('out_of_scope', '未取得正式知识基线');
      }
      return runtime.publish!({ ...current.knowledge, root: check.knowledgeRoot!, commit: check.knowledge.commit }, selection);
    }
    if (!list) return investigate(context, action, input);
    const { sources, knowledge, gaps } = check;
    const tasks = listTasks(context);
    return { ...details, workspace: current.workspace, result: 'ok', sources, knowledge, gaps, tasks,
      ...(command === 'doctor' && { authoring: { identity: authoringIdentity(context) ?? null } }), next: 'doctor' };
  }

  let proposed: Configuration;
  try {
    proposed = parseInput(input ?? '');
  } catch {
    return { result: 'invalid_arguments', gaps: ['登记配置无效'], next: '请核对格式、来源和知识目标' };
  }
  const { sources, knowledge, gaps, problems, mapping } = runtime.inspect(proposed);
  const report = { ...details, workspace: current?.workspace ?? null, sources, knowledge, gaps };
  if (problems.length) {
    const denied = problems.includes('out_of_scope') || problems.includes('denied');
    const result = denied ? 'out_of_scope' : problems.includes('unreadable') ? 'unavailable' : 'invalid_arguments';
    return { ...report, result, next: '请检查目录边界、访问权限和正式引用' };
  }
  const plan = changes(runtime, current, mapping);
  if (!plan) {
    return { ...report, result: 'configuration_conflict', gaps: ['既有来源或知识目标被移除或改写'], next: '请保留原登记并核对新增项' };
  }
  if (!apply) return { ...report, result: 'preview', changes: plan, next: '请核对范围后明确授权应用' };
  if (!plan.create && !plan.sources.length && !plan.knowledge && plan.authoring === undefined && plan.domain === undefined) {
    return { ...report, result: 'unchanged', changes: plan, next: 'doctor' };
  }
  const identity = current?.workspace ?? production.state.newId();
  const registration: Registration = {
    format: 1, workspace: identity,
    sources: [...(current?.sources ?? []), ...plan.sources],
    knowledge: current?.knowledge ?? plan.knowledge ?? undefined,
    authoring: plan.authoring === undefined ? current?.authoring : plan.authoring,
    domain: plan.domain === undefined ? current?.domain : plan.domain,
  };
  runtime.save(previous, JSON.stringify(registration, null, 2) + '\n');
  return { ...report, workspace: identity, result: 'applied', changes: plan, next: 'doctor' };
}
