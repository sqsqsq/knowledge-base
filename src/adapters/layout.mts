import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { loadPages } from '../access/pages.mjs';
import { loadStatements } from './domain.mjs';
import { readable } from '../knowledge/domain/view.mjs';
import { statementFolder, type Statement } from '../knowledge/domain/statement.mjs';
import { parsePage } from './records/read/codec.mjs';
import { blobs, changesOf, tree } from './records/read/git.mjs';
import { compileLayout, layoutPath, parseLayout, pathKey, suggestLayout, type Layout, type LayoutProblem } from '../knowledge/projection/layout.mjs';
import type { Page, RecordPage } from '../knowledge/records.mjs';
import type { PreparedReading, ReadingCheck, ReadingConflict, ReadingFile, ReadingInput, ReadingPlan, ReadingStore,
  ReadingTarget } from '../ports/layout.mjs';
import { canonical, digest, Problem } from '../shared/values.mjs';

type Entry = ReturnType<typeof tree>[number];
const marker = 'kb-reading ';
const limit = 16 * 1024 * 1024;
/** How many earlier declarations, and how many revisions around a page's last change, are looked at to recognise a generated page. */
const former = 20;
const near = 3;

function snapshot(target: ReadingTarget) {
  const { root, commit } = target;
  const files = new Map(root && commit ? tree(root, commit).map(file => [file.path, file] as const) : []);
  const read = (paths: string[]) => {
    const wanted = paths.flatMap(path => files.get(path) ?? []).filter(file => file.regular && file.size <= limit);
    return wanted.length ? blobs(root!, wanted) : new Map<string, Buffer>();
  };
  const text = (bytes: Buffer | undefined) => {
    try { return bytes && new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return undefined; }
  };
  const declared = files.has(layoutPath) ? text(read([layoutPath]).get(layoutPath)) : undefined;
  const statements = [...files.keys()].some(path => path.startsWith(statementFolder + '/')) ? loadStatements(target).statements : [];
  return { files, read, text, declared, statements };
}
type Snapshot = ReturnType<typeof snapshot>;

function declaration({ files, declared }: Snapshot): { layout?: Layout; text?: string; problems: LayoutProblem[] } {
  if (!files.has(layoutPath)) return { problems: [] };
  let value: unknown;
  try { value = JSON.parse(declared!); } catch { return { text: declared ?? '', problems: [{ kind: 'declaration', at: layoutPath, text: '不是可读取的 UTF-8 JSON' }] }; }
  return { ...parseLayout(value), text: declared };
}

function guidesOf(at: Snapshot, layout: Layout) {
  const paths = [...new Set(layout.nodes.flatMap(node => node.guides ?? []))];
  const bodies = at.read(paths);
  const guides = new Map<string, string>();
  const problems: LayoutProblem[] = [];
  for (const path of paths) {
    const body = at.text(bodies.get(path));
    if (body === undefined) continue;
    let record: unknown;
    try { record = parsePage(path, body); } catch { record = true; }
    if (record) problems.push({ kind: 'guide', at: path, text: '导读带有知识记录的元数据，会被读口当成正式记录' });
    else guides.set(path, body);
  }
  return { guides, problems };
}

const pathsOf = (pages: Page[]) => new Map(pages.map(page => [page.record.id, page.path]));

function compile(at: Snapshot, pages: Page[], layout: Layout, records: RecordPage[] = pages.map(page => page.record), paths: ReadonlyMap<string, string> = pathsOf(pages),
    added: readonly Statement[] = []) {
  const { guides, problems } = guidesOf(at, layout);
  const statements = [...new Map([...at.statements, ...added].map(row => [row.id, row])).values()];
  const reading = compileLayout({ records, layout, paths, guides, ...(statements.length && { judged: readable(statements, records) }) });
  return { ...reading, guides, problems: [...problems, ...reading.problems.filter(row => !problems.some(known => row.text.endsWith(known.at)))] };
}

