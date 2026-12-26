import { statSync } from 'node:fs';
import { DatabaseSync, backup } from 'node:sqlite';
import { projectionClosure } from '../../../knowledge/projection/formal-dependencies.mjs';
import type { IndexInfo } from '../read/schema.mjs';

type Component = { namespace: string; revision: string };
type Baseline = { db: DatabaseSync; file: string; metadata: IndexInfo; components: Component[] };

function referenceBindings(previous: Baseline, current: Component[]) {
  const direct = new Map<string, string>();
  for (const origin of previous.components) {
    const selected = current.find(item => item.namespace === origin.namespace);
    if (!selected || direct.has(origin.revision) && direct.get(origin.revision) !== selected.revision) return;
    direct.set(origin.revision, selected.revision);
  }
  const rebases = new Map(direct);
  for (const [historical, previousOrigin] of Object.entries(previous.metadata.rebases ?? {})) {
    const selected = direct.get(previousOrigin);
    if (!selected || rebases.has(historical) && rebases.get(historical) !== selected) return;
    rebases.set(historical, selected);
  }
  if (current.some(item => rebases.has(item.revision) && rebases.get(item.revision) !== item.revision)) return;
  return Object.fromEntries([...rebases].filter(([old, selected]) => old !== selected));
}

function closure(input: DatabaseSync, base: DatabaseSync, revisions: Iterable<string>) {
  const earlier = base.prepare('SELECT member FROM inputs WHERE path = ?');
  const later = input.prepare('SELECT id FROM source WHERE path = ? AND visible');
  const oldDependents = base.prepare('SELECT page FROM projection_dependencies WHERE key = ?');
  const newDependents = input.prepare('SELECT page FROM source_dependencies WHERE key = ?');
  const oldWakes = base.prepare('SELECT key FROM projection_dependencies WHERE page = ? AND wake = 1');
  const newWakes = input.prepare('SELECT key FROM source_dependencies WHERE page = ? AND wake = 1');
  const seeds = input.prepare('SELECT path FROM tree_delta ORDER BY path').all().flatMap(row =>
    [earlier.get(String(row.path))?.member, later.get(String(row.path))?.id]
      .filter((id): id is string => typeof id === 'string'));
  return projectionClosure(seeds, revisions,
    key => [...oldDependents.all(key), ...newDependents.all(key)].map(row => String(row.page)),
    page => [...oldWakes.all(page), ...newWakes.all(page)].map(row => String(row.key)));
}

export async function prepareIndex(path: string, input: DatabaseSync, previous: Baseline | undefined,
    components: Component[], processor: string, restricted: boolean) {
  let reason = previous ? '前版投影格式或处理版本不同' : '首次构建';
  if (restricted || previous?.metadata.restricted) reason = '受众裁剪需重新证明独占依据和隐藏依赖';
  else if (previous && previous.metadata.projection?.family === 1 && previous.metadata.processor === processor) {
    const rebases = referenceBindings(previous, components);
    if (rebases) {
      const revisions = previous.components.flatMap(origin => {
        const selected = components.find(item => item.namespace === origin.namespace)!;
        return selected.revision === origin.revision ? [] : [origin.revision, selected.revision];
      });
      const pages = closure(input, previous.db, revisions);
      const started = performance.now();
      await backup(previous.db, path);
      return { db: new DatabaseSync(path), pages, rebases, mode: 'incremental' as const,
        copiedBytes: statSync(path).size, copyMs: Math.round(performance.now() - started) };
    }
    reason = '来源修订的对应关系不唯一';
  }
  return { db: new DatabaseSync(path), mode: 'full' as const, copiedBytes: 0, copyMs: 0, reason };
}

export function removeProjection(db: DatabaseSync, pages: ReadonlySet<string>) {
  db.exec(`CREATE TEMP TABLE replaced_page (id TEXT PRIMARY KEY) WITHOUT ROWID;
    CREATE TEMP TABLE replaced_member (id TEXT PRIMARY KEY) WITHOUT ROWID;`);
  const put = db.prepare('INSERT INTO replaced_page VALUES (?)');
  for (const id of pages) put.run(id);
  db.exec(`INSERT INTO replaced_member SELECT members.id FROM members JOIN replaced_page ON replaced_page.id = members.page;
    DELETE FROM edges WHERE owner IN replaced_member;
    DELETE FROM edges WHERE start IN replaced_member;
    DELETE FROM edge_gaps WHERE owner IN replaced_member;
    DELETE FROM priorities WHERE rule IN replaced_member;
    DELETE FROM evidence_uses WHERE member IN replaced_member;
    DELETE FROM rules WHERE id IN replaced_member;
    DELETE FROM names WHERE member IN replaced_member;
    DELETE FROM search_content WHERE rowid IN (SELECT members.rowid FROM members JOIN replaced_member r ON r.id = members.id);
    DELETE FROM inputs WHERE member IN replaced_member;
    DELETE FROM members WHERE id IN replaced_member;
    DELETE FROM projection_dependencies WHERE page IN replaced_page;
    DELETE FROM metadata WHERE name = 'sealed';`);
}

export function storeDependencies(output: DatabaseSync, input: DatabaseSync, pages?: ReadonlySet<string>) {
  const write = output.prepare('INSERT INTO projection_dependencies VALUES (?, ?, ?)');
  if (!pages) {
    for (const row of input.prepare('SELECT * FROM source_dependencies').iterate()) {
      write.run(String(row.page), String(row.key), Number(row.wake));
    }
    return;
  }
  const read = input.prepare('SELECT * FROM source_dependencies WHERE page = ?');
  for (const page of pages) for (const row of read.iterate(page)) write.run(String(row.page), String(row.key), Number(row.wake));
}
