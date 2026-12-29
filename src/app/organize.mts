import type { Page, RecordPage } from '../knowledge/records.mjs';
import type { Layout, Unassigned } from '../knowledge/projection/layout.mjs';
import { compileLayout, parseLayout } from '../knowledge/projection/layout.mjs';
import type { ReadingInput, ReadingPlan, ReadingStore, ReadingTarget } from '../ports/layout.mjs';
import type { DomainRow } from '../ports/domain.mjs';
import { object } from '../knowledge/model/semantics.mjs';
import { canonical, digest, Problem } from '../shared/values.mjs';
import type { Prepared, Target } from './production/io.mjs';

export const organizeV = 'kb.organize/1';
export type OrganizeRequest = { format: typeof organizeV; action: 'preview' | 'prepare' | 'verify'; target: string; base: string | null;
  layout?: Layout; previewDigest?: string; preparation?: string; records?: string[] };
export type OrganizeContext = { target: Target; pages: Page[]; reading: ReadingStore; roots: string[];
  patch(target: Target, pages: Page[], changes: [], sources: string[], reading: ReadingPlan): Prepared;
  /** The records this caller may see. Absent means the whole registered K. A request can only narrow it. */
  allowed?: readonly string[];
  audience(pages: Page[], visible: ReadonlySet<string>): RecordPage[] };

const invalid = (text: string) => new Problem('invalid_arguments', text);
const rows = 100;

export function parseOrganize(input: string): OrganizeRequest {
  let value: unknown;
  try { value = JSON.parse(input); } catch { throw invalid('组织请求须为 JSON 对象'); }
  if (!object(value) || value.format !== organizeV) throw invalid('组织请求须声明 format 为 ' + organizeV);
  const { action } = value;
  const optional = { preview: ['layout', 'records'], prepare: ['layout', 'previewDigest'], verify: ['preparation'] };
  if (action !== 'preview' && action !== 'prepare' && action !== 'verify') throw invalid('action 为 preview、prepare 或 verify');
  const extra = Object.keys(value).filter(key => !['format', 'action', 'target', 'base', ...optional[action]].includes(key));
  if (extra.length) throw invalid(action + ' 不支持字段 ' + extra.join('、'));
  if (typeof value.target !== 'string' || !value.target || value.base !== null && !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(String(value.base))) {
    throw invalid('请写明已登记的知识目标 target，以及 doctor 返回的 knowledge.commit 作为 base。空仓的 base 为 null');
  }
  for (const key of ['previewDigest', 'preparation']) if (value[key] !== undefined && !/^[a-f0-9]{64}$/.test(String(value[key]))) throw invalid(key + ' 无效');
  if (action === 'prepare' && value.previewDigest === undefined) throw invalid('请先预览，再带 previewDigest 准备');
  if (value.records !== undefined && (!Array.isArray(value.records) || !value.records.length || !value.records.every(id => typeof id === 'string' && id))) {
    throw invalid('records 为正式记录编号的数组');
  }
  if (value.layout !== undefined) {
    const { layout, problems } = parseLayout(value.layout);
    if (!layout) throw invalid('组织方案有误。' + problems.slice(0, 8).map(row => row.at + ' ' + row.text).join('；'));
  }
  return value as OrganizeRequest;
}

const some = <T,>(items: T[]) => items.length > rows ? { items: items.slice(0, rows), total: items.length } : { items, total: items.length };
/** Binds what was previewed: the layout, the base, every file, and the records that came along. */
export const readingKey = (target: ReadingTarget, plan: ReadingPlan, records: { id: string; after: RecordPage }[] = []) => digest(canonical([organizeV, target.id,
  target.ref, target.commit ?? null, plan.layout, plan.changes.map(row => [row.path, row.op, row.before, row.after]), plan.conflicts.map(row => row.path),
  plan.problems, records.map(row => [row.id, digest(canonical(row.after))])]));

