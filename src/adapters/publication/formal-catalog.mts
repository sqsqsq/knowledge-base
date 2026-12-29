import { blobs } from '../records/read/git.mjs';
import { parsePage } from '../records/read/codec.mjs';
import { generatedPages } from '../layout.mjs';
import { publicationDelta, publicationTree } from '../records/publication-source.mjs';
import { canonical, digest, Problem } from '../../shared/values.mjs';
import { projectionClosure, projectionFootprint } from '../../knowledge/projection/formal-dependencies.mjs';
import { claimKey, declaredPrecedence } from '../../knowledge/projection/clauses.mjs';
import { unversionedRef } from '../../knowledge/projection/formal-identity.mjs';
import { citations } from '../../knowledge/ownership.mjs';
import type { RecordPage } from '../../knowledge/records.mjs';
import type { FormalCatalog, FormalEntry, FormalReader, FormalStamp, PublicationPartition, State, Target } from '../../publication/contracts.mjs';
import { contents, inFlight } from '../../publication/plan.mjs';

type Entry = ReturnType<typeof publicationTree> extends Generator<infer Entry> ? Entry : never;
const legacyBodyLimit = 64 * 1024 * 1024;
const deltaLimit = 2048;
const closureLimit = 1024;
class BroadClosure extends Error {}
const tooLarge = () => new Problem('unavailable','旧式全量发布超过原文范围，请按已登记的正式分区装配发布');
const unresolvedPartition = () => new Problem('stale_input','正式分区成员与已登记位置不能核实');

function parseFiles(root: string, revision: string, files: Iterable<Entry>) {
  const rows: FormalEntry[] = [];
  const decoder = new TextDecoder('utf8',{ fatal: true });
  let batch: Entry[] = [];
  let bytes = 0;
  let total = 0;
  function flush() {
    if (!batch.length) return;
    const bodies = blobs(root,batch);
    for (const file of batch) {
      const bytes = bodies.get(file.path);
      if (!bytes) throw new Problem('unavailable','缺少知识对象');
      const record = parsePage(file.path,decoder.decode(bytes))?.record;
      const footprint = record && projectionFootprint(record,revision);
      rows.push({ record, stamp: { path:file.path,blob:file.object,
        read:[...footprint?.read ?? []],wake:[...footprint?.wake ?? []] } });
    }
    batch = [];
    bytes = 0;
  }
  for (const file of files) {
    total += file.size;
    if (total > legacyBodyLimit) throw tooLarge();
    if (batch.length === 512 || bytes + file.size > 4 * 1024 * 1024) flush();
    batch.push(file);
    bytes += file.size;
  }
  flush();
  return rows;
}

/** Reading pages the adopted layout can produce again are left out once they alone would exceed the body limit. */
function formalFiles(root: string, revision: string) {
  const files = [...publicationTree(root,revision)];
  if (files.reduce((sum,file) => sum + file.size,0) <= legacyBodyLimit) return files;
  const formal = files.filter(file => file.path.startsWith('kb/'));
  const generated = generatedPages({ root,commit:revision },parseFiles(root,revision,formal).flatMap(({ record,stamp }) =>
    record ? [{ path:stamp.path,record }] : []));
  return files.filter(file => !generated.has(file.path));
}

