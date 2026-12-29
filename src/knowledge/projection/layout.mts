import type { RecordPage } from '../records.mjs';
import type { DomainRow } from '../../ports/domain.mjs';
import { readingPages, type Section } from './reading-page.mjs';

/** The reviewed declaration K keeps outside its formal records. It names places; it never carries knowledge. */
export type LayoutMember = { record: string; clause?: string };
export type LayoutSelect = { type: string } | { rel: string; to: string };
export type LayoutNode = { id: string; title: string; children: string[]; guides?: string[] };
export type LayoutEntry = { id: string; title: string; home: string; links?: string[]; members?: LayoutMember[];
  select?: LayoutSelect[]; exclude?: { record: string }[] };
export type Layout = { format: 'kb.layout/1'; root: string; template: 'basic/1'; views: string[]; nodes: LayoutNode[];
  entries: LayoutEntry[] };
export type LayoutProblem = { kind: 'declaration' | 'missing' | 'duplicate' | 'contradiction' | 'cycle' | 'path' | 'guide';
  at: string; text: string };
export type Unassigned = { record: string; name: string; type: string; clauses?: string[]; body?: true; near: string[]; undecided?: string[] };
export type LayoutTree = { path: string; title: string; node?: string; entry?: string }[];
export type Reading = { files: Map<string, string>; problems: LayoutProblem[]; unassigned: Unassigned[]; tree: LayoutTree;
  members: Map<string, string[]> };

export const layoutPath = 'kb-layout/layout.json';
const unsorted = '待归类';
/** Windows stops at 260 characters by default, and a checkout needs room for its own folder. */
const longest = 180;
const less = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
export const pathKey = (path: string) => path.normalize('NFC').toLowerCase();
const portable = /^[\p{L}\p{N}_-][\p{L}\p{N}_.-]*$/u;
const reserved = /^(?:con|prn|aux|nul|com[\d¹²³]|lpt[\d¹²³]|readme)(?:\.|$)/i;

/** One path segment for a title, or undefined when nothing portable remains. */
function segment(title: string) {
  const name = title.normalize('NFC').replace(/[^\p{L}\p{N}_.-]+/gu, '-').replace(/^[-.]+|[-.]+$/g, '');
  return portable.test(name) && !reserved.test(name) && name.length <= 80 ? name : undefined;
}

export function safePath(path: unknown): path is string {
  return typeof path === 'string' && path.length <= 400 && path.normalize('NFC') === path &&
    path.split('/').every(part => portable.test(part) && !part.endsWith('.') && !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part));
}

const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const word = (value: unknown): value is string => typeof value === 'string' && value.trim() === value && !!value && value.length <= 200 &&
  !/[\x00-\x1f]/.test(value);

