import { DatabaseSync } from 'node:sqlite';
import { createSource } from './schema.mjs';

export type BuildProgress = { after: string | null; reused: number; parsed: number; blobBytes: number; complete: boolean };

export function buildCatalog(path: string, identity: string) {
  const db = new DatabaseSync(path);
  try {
    // Exclusive locking persists across commits, while a process exit releases the lock.
    db.exec('PRAGMA busy_timeout = 0; PRAGMA locking_mode = EXCLUSIVE; BEGIN IMMEDIATE');
    const present = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'build_checkpoint'").get();
    if (!present) {
      if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table'").get()) throw new Error('Invalid build checkpoint');
      db.exec(createSource);
    }
    const get = db.prepare('SELECT value FROM build_checkpoint WHERE key = ?');
    const set = db.prepare('INSERT INTO build_checkpoint VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
    const current = get.get('identity')?.value;
    if (current !== undefined && current !== identity) throw new Error('Checkpoint belongs to a different fixed build');
    if (current === undefined) {
      set.run('identity', identity);
      set.run('progress', JSON.stringify({ after: null, reused: 0, parsed: 0, blobBytes: 0, complete: false } satisfies BuildProgress));
    }
    db.exec('COMMIT');
    return { db,
      progress: () => JSON.parse(String(get.get('progress')?.value)) as BuildProgress,
      save: (progress: BuildProgress) => set.run('progress', JSON.stringify(progress)),
      planned: () => !!get.get('tree_delta'),
      finishPlan: () => set.run('tree_delta', 'complete'),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