/** The part of a plan a person decides on, kept to a size an agent can read in one go. The rest is in the preview folder. */
export function readingReport(plan: ReadingPlan) {
  const why = (row: Unassigned) => ({ ...row, reason: row.undecided ? '多个阅读页都选中了它，请指定一处' : row.clauses || row.body ? '同一记录有内容尚未安排' : '尚未安排' });
  const count = (op: string) => plan.changes.filter(row => row.op === op && !row.from).length;
  return {
    layout: { source: plan.source, root: plan.layout.root, digest: digest(canonical(plan.layout)), ...(plan.source === 'suggested' && { suggestion: plan.layout }) },
    tree: some(plan.tree), summary: { pages: plan.pages.size, add: count('add'), update: count('update'), remove: count('remove'),
      moved: plan.changes.filter(row => row.from).length },
    files: some(plan.changes.map(({ path, op, kind, from }) => ({ path, op, kind, ...(from && { from }) }))),
    problems: plan.problems, conflicts: plan.conflicts, unassigned: some(plan.unassigned.map(why)), home: plan.home,
  };
}

function samples(plan: { tree: ReadingPlan['tree']; pages: ReadonlyMap<string, string> }) {
  const paths = [plan.tree.find(row => row.entry)?.path].filter((path): path is string => !!path);
  return paths.map(path => { const text = plan.pages.get(path)!; return { path, text: text.slice(0, 4000), ...(text.length > 4000 && { cut: true }) }; });
}

export function organize(context: OrganizeContext, request: OrganizeRequest) {
  const { target, pages, reading } = context;
  if (request.target !== target.id) throw new Problem('out_of_scope', '知识目标未在本工作区登记');
  if (!['resolved', 'empty'].includes(target.status) || !target.root) throw new Problem('unavailable', '当前不能读取正式知识');
  const base = target.commit ?? null;
  if (request.base !== base && request.action !== 'verify') throw new Problem('stale_input', '正式基线已是 ' + (base ?? '空仓') + '，请重新预览');
  const allowed = context.allowed && new Set(context.allowed);
  const frame = { target: target.id, base };
  if (request.action === 'verify') {
    if (allowed) throw new Problem('out_of_scope', '当前授权不含整份正式知识，不能核对整仓');
    const prepared = request.preparation === undefined ? undefined : reading.prepared(request.preparation);
    if (request.preparation !== undefined && !prepared) throw new Problem('out_of_scope', '没有这份含阅读文件的准备');
    if (prepared && (prepared.target !== target.id || prepared.ref !== target.ref)) throw new Problem('stale_input', '准备属于另一个知识目标');
    const records = prepared?.records.map(row => {
      const current = pages.find(page => page.record.id === row.id);
      const hash = current ? digest(canonical(current.record)) : null;
      return { id: row.id, status: hash === row.after ? 'visible' : hash === row.before ? 'not_seen' : 'modified' };
    });
    const { files, stale, ...result } = reading.check(target, pages, prepared);
    return { result: 'ok', action: 'verify', ...frame, knowledge: records?.length ? { result: records.every(row => row.status === 'visible') ? 'visible' :
      records.every(row => row.status === 'not_seen') ? 'not_seen' : records.some(row => row.status === 'modified') ? 'modified' : 'partial', records }
      : { result: 'not_applicable', text: '本次只涉及阅读组织，不产生知识采纳' },
      reading: { ...result, files: files && some(files), stale: some(stale) },
      next: result.result === 'aligned' ? '目录与正式知识一致' : stale.length ? '阅读页与当前正式知识不一致，请重新预览并准备' : '请核对列出的差异' };
  }
  const wanted = request.records?.filter(id => !allowed || allowed.has(id)) ?? (allowed && [...allowed]);
  if (request.action === 'preview' && wanted) return copy(context, request, new Set(wanted), frame);
  if (allowed) throw new Problem('out_of_scope', '当前授权只允许按受众生成副本，不能准备整仓改动');
  const plan = reading.plan({ target, pages, layout: request.layout });
  const previewDigest = readingKey(target, plan);
  if (request.action === 'preview') {
    const place = reading.preview(previewDigest, new Map([...pages.map(page => [page.path, page.text!] as const), ...plan.guides, ...plan.pages]));
    return { result: 'ok', action: 'preview', ...frame, previewDigest, preview: { at: place, open: place + '/' + plan.layout.root + '/README.md' },
      ...readingReport(plan), samples: samples(plan),
      next: plan.problems.length ? '请按 problems 修正组织方案后重新预览' : plan.source === 'suggested' ?
        '这是按现有关系给出的建议，请和负责人确认名称、归属与顺序，把确认后的方案放入 layout 再预览' :
        plan.changes.length ? '确认目录与样页后，带同一 layout 与 previewDigest 执行 prepare' : '目录已与正式知识一致' };
  }
  if (plan.source === 'suggested') throw invalid('还没有组织方案。请把确认后的方案放入 layout');
  if (previewDigest !== request.previewDigest) throw new Problem('stale_input', '方案、基线或现有文件与预览时不同，请重新预览');
  if (plan.problems.length) throw invalid('组织方案仍有问题。' + plan.problems.slice(0, 8).map(row => row.at + ' ' + row.text).join('；'));
  if (!plan.changes.length) return { result: 'unchanged', action: 'prepare', ...frame, conflicts: plan.conflicts, next: plan.conflicts.some(row => row.why !== 'extra') ?
    '本次没有可以送审的文件，但有 ' + plan.conflicts.length + ' 处冲突使阅读页不能更新，请先处理 conflicts' : '没有需要送审的改动' };
  const { key: preparation, patch, reading: attached } = context.patch(target, pages, [], context.roots, plan);
  return { result: 'prepared', action: 'prepare', ...frame, preparation, patch, knowledge: { result: 'not_applicable' },
    summary: readingReport(plan).summary, files: some(attached!.files.map(({ path, op, from }) => ({ path, op, ...(from && { from }) }))),
    conflicts: plan.conflicts, next: '提交既有评审流程。合入后用 verify 带 preparation 核对' };
}

