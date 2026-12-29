import type { SourceContrast, WriteItem, WriteStatus } from '../../ports/authoring.mjs';
import { sampleContrast } from './authoring-source-contrast.mjs';
import { canonicalDigest, Problem } from '../../shared/values.mjs';
import { describeReviewSection, reviewPage, validateReviewOutput, type ReviewOutput } from './review-output.mjs';

export type WriteOutputOptions = ReviewOutput & { at?: string };

export function validateWriteOutput(options: WriteOutputOptions, readOnly: boolean) {
  validateReviewOutput(options);
  if (!readOnly && options.section || options.at !== undefined &&
      (!options.section || typeof options.at !== 'string' || !/^[a-f0-9]{64}$/.test(options.at))) {
    throw new Problem('invalid_arguments', '分段仅用于恢复或预演，明细版须与分段一起使用');
  }
}

type WriteReport = {
  workspace: string; task: string; request: string; at: string; revision: string; result: string;
  items: WriteItem[]; gaps: string[]; replay?: boolean; continuable?: boolean;
  sourceContrast?: SourceContrast[];
  carries?: object[]; domain?: object[];
  groups?: { steps: unknown[] }[]; changes: { conflicts: unknown[]; pending: unknown[] };
  checks: object; delta: unknown[]; original?: object;
};

const itemLimit = 40;

function keyItems(items: WriteItem[]) {
  const itemCounts: Partial<Record<WriteStatus, number>> = {};
  const errors: number[] = [], other: number[] = [];
  for (const [index, { status }] of items.entries()) {
    itemCounts[status] = (itemCounts[status] ?? 0) + 1;
    const chosen = ['saved', 'unchanged', 'preview'].includes(status) ? other : errors;
    if (chosen.length < itemLimit) chosen.push(index);
  }
  return { itemCounts, items: [...errors, ...other].slice(0, itemLimit).map(index => {
    const { id, group, status, ref, reason, item, choices } = items[index]!;
    let excerpt = false;
    function brief(value: string | undefined, limit: number) {
      if (value === undefined || value.length <= limit) return value;
      excerpt = true;
      return value.slice(0, limit).toWellFormed() + '…';
    }
    const key = { index, id: brief(id, 128), group: brief(group, 128), status,
      item: brief(item, 128), reason: brief(reason, 384) };
    if (ref && ref.length > 128) excerpt = true;
    return { ...key, ref: ref && ref.length <= 128 ? ref : undefined, excerpt: excerpt || undefined,
      choiceCount: choices?.length || undefined };
  }) };
}

export function writeOutput<T extends WriteReport>(report: T, options: WriteOutputOptions, input: string) {
  if (!options.summary && !options.section) return report.sourceContrast
    ? { ...report, sourceContrast: report.sourceContrast.map(row => sampleContrast(row, 8)) } : report;
  const { workspace, task, request, at, revision, result, replay, continuable, original, ...details } = report;
  const view = canonicalDigest(['kb.write-details/1', workspace, task, request, at, revision, result, continuable, input, details]);
  const envelope = { workspace, task, request, at, revision, result, replay,
    saved: report.groups?.some(group => group.steps.length > 0) ?? false,
    continuable: continuable ?? at === revision, hasGaps: report.gaps.length > 0, gapCount: report.gaps.length };
  if (options.section) {
    if (/^\/sourceContrast(?:\/|$)/.test(options.section) && report.continuable === false) {
      throw new Problem('stale_input', '旧回执的编写修订已变化。请用 write <任务> --draft --section /sourceContrast 查看当前对照');
    }
    if (options.at && options.at !== view) throw new Problem('stale_input', '编写明细或范围已变化，请重新取摘要');
    if (!/^\/(items|domain|gaps|groups|checks|changes|delta|original|sourceContrast)(\/|$)/.test(options.section)) {
      throw new Problem('invalid_arguments', '编写回执分段不存在');
    }
    const page = reviewPage({ ...report }, { ...options, section: options.section }, view);
    return { ...envelope, writeDetails: page.review };
  }
  const sections = [describeReviewSection('/items', report.items), ...(report.domain ? [describeReviewSection('/domain', report.domain)] : []), describeReviewSection('/gaps', report.gaps),
    ...(report.groups ? [describeReviewSection('/groups', report.groups)] : []),
    describeReviewSection('/checks', report.checks), describeReviewSection('/changes', report.changes),
    describeReviewSection('/changes/conflicts', report.changes.conflicts), describeReviewSection('/changes/pending', report.changes.pending),
    describeReviewSection('/delta', report.delta), ...(original ? [describeReviewSection('/original', original)] : [])];
  const featured = report.sourceContrast?.find(contrast => contrast.paths.length) ?? report.sourceContrast?.[0];
  if (report.sourceContrast) sections.push(describeReviewSection('/sourceContrast', report.sourceContrast));
  const sourceContrast = featured && [sampleContrast(featured, 2)];
  return { ...envelope, ...keyItems(report.items), ...(sourceContrast ? { sourceContrast } : {}), ...(report.carries ? { carries: report.carries.slice(0, itemLimit) } : {}), ...(report.domain ? { domain: report.domain.slice(0, itemLimit) } : {}), writeDetails: { mode: 'summary' as const, revision: view, sections } };
}
