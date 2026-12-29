import type { Task } from './item.mjs';
import type { Ports } from '../../ports/workspace.mjs';
import { maxBatchBytes, maxBatchMembers } from '../../ports/source.mjs';
import { extractBatch, linkScan, reuseFrom } from './scan.mjs';
import type { Production, ScanStore, Checkpoint } from './io.mjs';
import type { Scan } from '../../knowledge/inventory.mjs';

function nextPartition(task: Task, state: Checkpoint, next: Checkpoint['phase']): Checkpoint {
  return state.source + 1 < task.sources.length ? { ...state, source: state.source + 1, cursor: 0 } :
    { phase: next, source: 0, cursor: 0 };
}

export function runScan(io: Production, task: Task, store: ScanStore, start: Checkpoint,
    previous: Task | undefined, check: () => void, complete: (task: Task, reused: string[]) => void, ports?: Ports,
    loadPrevious?: (source: string, paths: string[]) => Scan) {
  let state = start;
  let snapshot = '';
  let sourceNumber = -1;
  const reuse = reuseFrom(task, previous, loadPrevious);
  const checkedBeforePause = start.phase === 'linking' ? task.sources.length : start.phase === 'checking' ? start.source : 0;
  if (checkedBeforePause) check();
  for (let source = 0; source < checkedBeforePause; source++) {
    const fixed = task.sources[source]!;
    io.sources.recheck(task, fixed, { ...start, source });
  }
  // A task over K alone has nothing to list, extract or recheck.
  if (state.phase === 'listing' && !task.sources.length) {
    const next: Checkpoint = { phase: 'linking', source: 0, cursor: 0 };
    store.advance(state, next);
    state = next;
  }
  while (state.phase !== 'ready') {
    check();
    const fixed = task.sources[state.source];
    if (state.phase === 'listing') {
      state = io.sources.list(task, fixed!, state, nextPartition(task, state, 'scanning'));
    } else if (state.phase === 'scanning') {
      if (sourceNumber !== state.source) {
        sourceNumber = state.source;
        snapshot = io.sources.snapshot(store.manifest(state.source, fixed!));
      }
      const list = store.members(state, maxBatchMembers);
      if (!list.length) {
        const next = nextPartition(task, state, 'checking');
        store.advance(state, next);
        state = next;
        continue;
      }
      let bytes = 0;
      let count = 0;
      for (const member of list) {
        if (count && bytes + member.size > maxBatchBytes) break;
        bytes += member.size;
        count++;
      }
      const chunk = extractBatch(io, task, fixed!, snapshot, list.slice(0, count), reuse, ports);
      store.save(state, count, chunk);
      state = { ...state, cursor: state.cursor + count };
    } else if (state.phase === 'checking') {
      io.sources.recheck(task, fixed!, state);
      const next = nextPartition(task, state, 'linking');
      store.advance(state, next);
      state = next;
    } else {
      const linked = saveLinks(task, store, state, check, ports);
      complete(linked.task, linked.reused);
      check();
      store.finish(linked.state, linked.task);
      return;
    }
  }
}

function saveLinks(task: Task, store: ScanStore, state: Checkpoint, check: () => void, ports?: Ports) {
  const collected = store.collect();
  const linked = { ...task, sources: task.sources.map((source, index) => store.manifest(index, source)) };
  const links = linkScan(linked, collected.scan, ports);
  const chunks = Math.ceil(Math.max(links.matches.length, links.extra.length, links.items.length,
    links.transfers?.length ?? 0) / 64);
  while (state.cursor < chunks) {
    check();
    const start = state.cursor * 64;
    state = store.link(state, { matches: links.matches.slice(start, start + 64), extra: links.extra.slice(start, start + 64),
      items: links.items.slice(start, start + 64), transfers: links.transfers?.slice(start, start + 64) });
  }
  delete linked.scan;
  return { task: linked, state, reused: collected.reused };
}