/** A separate tree for readers who may not open the whole K. It holds no formal files, declaration, or history. */
function copy({ target, pages, reading, audience, allowed }: OrganizeContext, request: OrganizeRequest, wanted: ReadonlySet<string>, frame: object) {
  const layout = request.layout ?? reading.adopted(target).layout;
  if (!layout) throw invalid('按受众生成副本需要已确认的组织方案');
  const records = audience(pages, wanted);
  const made = readingCopy(records, layout, undefined, reading.judged(target, pages, records));
  const previewDigest = digest(canonical([organizeV, 'copy', target.id, target.commit ?? null, [...made.files]]));
  const place = reading.preview(previewDigest, made.files);
  return { result: 'ok', action: 'preview', delivery: 'copy', ...frame, previewDigest, preview: { at: place, open: place + '/' + layout.root + '/README.md' },
    tree: some(made.tree), summary: { pages: made.files.size, records: records.filter(row => row.type !== 'Evidence').length },
    // Someone who may see only part of K is not told how much the rest is.
    ...(allowed ? {} : { withheld: made.withheld }), samples: samples({ tree: made.tree, pages: made.files }),
    next: '这是独立副本，不含正式文件与组织方案。请按受众再核一次栏目和页名，交付走原有流程' };
}

/** For a host that already holds the audience's own projection of the records. */
export function readingCopy(records: RecordPage[], declared: unknown, guides: ReadonlyMap<string, string> = new Map(), judged: readonly DomainRow[] = []) {
  const { layout, problems } = parseLayout(declared);
  if (!layout) throw invalid('组织方案有误。' + problems.slice(0, 8).map(row => row.at + ' ' + row.text).join('；'));
  const { files, tree, problems: left } = compileLayout({ records, layout, paths: new Map(), guides, limited: true, judged });
  for (const [path, text] of guides) if (layout.nodes.some(node => node.guides?.includes(path))) files.set(path, text);
  // What the declaration names but this audience cannot see stays with the person preparing the copy.
  return { files, tree, withheld: { references: left.filter(row => row.kind === 'missing' || row.kind === 'guide').length } };
}

/** The reading files that belong with one task's prepared records, or a reason they are left out. */
export function taskReading(reading: ReadingStore | undefined, input: ReadingInput): { plan?: ReadingPlan; gap?: string } {
  if (!reading) return {};
  const adopted = reading.adopted(input.target);
  if (!input.layout && adopted.text === undefined) return {};
  if (!input.layout && !adopted.layout) return { gap: '现有组织方案不能读取，本次只准备知识记录' };
  const plan = reading.plan(input);
  const broken = plan.problems.some(row => row.kind !== 'missing' && row.kind !== 'guide');
  return broken ? { gap: '组织方案有冲突，本次只准备知识记录，请用 organize preview 查看' } : { plan };
}
