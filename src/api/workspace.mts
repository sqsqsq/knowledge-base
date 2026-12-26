import { resolve } from 'node:path';
import { installedReadingTargets } from '../adapters/providers/indexed.mjs';
import { directory, load } from '../adapters/workspace/registration.mjs';
import { question } from '../app/ask.mjs';
import { parseSaved } from '../app/configuration.mjs';
import { workspace as applyWorkspace, type WorkspaceAction } from '../app/production/workspace.mjs';
import { assemble as assembleAccess, installation, installationV2, provider } from './access.mjs';
import { productionRuntime } from './production-runtime.mjs';
import type { Ports } from '../ports/workspace.mjs';
import { workspaceApiVersion, workspaceCompatibility, type WorkspaceVersions } from '../ports/workspace-version.mjs';
import { Problem } from '../shared/values.mjs';
import { parseCommand, workspaceCommands } from './workspace-request.mjs';

export { parseCommand } from './workspace-request.mjs';
export type { Advice, Input, Investigation, Ports, SourceSelection } from '../ports/workspace.mjs';
export type { SourceChange, SourceCoverage, SourceFailure, SourceMember, SourcePin, SourceProvider } from '../ports/source.mjs';
export { ledger as publicationLedger } from '../adapters/publication/ledger.mjs';
export { activate, reading as publicationReader, reconcile, restore, resume, retry, withdraw } from '../publication/release.mjs';
export type { Publication, PublicationChanges, Target as PublicationTarget } from '../publication/contracts.mjs';
export type { PublicationReadback, ReadbackRequest } from '../ports/publication.mjs';
export { applyProjectionDifference, bindPublished, projectAudience, projectPublished, projectionDifference } from '../adapters/publication/enterprise-projection.mjs';
export type { WorkspaceVersions } from '../ports/workspace-version.mjs';

export const capabilities = Object.freeze({
  role: 'workspace', apiVersion: workspaceApiVersion, ...workspaceCompatibility, commands: workspaceCommands,
});

export function negotiate(versions: WorkspaceVersions = {}) {
  const { apiVersion, workspaceFormat, migration } = versions;
  if (apiVersion !== undefined && apiVersion !== capabilities.apiVersion ||
      workspaceFormat !== undefined && workspaceFormat !== capabilities.workspaceFormat ||
      migration !== undefined && migration !== capabilities.migration) {
    return { status: 'unsupported' as const, capabilities };
  }
  return { status: 'ok' as const, capabilities };
}

type Request = ReturnType<typeof parseCommand>;

export function workspace(root: string, action: WorkspaceAction, input?: string, ports?: Ports) {
  return applyWorkspace(productionRuntime(root, ports, action.command === 'init'), action, input);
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
    file: request.file,
    requestFile: request.requestFile,
    run: (input?: string) => execute(root, request, input),
  };
}

export function assemble(root: string, ports: Ports) {
  const base = directory(root);
  if (typeof ports.version !== 'string' || !ports.version.trim()) throw new Error('Missing integration version');
  return (args: string[], input = '') => {
    const request = parseCommand(args);
    if (request.workspace && directory(request.workspace) !== base || request.knowledge) {
      throw new Problem('out_of_scope', '目标不在当前组合范围');
    }
    return execute(base, request, input, ports);
  };
}
