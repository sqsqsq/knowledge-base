import { trialStore } from '../adapters/workspace/try-read-store.mjs';
import { loadTaskContext } from '../app/production/tasks.mjs';
import { workspaceContext, type WorkspaceRuntime } from '../app/production/workspace.mjs';
import { parseTrial, runTrial, trialFailure, validateTrialQuestions } from './try-read.mjs';
import { candidateContents, requireTrialTarget } from '../app/production/try-read-view.mjs';
import type { TrialSession } from '../ports/try-read.mjs';
import { Problem } from '../shared/values.mjs';

export function trialSession(selection: TrialSession): TrialSession {
  if (!selection?.task?.trim() || !selection.session?.trim() || !validateTrialQuestions(selection.questions)) {
    throw new Problem('invalid_arguments', '需要固定任务、隔离会话和试读题面');
  }
  return structuredClone(selection);
}

export function readTrialInput(input: string): unknown {
  try {
    return JSON.parse(input);
  } catch {
    return null;
  }
}

export function loadTrialContext(runtime: WorkspaceRuntime, task: string) {
  const context = workspaceContext(runtime);
  const { rows, first, gaps } = loadTaskContext(context, task, undefined, true);
  requireTrialTarget(first);
  if (gaps.length) throw new Problem('stale_input', '任务输入已变化');
  for (const [index, source] of first.task.sources.entries()) {
    context.io.sources.recheck(first.task, source, { phase: 'ready', source: index, cursor: 0 }, true);
  }
  return { context, first, rows };
}

export function localTryRead(root: string, runtime: WorkspaceRuntime, task: string, input: unknown) {
  try {
    const request = parseTrial(input);
    const { context, rows, first } = loadTrialContext(runtime, task);
    if (first.task.convention?.pin) throw new Problem('out_of_scope', '试读须通过受管工作区复核当前约定');
    return runTrial(trialStore(root), candidateContents(context, rows), request);
  } catch (error) {
    return trialFailure(input, task, false, error);
  }
}