const under = (path: string, root: string) => path.startsWith(root + '/');
const objectOf = (text: string, like: string) => {
  const bytes = Buffer.from(text);
  return createHash(like.length === 64 ? 'sha256' : 'sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
};
const same = (file: Entry | undefined, text: string | undefined) => !!file && text !== undefined && file.regular && objectOf(text, file.object) === file.object;

/**
 * A page belongs to the tool only when its bytes can be produced again from the revision that wrote it.
 * A marker inside the file would be easy to copy along with someone's own text, so none is used.
 * Pages under a root the declaration used before still belong to it. `left` are pages it wrote that someone changed later.
 */
function owned(target: ReadingTarget, at: Snapshot, pages: Page[], layout: Layout | undefined) {
  const mine = new Set<string>();
  const left = new Set<string>();
  const roots = new Set<string>();
  const done = { mine, left, roots };
  if (!layout) return done;
  roots.add(layout.root);
  const expected = compile(at, pages, layout).files;
  const history = changesOf(target.root!, target.commit!, [layoutPath]).slice(1, 1 + former);
  for (const { commit } of history) {
    const earlier = declaration(snapshot({ ...target, commit })).layout;
    if (earlier) roots.add(earlier.root);
  }
  const open = new Set<string>();
  for (const file of at.files.values()) if ([...roots].some(root => under(file.path, root))) {
    if (same(file, expected.get(file.path))) mine.add(file.path);
    else open.add(file.path);
  }
  if (!open.size) return done;
  // Records and pages may be merged one after the other, so the revisions right after the last change count as well.
  const changes = changesOf(target.root!, target.commit!, [...roots, 'kb', layoutPath, statementFolder]);
  const tries = new Map<string, string[]>();
  for (const path of open) {
    const touched = changes.flatMap((row, index) => row.files.includes(path) ? [index] : []).slice(0, 1 + near);
    if (!touched.length) continue;
    // A merge brings a page over from the branch that wrote it, so the changes before the last one are tried too.
    const order = [touched[0]!, ...Array.from({ length: near }, (_, index) => touched[0]! - 1 - index).filter(index => index >= 0), ...touched.slice(1)];
    for (const index of order) tries.set(changes[index]!.commit, [...new Set([...tries.get(changes[index]!.commit) ?? [], path])]);
  }
  // ponytail: a fixed number of revisions is compiled again. Pages beyond it count as edited, which only delays their update.
  for (const [commit, paths] of [...tries].slice(0, 40)) {
    const waiting = paths.filter(path => !mine.has(path));
    if (!waiting.length || commit === target.commit) continue;
    try {
      const then = snapshot({ ...target, commit });
      const earlier = declaration(then).layout;
      if (!earlier) continue;
      const files = compile(then, loadPages({ root: target.root, commit }), earlier).files;
      for (const path of waiting) if (same(at.files.get(path), files.get(path))) mine.add(path);
        else if (files.has(path)) left.add(path);
    } catch { /* A revision that can no longer be read proves nothing; its pages stay with their authors. */ }
  }
  for (const path of mine) left.delete(path);
  return done;
}

function links(at: Snapshot, paths: string[]) {
  const directories = new Set([...at.files.keys()].flatMap(path => path.split('/').slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join('/'))));
  const bodies = at.read(paths);
  const broken: { from: string; to: string }[] = [];
  let checked = 0;
  // Quoted code may look like a link. Nothing in it leads anywhere.
  const plain = (text: string) => text.replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[`~]*[ \t]*$/gmu, '').replace(/(`+)(?!`)[^\n]*?[^`\n]\1(?!`)/g, '');
  for (const path of paths) for (const [, to] of plain(at.text(bodies.get(path)) ?? '').matchAll(/(?<!\\)\[(?:\\.|[^\\[\]])*\]\(([^()\s]+)\)/g)) {
    if (/^[a-z][a-z+.-]*:/i.test(to!) || to!.startsWith('#')) continue;
    checked++;
    let goal: string | undefined;
    try { goal = posix.normalize(posix.join(posix.dirname(path), decodeURIComponent(to!.replace(/#.*$/, '')))); } catch { /* Not a path this tool writes. */ }
    if (goal === undefined || !at.files.has(goal) && !directories.has(goal)) broken.push({ from: path, to: to! });
  }
  return { checked, broken };
}

export function readingStore(workspace: string): ReadingStore {
  function plan({ target, pages, layout, records, paths, statements }: ReadingInput): ReadingPlan {
    const at = snapshot(target);
    const old = declaration(at);
    const current = records ?? pages.map(page => page.record);
    const source = layout ? 'request' : old.layout ? 'formal' : 'suggested';
    const chosen = layout ?? old.layout ?? suggestLayout(current);
    const next = compile(at, pages, chosen, current, paths ?? pathsOf(pages), statements);
    const { mine, left, roots } = owned(target, at, pages, old.layout);
    const managed = (path: string) => [...roots].some(root => under(path, root));
    const changes: ReadingFile[] = [];
    const conflicts: ReadingConflict[] = [];
    const contents: ReadingPlan['contents'] = new Map();
    const before = at.read([...new Set([...mine, ...next.files.keys()])].filter(path => at.files.has(path)));
    const push = (path: string, kind: ReadingFile['kind'], after?: string, previous?: string) => {
      changes.push({ path, kind, op: previous === undefined ? 'add' : after === undefined ? 'remove' : 'update',
        before: previous === undefined ? null : digest(previous), after: after === undefined ? null : digest(after) });
      contents.set(path, { before: previous, after });
    };
    if (old.text !== undefined && !old.layout) conflicts.push({ path: layoutPath, why: 'layout', text: '现有组织方案不能由当前版本读取，保留原件' });
    else if (!old.layout || canonical(old.layout) !== canonical(chosen)) push(layoutPath, 'layout', JSON.stringify(chosen, null, 2) + '\n', old.text);
    // Names that differ only by case or composition land on one file on some systems.
    const taken = new Map<string, string>();
    const leaving = new Map<string, string>();
    for (const path of at.files.keys()) {
      const into = mine.has(path) && !next.files.has(path) ? leaving : taken;
      const parts = path.split('/');
      parts.forEach((_, index) => { const part = parts.slice(0, index + 1).join('/'); if (!into.has(pathKey(part))) into.set(pathKey(part), part); });
    }
    const kept = new Set<string>();
    for (const [path, text] of next.files) {
      const file = at.files.get(path);
      if (same(file, text)) continue;
      const parts = path.split('/');
      const clash = parts.map((_, index) => parts.slice(0, index + 1).join('/')).find((part, index) => {
        const other = taken.get(pathKey(part));
        return other !== undefined && (other !== part || index < parts.length - 1 && at.files.has(part) || index === parts.length - 1 && !at.files.has(part));
      });
      if (file && !mine.has(path)) {
        const edited = managed(path);
        conflicts.push({ path, why: edited ? 'edited' : 'occupied', text: edited ? '这份文件不是由当前方案生成的原样内容，可能有人改过。保留原件，请移到导读或换一个标题'
          : '已有同名文件，保留原件，请换一个标题或根目录' });
      } else if (clash) conflicts.push({ path, why: 'occupied', text: '与已有路径 ' + taken.get(pathKey(clash)) + ' 冲突' });
      else {
        const respelled = parts.map((_, index) => parts.slice(0, index + 1).join('/')).find(part => (leaving.get(pathKey(part)) ?? part) !== part);
        if (!respelled) push(path, 'page', text, file && at.text(before.get(path)));
        else {
          kept.add(pathKey(path));
          conflicts.push({ path, why: 'occupied', text: '与现有的 ' + leaving.get(pathKey(respelled)) + ' 只差大小写，部分系统不能一次改完。请先换一个不同的标题' });
        }
      }
    }
    for (const path of mine) if (!next.files.has(path) && !kept.has(pathKey(path))) push(path, 'page', undefined, at.text(before.get(path)));
    for (const path of at.files.keys()) if (managed(path) && !mine.has(path) && !next.files.has(path)) {
      conflicts.push(left.has(path) ? { path, why: 'edited', text: '这份文件原由组织方案生成，后来有人改过，现已不在生成范围内。保留原件，其中的知识可能已经过时' } :
        { path, why: 'extra', text: '不在生成范围内，保留原件' });
    }
    // A page that only moved is easier to review as one row.
    if (old.layout) {
      const was = new Map(compile(at, pages, old.layout).tree.map(row => [row.node ? 'n:' + row.node : 'e:' + row.entry, row.path]));
      for (const row of next.tree) {
        const from = was.get(row.node ? 'n:' + row.node : 'e:' + row.entry);
        const change = from !== undefined && from !== row.path && changes.find(item => item.path === row.path && item.op === 'add');
        if (change) change.from = from;
      }
    }
    changes.sort((a, b) => a.path < b.path ? -1 : 1);
    const homepage = at.text(at.read(['README.md']).get('README.md'));
    const entry = chosen.root + '/README.md';
    const linked = !!homepage?.includes('](' + entry + ')');
    return { layout: chosen, source, problems: [...old.layout || !old.text || layout ? [] : old.problems, ...next.problems], unassigned: next.unassigned,
      tree: next.tree, pages: next.files, guides: next.guides, changes, conflicts, contents,
      home: { path: 'README.md', exists: at.files.has('README.md'), linked, ...(!linked && { add: '- [' + chosen.root.split('/').at(-1) + '](' + entry + ')' }) } };
  }

  function check(target: ReadingTarget, pages: Page[], prepared?: PreparedReading): ReadingCheck {
    const at = snapshot(target);
    const now = declaration(at);
    if (!now.layout) return { result: now.text === undefined && !prepared ? 'not_enabled' : prepared ? 'not_seen' : 'differs', stale: [], links: { checked: 0, broken: [] },
      conflicts: [], problems: now.problems, unassigned: 0 };
    const current = plan({ target, pages });
    const bytes = at.read((prepared?.files ?? []).map(file => file.path));
    const files = prepared?.files.map(({ path, before, after }) => {
      const hash = bytes.has(path) ? digest(bytes.get(path)!) : at.files.has(path) ? '' : null;
      return { path, state: hash === after ? 'aligned' as const : hash === before ? 'not_seen' as const : 'modified' as const };
    });
    const reach = links(at, [...current.pages.keys()].filter(path => at.files.has(path)));
    const aligned = !current.changes.length && current.conflicts.every(row => row.why === 'extra') && !reach.broken.length && !current.problems.length;
    return { result: files?.length && files.every(file => file.state === 'not_seen') ? 'not_seen' : aligned ? 'aligned' : 'differs', files,
      stale: current.changes.map(({ path, op }) => ({ path, op })), links: reach, conflicts: current.conflicts, problems: current.problems,
      unassigned: current.unassigned.length };
  }

  return {
    adopted: target => declaration(snapshot(target)), plan, check,
    judged: (target, pages, shown) => readable(snapshot(target).statements, pages.map(page => page.record), shown),
    preview(key, files) {
      const place = 'kb-preview/' + key.slice(0, 16);
      const root = join(workspace, place);
      for (const [path, text] of files) {
        const file = join(root, path);
        const known = lstatSync(file, { throwIfNoEntry: false });
        if (known) {
          if (known.isFile() && readFileSync(file, 'utf8') === text) continue;
          throw new Problem('out_of_scope', '预览位置 ' + place + ' 已有不同内容，请先移走再预览');
        }
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, text, { flag: 'wx' });
      }
      return place;
    },
    prepared(key) {
      if (!/^[a-f0-9]{64}$/.test(key)) return;
      const file = join(workspace, '.kb', 'changes', key + '.patch');
      if (!existsSync(file) || !lstatSync(file).isFile()) return;
      const text = readFileSync(file);
      if (digest(text) !== key) throw new Problem('stale_input', '准备文件与编号不符，请重新准备');
      const line = text.toString('utf8', 0, text.indexOf(10));
      return line.startsWith(marker) ? JSON.parse(line.slice(marker.length)) as PreparedReading : undefined;
    },
  };
}

/** The first line of a patch that carries reading files. Git skips everything before the first diff. */
export const readingHeader = (prepared: PreparedReading) => marker + JSON.stringify(prepared) + '\n';

/** Navigation pages that match the adopted layout byte for byte, so a formal read may leave them out. */
export function generatedPages(target: { root: string; commit: string }, pages: Page[]) {
  const at = snapshot({ ...target, status: 'resolved' });
  const { layout } = declaration(at);
  if (!layout) return new Set<string>();
  return new Set([...compile(at, pages, layout).files].filter(([path, text]) => same(at.files.get(path), text)).map(([path]) => path));
}
