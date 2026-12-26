import { linkSync, lstatSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ancestor } from '../../records/read/git.mjs';
import { parsePage } from '../../records/read/codec.mjs';
import type { RecordPage } from '../../../knowledge/records.mjs';
import { canonical, digest } from '../../../shared/values.mjs';
import { changedFiles, formalSource, readRecords, recordBatches } from '../../records/build-source.mjs';
import { indexFormat, indexSemantics, info, type IndexInfo, type Payload } from '../read/schema.mjs';
import { sourceCatalog } from './catalog.mjs';
import { writeProjection } from './projection.mjs';
import { createIndex } from './schema.mjs';
import { buildCatalog } from './checkpoint.mjs';
import { prepareIndex, removeProjection, storeDependencies } from './delta.mjs';

type SourceSpec = { root: string; ref: string; namespace: string };
type Source = ReturnType<typeof formalSource> & { namespace: string };
export type BuildIndex = {
  root?: string; ref?: string; namespace?: string; sources?: SourceSpec[];
  target: string; audience: string; output: string;
  allowed?: string[]; previous?: string; checkpoint?: string; batchBudget?: number; batchSize?: number;
};
const text = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
const formalRef = (value: unknown): value is string => text(value) && value.startsWith('refs/');
const named = (value: unknown): value is string => text(value) && /^[\p{L}\p{N}_.-]+$/u.test(value);

export function validBuild(value: unknown): value is BuildIndex {
  if (typeof value !== 'object' || value === null) return false;
  const args = value as BuildIndex;
  const sources = args.sources;
  const selection = sources === undefined
    ? text(args.root) && formalRef(args.ref) && (args.namespace === undefined || named(args.namespace))
    : args.root === undefined && args.ref === undefined && args.namespace === undefined &&
      Array.isArray(sources) && sources.length >= 2 && sources.every(row =>
        row && Object.keys(row).every(key => ['root', 'ref', 'namespace'].includes(key)) &&
        text(row.root) && formalRef(row.ref) && named(row.namespace)) &&
      new Set(sources.map(row => row.namespace)).size === sources.length;
  return selection &&
    Object.keys(args).every(key => ['root', 'ref', 'namespace', 'sources', 'target', 'audience', 'output', 'allowed',
      'previous', 'checkpoint', 'batchBudget', 'batchSize'].includes(key)) &&
    [args.target, args.audience, args.output].every(text) &&
    /\.sqlite$/i.test(args.output) && (args.previous === undefined || text(args.previous)) &&
    (args.allowed === undefined || Array.isArray(args.allowed) && args.allowed.every(text)) &&
    (args.checkpoint === undefined || text(args.checkpoint) && /\.sqlite$/i.test(args.checkpoint)) &&
    (args.batchBudget === undefined || !!args.checkpoint && Number.isSafeInteger(args.batchBudget) && args.batchBudget > 0) &&
    (args.batchSize === undefined || Number.isSafeInteger(args.batchSize) && args.batchSize > 0 && args.batchSize <= 2048);
}

function resolveSources(options: BuildIndex): Source[] {
  if (options.sources) {
    return options.sources.map(({ root, ref, namespace }) => ({ ...formalSource(root, ref), namespace }))
      .sort((a, b) => a.namespace < b.namespace ? -1 : a.namespace > b.namespace ? 1 : 0);
  }
  const source = formalSource(options.root!, options.ref!);
  return [{ ...source, namespace: options.namespace ?? ('local-' + digest(source.root)) }];
}

async function* formalBatches(sources: Source[], batchSize?: number) {
  for (const source of sources) for await (const batch of recordBatches(source.root, source.revision, batchSize)) {
    yield { source, batch };
  }
}

function outside(source: string, file: string) {
  const relativePath = relative(source, file);
  return isAbsolute(relativePath) || relativePath.startsWith('..' + sep);
}