export function formalPublication(root: string, ref: string, revision: string, prior?: FormalReader, partition?: PublicationPartition) {
  const paths = partition && new Map(partition.map(page => [page.path,page.object]));
  if (paths && (paths.size !== partition!.length || new Set(paths.values()).size !== paths.size ||
      [...paths].some(([path,object]) => !/^kb\/(?:[\p{L}\p{N}_.-]+\/)*[\p{L}\p{N}_.-]+\.md$/iu.test(path) ||
        path.split('/').some(part => ['.','..'].includes(part)) || !object))) {
    throw new Problem('invalid_arguments','正式发布分区登记无效');
  }
  const source = digest(canonical([paths ? 'kb.publication-input/2' : 'kb.publication-input/1',
    root, ref, paths ? [...paths].sort() : null]));
  let previous = prior?.source === source ? prior : undefined;
  const changes = [];
  if (previous) for (const change of publicationDelta(root,previous.revision,revision)) {
    if (paths) {
      if (!paths.has(change.path)) continue;
      if (!change.after) throw unresolvedPartition();
    }
    changes.push(change);
    if (changes.length > deltaLimit) { previous = undefined; break; }
  }
  const changedPaths = new Set(previous ? changes.map(row => row.path) : []);
  const newPaths = previous ? changes.flatMap(row => row.after ? [row.path] : []) : [...paths?.keys() ?? []];
  function* selected() {
    for (let offset = 0; offset < newPaths.length; offset += 32) {
      yield* publicationTree(root,revision,newPaths.slice(offset,offset + 32));
    }
  }
  const rows = parseFiles(root,revision,previous || paths ? selected() : formalFiles(root,revision));
  if (paths && (rows.length !== newPaths.length || rows.some(row => row.record?.id !== paths.get(row.stamp.path)))) {
    throw unresolvedPartition();
  }
  const replacement = new Map<string,FormalEntry>();
  const changed = new Set<string>();
  for (const path of changedPaths) {
    const earlier = previous?.byPath(path);
    if (earlier?.id) changed.add(earlier.id);
  }
  for (const row of rows) {
    if (!row.record) continue;
    const id = row.record.id;
    const older = previous?.stamp(id);
    if (replacement.has(id) || older && !changedPaths.has(older.path)) {
      throw new Problem('stale_input','知识身份重复 ' + id);
    }
    replacement.set(id,row);
    changed.add(id);
  }
  const catalog: FormalCatalog | undefined = previous?.revision === revision ? undefined
    : { source,revision,rows,removed:[...changedPaths],replace:!previous };
  const oldStamps = new Map<string,FormalStamp | undefined>();
  function oldStamp(id: string) {
    if (!oldStamps.has(id)) oldStamps.set(id,previous?.stamp(id));
    return oldStamps.get(id);
  }
  function stamp(id: string) {
    const old = oldStamp(id);
    return replacement.get(id)?.stamp ?? (old && !changedPaths.has(old.path) ? old : undefined);
  }

  const readRecords = new Map<string,RecordPage | undefined>();
  function readRecord(id: string) {
    if (!readRecords.has(id)) {
      readRecords.set(id,stamp(id) ? replacement.get(id)?.record ?? previous?.record(id) : undefined);
    }
    return readRecords.get(id);
  }

  function checkPartitionReferences(record: RecordPage) {
    if (citations(record).some(ref => !stamp(unversionedRef(ref)))) {
      throw new Problem('unavailable','正式发布分区未覆盖所需的跨页依据');
    }
    const rules = declaredPrecedence(record);
    const decisions = [record.approval?.authority, ...(record.claims ?? []).map(clause => clause.approval?.authority),
      ...rules.map(rule => rule.authority)];
    const endpoints = rules.flatMap(rule => [rule.over,...rule.under]);
    if (record.type === 'Decision') {
      if (record.over) endpoints.push(record.over);
      endpoints.push(...[record.under ?? []].flat());
    }
    function hasClaim(ref: string) {
      const owner = readRecord(ref.split('/')[0]!);
      return owner?.claims?.some(clause => claimKey(owner,clause) === ref) ||
        record.claims?.some(clause => claimKey(record,clause) === record.id + '/' + ref);
    }
    if (decisions.some(id => id?.trim() && readRecord(id)?.type !== 'Decision') || endpoints.some(ref => !hasClaim(ref))) {
      throw new Problem('unavailable','正式发布分区未覆盖所需的审批或优先关系');
    }
  }

  function projectionInput(selected?: ReadonlySet<string>) {
    const stamps = new Map<string,FormalStamp>();
    const items: { record: RecordPage; stamp: FormalStamp }[] = [];
    let bytes = 0;
    const push = (record: RecordPage | undefined, current: FormalStamp | undefined) => {
      if (!record || !current) return;
      bytes += Buffer.byteLength(canonical(record));
      if (bytes > legacyBodyLimit) throw tooLarge();
      items.push({ record,stamp:current });
      stamps.set(record.id,current);
    };
    if (selected) for (const id of selected) {
      const current = stamp(id);
      if (current) push(readRecord(id),current);
    } else {
      for (const record of previous?.records() ?? []) {
        const old = oldStamp(record.id);
        if (old && !changedPaths.has(old.path)) push(record,old);
      }
      for (const row of replacement.values()) push(row.record,row.stamp);
    }
    if (paths) for (const { record } of items) checkPartitionReferences(record);
    items.sort((a,b) => Buffer.compare(Buffer.from(a.stamp.path),Buffer.from(b.stamp.path)));
    return { records:items.map(row => row.record), stamps };
  }

  function affected(target: Target, state: State, rollback: boolean, supplied: Iterable<string> = []) {
    const active = contents(state.active);
    if (!previous || !state.active || rollback || target.allowed || target.together?.length || target.migrations?.length ||
        state.withdrawn.length || Object.keys(state.floor).length || state.active.limited && !target.partition ||
        active.some(page => !page.input || page.commitment !== target.readback?.commitment)) return;
    const drift = previous.drift(closureLimit + 1);
    const pending = inFlight(target,state);
    const former = new Map([...active,...pending.flatMap(item => item.group.pages)].map(page => [page.object,page]));
    const seeds = new Set([...changed,...drift,...supplied,...pending.flatMap(item => item.group.objects)]);
    const overlay = new Map<string,Set<string>>();
    const terms = (source?: FormalStamp) => [...source?.wake ?? [],...source?.read ?? []];
    function register(id: string, keys: string[]) {
      for (const term of keys) {
        const pages = overlay.get(term) ?? new Set<string>();
        pages.add(id);
        overlay.set(term,pages);
      }
    }
    for (const [id,row] of replacement) register(id,terms(row.stamp));
    for (const id of seeds) {
      const page = former.get(id);
      if (page) register(id,[...page.includes,...terms(page.input)]);
    }
    const revisions = new Set([previous.revision,...active.map(row => row.version)].filter(id => id !== revision));
    let admitted = seeds.size;
    try {
      if (admitted > closureLimit) return;
      return projectionClosure(seeds,revisions.size ? [...revisions,revision] : [],key => {
        const readers = previous!.dependents(key,closureLimit + 1);
        if ((admitted += readers.length + (overlay.get(key)?.size ?? 0)) > closureLimit) throw new BroadClosure();
        return [...readers,...overlay.get(key) ?? []];
      }, id => {
        const earlier = former.get(id);
        return [...terms(stamp(id)),...terms(oldStamp(id)),...terms(earlier?.input),...earlier?.includes ?? []];
      });
    } catch (error) {
      if (error instanceof BroadClosure) return;
      throw error;
    }
  }
  return { catalog, reads:rows.length, projectionInput, affected };
}
