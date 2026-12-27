import type { ConventionUseReference } from '../../ports/convention-installation.mjs';
import { parseIdentity } from '../../knowledge/conventions/format.mjs';
import { canonical, digest, Problem } from '../../shared/values.mjs';
import type { advance, History } from './item.mjs';

export type TaskConvention = { pin: string | null; projection?: string };
export type PreparedConventionUse = ConventionUseReference & { item: string };
export type ConventionChecks = { selected?: TaskConvention; verified?: ReadonlySet<string> };
type Step = ReturnType<typeof advance>['next'];

export function parseConventionUses(value: unknown): ConventionUseReference[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Problem('invalid_arguments', '技术约定使用引用必须为列表');
  return value.map(row => {
    if (!row || typeof row !== 'object' || Object.keys(row).some(key => key !== 'receipt' && key !== 'output') ||
        typeof row.receipt !== 'string' || !/^[a-f0-9]{64}$/.test(row.receipt)) {
      throw new Problem('invalid_arguments', '技术约定使用引用无效');
    }
    return { receipt: row.receipt, output: parseIdentity(row.output) };
  });
}

export function conventionCheckKey(history: History, use: ConventionUseReference, step: Step) {
  const { workspace, task, item, convention, guide } = history.task;
  return canonical([workspace, task, item, convention, guide, step.input, step.revision, use.receipt, use.output]);
}

export function conventionPreparationInput(steps: readonly Step[], uses: readonly PreparedConventionUse[]) {
  return digest(canonical([steps.map(({ item, input, revision }) => [item, input, revision]), uses]));
}

export function checkedUses(history: History, uses: readonly ConventionUseReference[], step: Step, checks?: ConventionChecks) {
  if (!uses.length) return true;
  return !!history.task.convention?.pin && uses.every(use => checks?.verified?.has(conventionCheckKey(history, use, step)));
}

export function requireCheckedUses(history: History, uses: readonly ConventionUseReference[], step: Step, checks?: ConventionChecks) {
  if (!checkedUses(history, uses, step, checks)) {
    throw new Problem('stale_input', '技术约定使用资格或证据待重查，请复核相应输出或从原文重新调查');
  }
}