export function parseLayout(value: unknown): { layout?: Layout; problems: LayoutProblem[] } {
  const problems: LayoutProblem[] = [];
  const fail = (at: string, text: string) => { problems.push({ kind: 'declaration', at, text }); };
  function shape(item: unknown, at: string, required: string[], optional: string[] = []): item is Record<string, unknown> {
    if (!plain(item)) { fail(at, '应为对象'); return false; }
    for (const key of required) if (!Object.hasOwn(item, key)) fail(at + '.' + key, '缺少此字段');
    for (const key of Object.keys(item)) if (![...required, ...optional].includes(key)) fail(at + '.' + key, '当前版本不支持此字段');
    return true;
  }
  const words = (item: unknown, at: string) => {
    if (!Array.isArray(item) || !item.every(word)) fail(at, '应为非空文字的数组');
    else if (new Set(item).size !== item.length) fail(at, '同一项写了多次');
  };
  if (!shape(value, 'layout', ['format', 'root', 'template', 'views', 'nodes', 'entries'])) return { problems };
  if (value.format !== 'kb.layout/1') fail('layout.format', '当前只支持 kb.layout/1');
  if (value.template !== 'basic/1') fail('layout.template', '当前只支持 basic/1');
  if (!safePath(value.root) || ['kb', 'kb-layout', '.git', '.kb'].includes(pathKey(String(value.root).split('/')[0]!))) {
    fail('layout.root', '阅读目录须为仓内相对路径，并避开 kb 与 kb-layout');
  }
  words(value.views, 'layout.views');
  const list = (key: 'nodes' | 'entries') => {
    if (Array.isArray(value[key]) && value[key].length <= 5000) return value[key] as unknown[];
    fail('layout.' + key, '应为数组，最多 5000 项');
    return [];
  };
  const named = (row: Record<string, unknown>, at: string) => {
    if (!word(row.id)) fail(at + '.id', '需要稳定编号');
    if (!word(row.title)) fail(at + '.title', '需要标题');
    else if (!segment(row.title)) fail(at + '.title', '标题不能用作文件名，请换一个名称');
  };
  list('nodes').forEach((row, index) => {
    const at = 'nodes[' + index + ']';
    if (!shape(row, at, ['id', 'title', 'children'], ['guides'])) return;
    named(row, at);
    words(row.children, at + '.children');
    if (row.guides !== undefined) {
      words(row.guides, at + '.guides');
      if (Array.isArray(row.guides)) row.guides.forEach((path, i) => {
        if (!safePath(path) || !/\.md$/i.test(path)) fail(at + '.guides[' + i + ']', '导读须为仓内 Markdown 的相对路径');
      });
    }
  });
  list('entries').forEach((row, index) => {
    const at = 'entries[' + index + ']';
    if (!shape(row, at, ['id', 'title', 'home'], ['links', 'members', 'select', 'exclude'])) return;
    named(row, at);
    if (!word(row.home)) fail(at + '.home', '需要一个主阅读位置');
    if (row.links !== undefined) words(row.links, at + '.links');
    const rows = (key: 'members' | 'select' | 'exclude', valid: (item: Record<string, unknown>) => boolean, hint: string) => {
      const items = row[key];
      if (items === undefined) return;
      if (!Array.isArray(items) || !items.every(item => plain(item) && Object.values(item).every(word) && valid(item))) {
        fail(at + '.' + key, hint);
      }
    };
    const keys = (item: object) => Object.keys(item).sort().join();
    rows('members', item => ['record', 'clause,record'].includes(keys(item)), '每项写 record，可另加 clause');
    rows('exclude', item => keys(item) === 'record', '每项只写 record');
    rows('select', item => ['type', 'rel,to'].includes(keys(item)), '每项写 type，或同时写 rel 与 to');
    if (row.members === undefined && row.select === undefined) fail(at, '需要 members 或 select');
  });
  return problems.length ? { problems } : { layout: value as Layout, problems };
}

type Placed = { entry: LayoutEntry; path: string };
export type CompileInput = { records: RecordPage[]; layout: Layout; paths: ReadonlyMap<string, string>;
  guides: ReadonlyMap<string, string>; limited?: boolean; judged?: readonly DomainRow[] };

const hasBody = (record: RecordPage) => !record.claims?.length ||
  !!(record.fields?.length || record.links?.length || record.states?.length || record.scenarios?.length || record.key);
const matches = (record: RecordPage, rule: LayoutSelect) => 'type' in rule ? record.type === rule.type :
  !!record.links?.some(link => link.rel === rule.rel && link.to === rule.to) ||
  rule.rel === 'controls' && record.controls === rule.to || rule.rel === 'applies_to' && [record.applies_to ?? []].flat().includes(rule.to);