function previousIndex(options: BuildIndex, sources: Source[], scope: string, identity: { lineage: string; namespace: string }, processor: string) {
  if (!options.previous) return;
  const db = new DatabaseSync(options.previous, { readOnly: true });
  try {
    const prior = info(db);
    const components = prior.sources ?? [{ namespace: prior.namespace, lineage: prior.lineage, revision: prior.revision }];
    if (prior.target !== options.target || prior.audience !== options.audience || prior.lineage !== identity.lineage ||
        prior.namespace !== identity.namespace || prior.scope !== scope || components.length !== sources.length ||
        sources.some(source => {
          const base = components.find(candidate => candidate.namespace === source.namespace && candidate.lineage === source.lineage);
          return !base || !ancestor(source.root, base.revision, source.revision);
        })) {
      throw new Error('Previous index is outside the selected lineage or audience');
    }
    const stmt = db.prepare(`SELECT m.payload FROM inputs i JOIN members m ON m.id = i.member WHERE i.path = ? AND i.blob = ?`);
    return {
      metadata: prior, components, db, file: options.previous,
      close: () => db.close(),
      entries: () => db.prepare('SELECT path, blob, member FROM inputs ORDER BY path').iterate() as
        Iterable<{ path: string; blob: string; member: string }>,
      reuse(path: string, blob: string) {
        if (prior.processor !== processor) return;
        const raw = stmt.get(path, blob)?.payload;
        if (typeof raw !== 'string') return;
        const payload = JSON.parse(raw) as Payload;
        if (payload.record && payload.content !== undefined) return { record: payload.record, content: payload.content };
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

function snapshotChanges(previous: NonNullable<ReturnType<typeof previousIndex>>, building: DatabaseSync,
    output: DatabaseSync) {
  const current = output.prepare('SELECT path, blob FROM inputs WHERE member = ?');
  const physical = building.prepare(`SELECT count(*) paths, count(*) FILTER(WHERE before_blob IS NULL) additions,
    count(*) FILTER(WHERE after_blob IS NULL) removals FROM tree_delta`).get()!;
  let removed = 0;
  let modified = 0;
  let moved = 0;
  let retained = 0;
  for (const original of previous.entries()) {
    const now = current.get(original.member);
    if (!now) {
      removed++;
      continue;
    }
    if (now.path !== original.path) moved++;
    if (now.blob !== original.blob) modified++;
    retained++;
  }
  const count = Number(output.prepare('SELECT count(*) n FROM inputs').get()?.n);
  return {
    previous: previous.metadata.snapshot, paths: Number(physical.paths), addedPaths: Number(physical.additions),
    removedPaths: Number(physical.removals), added: count - retained, removed, moved, modified,
  };
}

export async function buildIndex(options: BuildIndex, processor: string) {
  if (!validBuild(options) || !/^[a-f0-9]{64}$/.test(processor)) throw new Error('Invalid index input or build identity');
  const sources = resolveSources(options);
  const composed = sources.length > 1;
  const components = sources.map(({ namespace, lineage, revision }) => ({ namespace, lineage, revision }));
  const namespace = composed ? 'composition-' + digest(canonical(components.map(source => source.namespace))) : sources[0]!.namespace;
  const lineage = composed ? 'composition-' + digest(canonical(components.map(({ namespace, lineage }) => [namespace, lineage])))
    : sources[0]!.lineage;
  const revision = composed ? digest(canonical(components)) : sources[0]!.revision;
  const requested = resolve(options.output);
  const parent = realpathSync(dirname(requested));
  const output = join(parent, basename(requested));
  if (sources.some(source => !outside(source.root, output)) || lstatSync(output, { throwIfNoEntry: false })) {
    throw new Error('The output must be a new file outside the formal source');
  }
  const allowed = options.allowed && new Set(options.allowed);
  const scope = digest(canonical(allowed ? [...allowed].sort() : null));
  const requestedCheckpoint = options.checkpoint && resolve(options.checkpoint);
  const checkpoint = requestedCheckpoint && join(realpathSync(dirname(requestedCheckpoint)), basename(requestedCheckpoint));
  if (checkpoint && (sources.some(source => !outside(source.root, checkpoint)) || checkpoint === output ||
      options.previous && checkpoint === realpathSync(options.previous))) throw new Error('Invalid private checkpoint path');
  const stage = mkdtempSync(join(parent, '.kb-index-'));
  const indexFile = join(stage, 'sealed.sqlite');
  let input: DatabaseSync | undefined;
  let index: DatabaseSync | undefined;
  let previous: ReturnType<typeof previousIndex>;
  try {
    previous = previousIndex(options, sources, scope, { namespace, lineage }, processor);
    const identity = canonical([indexSemantics, processor, sources, options.target, options.audience,
      namespace, scope, previous?.metadata.snapshot ?? null]);
    const pending = buildCatalog(checkpoint || join(stage, 'source.sqlite'), identity);
    input = pending.db;
    const catalog = sourceCatalog(input, composed);
    if (previous && !pending.planned()) {
      input.exec('BEGIN');
      const insert = input.prepare('INSERT INTO tree_delta VALUES (?, ?, ?)');
      for (const source of sources) {
        const before = previous.components.find(component => component.namespace === source.namespace)!;
        for await (const path of changedFiles(source.root, before.revision, source.revision)) {
          insert.run(catalog.inputKey({ namespace: source.namespace, path: path.path }), path.before, path.after);
        }
      }
      pending.finishPlan();
      input.exec('COMMIT');
    }
    const changed = input.prepare('SELECT 1 FROM tree_delta WHERE path = ?');
    const read = new TextDecoder('utf-8', { fatal: true });
    const progress = pending.progress();
    if (!progress.complete) {
      let after = progress.after;
      let used = 0;
      for await (const { source, batch } of formalBatches(sources, options.batchSize)) {
        const key = (path: string) => catalog.inputKey({ namespace: source.namespace, path });
        const offset = after ? batch.findIndex(file => key(file.path) === after) : -1;
        if (after && offset < 0) continue;
        after = null;
        const files = batch.slice(offset + 1);
        if (!files.length) continue;
        if (options.batchBudget !== undefined && used >= options.batchBudget) {
          return { paused: true as const, revision, checkpoint, ...progress };
        }
        input.exec('BEGIN');
        const cached = new Map(files.flatMap(file => {
          const hit = !changed.get(key(file.path)) && previous?.reuse(key(file.path), file.object);
          return hit ? [[file.path, hit] as const] : [];
        }));
        const contents = readRecords(source.root, files.filter(file => !cached.has(file.path)));
        for (const file of files) {
          const hit = cached.get(file.path);
          const data = contents.get(file.path);
          if (!hit && !data) throw new Error('A formal source blob is missing');
          let record: RecordPage;
          let body: string;
          const content = hit?.content ?? read.decode(data);
          if (hit) {
            record = hit.record;
            body = content.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '');
            progress.reused++;
          } else {
            const page = parsePage(file.path, content);
            if (!page) throw new Error('Invalid formal record');
            record = page.record;
            body = page.body ?? '';
            progress.parsed++;
            progress.blobBytes += data!.length;
          }
          catalog.put({ namespace: source.namespace, revision: source.revision, path: file.path, blob: file.object },
            record, content, body, !allowed || allowed.has(record.id));
        }
        progress.after = key(files.at(-1)!.path);
        pending.save(progress);
        input.exec('COMMIT');
        used++;
      }
      if (after) throw new Error('Checkpoint position does not exist in the fixed formal tree');
      if (allowed && input.prepare('SELECT count(*) n FROM source WHERE visible').get()?.n !== allowed.size) {
        throw new Error('The requested visible record set could not be verified');
      }
      progress.complete = true;
      pending.save(progress);
    }
    const assembled = await prepareIndex(indexFile, input, previous, components, processor, !!allowed);
    index = assembled.db;
    if (assembled.mode === 'full') index.exec(createIndex);
    const projectStarted = performance.now();
    index.exec('BEGIN');
    if (assembled.mode === 'incremental') {
      removeProjection(index, assembled.pages);
      catalog.select(assembled.pages);
    }
    writeProjection(index, catalog, !!allowed);
    if (!allowed) storeDependencies(index, input, assembled.mode === 'incremental' ? assembled.pages : undefined);
    const records = Number(index.prepare("SELECT count(*) n FROM members WHERE kind = 'record'").get()?.n);
    const snapshot = 'kb-index-' + digest(canonical([
      indexSemantics, processor, options.target, options.audience, namespace, lineage, revision, scope,
    ]));
    const metadata: IndexInfo = {
      format: indexFormat, semanticVersion: indexSemantics, target: options.target, audience: options.audience,
      snapshot, lineage, namespace, processor, revision, knownAt: new Date().toISOString(), scope,
      restricted: !!allowed, records, reused: progress.reused,
      parsed: progress.parsed, blobBytes: progress.blobBytes, ...(composed ? { sources: components } : {}),
      projection: { family: 1, mode: assembled.mode,
        recomputed: assembled.mode === 'incremental' ? assembled.pages.size : Number(input.prepare('SELECT count(*) n FROM source').get()?.n),
        copiedBytes: assembled.copiedBytes, copyMs: assembled.copyMs,
        ...(assembled.mode === 'full' ? { reason: assembled.reason } : {}) },
      ...(assembled.mode === 'incremental' ? { rebases: assembled.rebases } : {}),
      ...(previous ? { changes: snapshotChanges(previous, input, index) } : {}),
    };
    index.prepare('INSERT INTO metadata VALUES (?, ?)').run('sealed', canonical(metadata));
    index.exec('COMMIT');
    const projectMs = Math.round(performance.now() - projectStarted);
    const sealStarted = performance.now();
    if (index.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok' ||
        index.prepare('PRAGMA foreign_key_check').get()) throw new Error('Index verification failed');
    index.close();
    index = undefined;
    const readbackStarted = performance.now();
    const sealed = new DatabaseSync(indexFile, { readOnly: true });
    try {
      if (info(sealed).snapshot !== snapshot || sealed.prepare("SELECT count(*) n FROM members WHERE kind = 'record'").get()?.n !== records) {
        throw new Error('Readback of the candidate index failed');
      }
    } finally {
      sealed.close();
    }
    const readbackMs = Math.round(performance.now() - readbackStarted);
    linkSync(indexFile, output);
    return { ...metadata, output, projectMs, readbackMs, sealMs: Math.round(performance.now() - sealStarted) };
  } finally {
    index?.close();
    input?.close();
    previous?.close();
    if (dirname(realpathSync(stage)) === parent) rmSync(stage, { recursive: true, force: true });
  }
}