/** Generates the whole managed tree from one set of formal records. The same input always gives the same bytes. */
export function compileLayout({ records, layout, paths, guides, limited = false, judged = [] }: CompileInput): Reading {
  const problems: LayoutProblem[] = [];
  const report = (kind: LayoutProblem['kind'], at: string, text: string) => { problems.push({ kind, at, text }); };
  const visible = records.filter(record => record.type !== 'Evidence').sort((a, b) => less(a.id, b.id));
  const byId = new Map(visible.map(record => [record.id, record]));

  const nodes = new Map<string, LayoutNode>();
  layout.nodes.forEach((node, index) => {
    if (nodes.has(node.id)) report('duplicate', 'nodes[' + index + '].id', '节点编号 ' + node.id + ' 重复');
    else nodes.set(node.id, node);
  });
  const parent = new Map<string, string | null>();
  const place = (id: string, owner: string | null, at: string) => {
    if (!nodes.has(id)) report('missing', at, '没有节点 ' + id);
    else if (parent.has(id)) report('duplicate', at, '节点 ' + id + ' 已有上级，只能保留一处');
    else parent.set(id, owner);
  };
  layout.views.forEach((id, index) => place(id, null, 'views[' + index + ']'));
  for (const node of nodes.values()) node.children.forEach((id, index) => place(id, node.id, node.id + '.children[' + index + ']'));

  const directory = new Map<string, string>();
  const used = new Map<string, string>();
  const claim = (path: string, at: string) => {
    const key = pathKey(path);
    if (path.length > longest) report('path', at, '路径长 ' + path.length + ' 个字符，超过 ' + longest + ' 后部分系统不能检出，请缩短标题或减少层级');
    if (used.has(key)) { report('path', at, '与 ' + used.get(key) + ' 落在同一路径 ' + path + '，请改一个标题'); return false; }
    used.set(key, at);
    return true;
  };
  const order: LayoutNode[] = [];
  (function walk(ids: string[], base: string, depth: number) {
    for (const id of ids) {
      const node = nodes.get(id);
      if (!node || directory.has(id)) continue;
      const path = base + '/' + segment(node.title);
      if (depth > 12) { report('path', id, '层级超过 12 层'); continue; }
      if (!claim(path, id)) continue;
      directory.set(id, path);
      order.push(node);
      walk(node.children.filter(child => parent.get(child) === id), path, depth + 1);
    }
  })(layout.views, layout.root, 1);
  for (const id of nodes.keys()) if (!directory.has(id) && !problems.some(problem => problem.at === id)) {
    report(parent.has(id) ? 'cycle' : 'missing', id, parent.has(id) ? '节点的上下级成环或上级无效' : '节点未列入 views 或任何上级');
  }

  // Explicit placement first. One unit of content has one page; everything else links to it.
  const homes = new Map<string, Placed>();
  const placed: Placed[] = [];
  const whole = new Map<string, Placed>();
  const ids = new Set<string>();
  layout.entries.forEach((entry, index) => {
    const at = 'entries[' + index + ']';
    if (ids.has(entry.id)) report('duplicate', at + '.id', '阅读页编号 ' + entry.id + ' 重复');
    ids.add(entry.id);
    const base = directory.get(entry.home);
    if (!base) { report('missing', at + '.home', '没有可用的节点 ' + entry.home); return; }
    const path = base + '/' + segment(entry.title) + '.md';
    if (!claim(path, at)) return;
    const item = { entry, path };
    placed.push(item);
    const excluded = new Set(entry.exclude?.map(row => row.record));
    (entry.members ?? []).forEach((member, position) => {
      const spot = at + '.members[' + position + ']';
      const record = byId.get(member.record);
      if (!record) { report('missing', spot, '本次范围内没有记录 ' + member.record); return; }
      if (excluded.has(member.record)) { report('contradiction', spot, member.record + ' 同时写在 members 与 exclude'); return; }
      const units = member.clause === undefined ? [...hasBody(record) ? [record.id] : [], ...(record.claims ?? []).map(row => record.id + '/' + row.id)]
        : record.claims?.some(row => row.id === member.clause) ? [record.id + '/' + member.clause] : [];
      if (!units.length) { report('missing', spot, member.record + ' 没有条款 ' + member.clause); return; }
      const taken = units.find(unit => homes.has(unit));
      if (taken) { report('duplicate', spot, taken + ' 的正文已在“' + homes.get(taken)!.entry.title + '”，其他位置请用 links'); return; }
      for (const unit of units) homes.set(unit, item);
      if (member.clause === undefined) whole.set(record.id, item);
    });
  });
  const wanted = new Map<string, Placed[]>();
  for (const item of placed) for (const rule of item.entry.select ?? []) for (const record of visible) {
    if (!matches(record, rule) || item.entry.exclude?.some(row => row.record === record.id)) continue;
    const rows = wanted.get(record.id) ?? [];
    if (!rows.includes(item)) wanted.set(record.id, [...rows, item]);
  }
  for (const [id, candidates] of wanted) {
    const record = byId.get(id)!;
    const units = [...hasBody(record) ? [id] : [], ...(record.claims ?? []).map(row => id + '/' + row.id)];
    if (candidates.length !== 1 || units.some(unit => homes.has(unit))) continue;
    for (const unit of units) homes.set(unit, candidates[0]!);
    whole.set(id, candidates[0]!);
  }

  // What was left out stays findable, clause by clause.
  const unassigned: Unassigned[] = [];
  for (const record of visible) {
    const clauses = (record.claims ?? []).filter(row => !homes.has(record.id + '/' + row.id)).map(row => row.id);
    const body = hasBody(record) && !homes.has(record.id);
    if (!clauses.length && !body) continue;
    const related = [record.id, ...(record.claims ?? []).map(row => record.id + '/' + row.id), record.controls,
      ...[record.applies_to ?? []].flat(), ...(record.links ?? []).map(link => link.to)];
    const near = [...new Set(related.flatMap(id => id && homes.get(id)?.entry.id || []))];
    const undecided = wanted.get(record.id)?.length! > 1 ? wanted.get(record.id)!.map(item => item.entry.id) : undefined;
    const partial = clauses.length !== (record.claims?.length ?? 0) || hasBody(record) && !body;
    unassigned.push({ record: record.id, name: record.name, type: record.type, ...(partial && clauses.length ? { clauses } : {}),
      ...(partial && body ? { body } : {}), near, ...(undecided && { undecided }) });
  }

  for (const node of order) node.guides?.forEach((path, index) => {
    const inside = pathKey(path).startsWith(pathKey(layout.root) + '/') || /^kb(?:-layout)?\//i.test(path);
    if (inside || !guides.has(path)) {
      report('guide', node.id + '.guides[' + index + ']', inside ? '导读不能放在受管目录或正式记录下' : '仓内没有导读 ' + path);
    }
  });
  for (const { entry } of placed) entry.links?.forEach((id, index) => {
    if (!directory.has(id)) report('missing', entry.id + '.links[' + index + ']', '没有可用的节点 ' + id);
    else if (id === entry.home) report('duplicate', entry.id + '.links[' + index + ']', '主阅读位置不必再列入 links');
  });

  // An audience copy drops places with nothing to show, so a title cannot hint at what was withheld.
  const members = Map.groupBy(homes.keys(), unit => homes.get(unit)!.entry.id);
  const shown = placed.filter(item => members.has(item.entry.id) || !limited);
  const keep = new Set<string>();
  for (const item of shown) for (const id of [item.entry.home, ...item.entry.links ?? []]) {
    for (let at: string | null | undefined = id; at; at = parent.get(at)) keep.add(at);
  }
  for (const node of order) if (node.guides?.some(path => guides.has(path))) {
    for (let at: string | null | undefined = node.id; at; at = parent.get(at)) keep.add(at);
  }
  const live = order.filter(node => !limited || keep.has(node.id));
  const sections = (item: Placed): Section[] => {
    const groups = new Map<string, Section>();
    const units = members.get(item.entry.id) ?? [];
    const rank = (id: string) => {
      const index = item.entry.members?.findIndex(row => row.record === id) ?? -1;
      return index < 0 ? Infinity : index;
    };
    const records = [...new Set(units.map(unit => unit.split('/')[0]!))].sort((a, b) => rank(a) - rank(b) || less(a, b));
    for (const id of records) {
      const record = byId.get(id)!;
      groups.set(id, { record, body: units.includes(id), clauses: (record.claims ?? []).filter(row => units.includes(id + '/' + row.id)) });
    }
    return [...groups.values()];
  };
  const files = readingPages({
    root: layout.root, records, limited, paths, judged, unassigned: { path: layout.root + '/' + unsorted + '.md', rows: unassigned },
    nodes: live.map(node => ({ id: node.id, title: node.title, path: directory.get(node.id)!, parent: parent.get(node.id) ?? undefined,
      children: node.children.filter(id => live.some(row => row.id === id) && parent.get(id) === node.id),
      guides: (node.guides ?? []).filter(path => guides.has(path)).map(path => ({ path, title: guideTitle(guides.get(path)!, path) })) })),
    pages: shown.map(item => ({ id: item.entry.id, title: item.entry.title, path: item.path, home: item.entry.home,
      links: (item.entry.links ?? []).filter(id => directory.has(id)), sections: sections(item) })),
    homes: new Map([...homes].map(([unit, item]) => [unit, item.path])),
  });
  if (unassigned.length) claim(layout.root + '/' + unsorted + '.md', unsorted);
  const tree = [...live.map(node => ({ path: directory.get(node.id)! + '/README.md', title: node.title, node: node.id })),
    ...shown.map(item => ({ path: item.path, title: item.entry.title, entry: item.entry.id }))].sort((a, b) => less(a.path, b.path));
  return { files, problems, unassigned, tree, members };
}

function guideTitle(text: string, path: string) {
  return /^#\s+(.+?)\s*#*\s*$/m.exec(text)?.[1] ?? path.split('/').at(-1)!.replace(/\.md$/i, '');
}

/** A first arrangement from relations the records already state. It is only ever an offer. */
export function suggestLayout(records: RecordPage[]): Layout {
  const visible = records.filter(record => record.type !== 'Evidence').sort((a, b) => less(a.id, b.id));
  const known = new Set(visible.map(record => record.id));
  const owned = Map.groupBy(visible.filter(record => record.controls && known.has(record.controls)), record => record.controls!);
  const taken = new Set([...owned.values()].flat().map(record => record.id));
  const names = new Set<string>([pathKey(unsorted)]);
  const unique = (title: string, id: string) => {
    let name = segment(title) ? title.trim().replace(/[\x00-\x1f]/g, ' ').slice(0, 80) : id;
    if (!segment(name) || names.has(pathKey(segment(name)!))) name = (name + '-' + id).slice(-80);
    names.add(pathKey(segment(name) ?? name));
    return name;
  };
  const uses = new Map<string, { title: string; targets: string[] }>();
  for (const record of visible) {
    for (const scenario of record.scenarios ?? []) uses.set(scenario.id, { title: scenario.name, targets: [scenario.uses].flat() });
    const targets = (record.links ?? []).filter(link => link.rel === 'uses').map(link => link.to);
    if (record.type === 'Scenario' && targets.length) uses.set(record.id, { title: record.name, targets });
  }
  const entries: LayoutEntry[] = visible.filter(record => !taken.has(record.id)).map(record => ({
    id: record.id, title: unique(record.name, record.id), home: 'objects',
    links: [...uses].filter(([, use]) => use.targets.includes(record.id)).map(([id]) => 'use:' + id),
    members: [record, ...owned.get(record.id) ?? []].map(row => ({ record: row.id })),
  }));
  const used = [...uses].filter(([id]) => entries.some(entry => entry.links!.includes('use:' + id)));
  return { format: 'kb.layout/1', root: '阅读', template: 'basic/1', views: ['objects', ...used.length ? ['uses'] : []], nodes: [
    { id: 'objects', title: '按对象', children: [] },
    ...used.length ? [{ id: 'uses', title: '按用途', children: used.map(([id]) => 'use:' + id) }] : [],
    ...used.map(([id, use]) => ({ id: 'use:' + id, title: unique(use.title, id), children: [] })),
  ], entries };
}
