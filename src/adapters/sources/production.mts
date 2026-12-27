import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { canonical, Problem } from '../../shared/values.mjs';
import type { Checkpoint, Production } from '../../app/production/io.mjs';
import type { SourceVersion, Task } from '../../app/production/item.mjs';
import type { Range } from '../../knowledge/inventory.mjs';
import type { Ports } from '../../ports/workspace.mjs';
import { oversizedMember, selection, type SourceProvider } from '../../ports/source.mjs';
import { ancestor, hasCommit, missingBlobs } from '../records/read/git.mjs';
import { changedMembers, observe, sourceSnapshot } from './material.mjs';
import { fixedSource, directoryMembers, maxBatchMembers, skipped, maxFile, readMembers, canParse,
  type DirectoryMember, type Member } from './members.mjs';
import { openScan } from '../workspace/scan-store.mjs';
type ScanStore = ReturnType<typeof openScan>;
import type { GitScanWorkerArgs } from './git-scan-worker.mjs';
import { ManagedMemberUnavailable, managedDifference, managedPage, managedRead, openManaged } from './managed.mjs';

function listDirectory(store: ScanStore, checkpoint: Checkpoint, fixed: SourceVersion, next: Checkpoint) {
  let state = checkpoint;
  let batch: Member[] = [];
  for (const member of directoryMembers(fixed, store.last(state))) {
    batch.push(member);
    if (batch.length === maxBatchMembers) {
      state = store.append(state, batch);
      batch = [];
    }
  }
  if (batch.length) state = store.append(state, batch);
  const files = store.manifest(state.source, fixed).files ?? {};
  const missing = fixed.selection?.paths.filter(path => !Object.hasOwn(files, path)) ?? [];
  store.seal(state, next, missing.map(path => skipped(path, '获准成员未取得')));
  return next;
}

function listGit(root: string, task: Task, store: ScanStore, state: Checkpoint) {
  const helper = fileURLToPath(new URL('./git-scan-worker.mjs', import.meta.url));
  const args: GitScanWorkerArgs = [root, task.workspace, task.task, String(state.source)];
  const run = spawnSync(process.execPath, [helper, ...args], { windowsHide: true, stdio: 'ignore' });
  if (run.status === 4) throw new Problem('stale_input', '固定提交或清点位置已变化');
  if (run.status === 5) throw new Problem('unavailable', '无法完成固定 Git 成员枚举，可接续原任务');
  if (run.status !== 0) throw new Problem('unavailable', '清点进程已中断，可接续原任务');
  return store.state().state;
}

function directoryUnchanged(store: ScanStore, state: Checkpoint, fixed: SourceVersion, checkAccess: boolean) {
  let checkpoint = { ...state, cursor: 0 };
  let expected = store.members(checkpoint, maxBatchMembers);
  let index = 0;
  const missing = new Set(fixed.selection?.paths);
  const failure = () => new Problem('stale_input', '普通来源的固定成员或内容已变化，请重新建立调查');
  function compare({ permissionDenied, ...member }: DirectoryMember) {
    if (index === expected.length && expected.length) {
      checkpoint = { ...checkpoint, cursor: checkpoint.cursor + index };
      expected = store.members(checkpoint, maxBatchMembers);
      index = 0;
    }
    const prior = expected[index++];
    // Older scans retain only the path of an oversize member and expose no parsed content for it.
    if (checkAccess && prior?.path === member.path && prior.key === null &&
        prior.skipped === oversizedMember && member.skipped === oversizedMember) return;
    if (canonical(member) === canonical(prior)) return;
    if (permissionDenied && prior && (prior.path === member.path || member.path.endsWith('/') && prior.path.startsWith(member.path))) {
      throw new Problem('out_of_scope', '来源成员当前不可读取，请核对授权');
    }
    throw failure();
  }
  for (const member of directoryMembers(fixed, '', checkAccess)) {
    missing.delete(member.path);
    compare(member);
  }
  for (const path of missing) compare(skipped(path, '获准成员未取得'));
  if (index !== expected.length || expected.length && store.members(
    { ...checkpoint, cursor: checkpoint.cursor + index }, 1).length) throw failure();
}

function recordedUnavailable(store: ScanStore, source: number, fixed: SourceVersion) {
  const snapshot = sourceSnapshot(fixed);
  return store.reviewRows('ranges', (_task, _revision, rows) => {
    const paths = new Set<string>();
    rows({ source, chunk: 0, offset: 0 }, (value, position) => {
      if (position.source !== source) return false;
      const range = value as Range;
      if (range.source === fixed.id && range.snapshot === snapshot && range.raw === 'unavailable') paths.add(range.path);
      return true;
    });
    return paths;
  });
}

function managedUnchanged(provider: SourceProvider | undefined, store: ScanStore, source: number, header: SourceVersion,
    allowUnavailableMembers = false) {
  const fixed = store.manifest(source, header);
  const expected = new Set(Object.keys(fixed.files ?? {}));
  const seenCursors = new Set<string>();
  let priorUnavailable: Set<string> | undefined;
  let cursor: string | undefined;
  do {
    const page = managedPage(provider, fixed, cursor, maxBatchMembers, maxFile);
    if (page.limits.some(limit => !fixed.limits?.includes(limit))) {
      throw new Problem('out_of_scope', '受管来源覆盖已收窄，请核对授权');
    }
    for (const member of page.members) {
      if (!expected.delete(member.path)) throw new Problem('stale_input', '受管来源固定成员已变化，请重新建立调查');
      const before = fixed.members?.[member.path];
      const earlierOversize = !before && fixed.skipped?.[member.path] === oversizedMember && member.skipped === oversizedMember;
      if (!earlierOversize && canonical(before) !== canonical(member.remote)) {
        throw new Problem('stale_input', '受管来源固定内容已变化，请重新建立调查');
      }
      if (!member.skipped && member.remote) {
        try {
          managedRead(provider, fixed, member.remote);
        } catch (error) {
          if (!(error instanceof ManagedMemberUnavailable)) throw error;
          if (allowUnavailableMembers) continue;
          priorUnavailable ??= recordedUnavailable(store, source, fixed) ?? new Set();
          if (!priorUnavailable.has(member.path)) throw error;
        }
      }
    }
    cursor = page.next;
    if (cursor && seenCursors.has(cursor)) throw new Problem('unavailable', '受管来源无法复验当前成员范围');
    if (cursor) seenCursors.add(cursor);
  } while (cursor);
  if (expected.size) throw new Problem('out_of_scope', '受管来源当前未授权原有成员，请核对授权');
}

export function productionSources(root: string, ports?: Ports): Production['sources'] {
  const provider = ports?.sourceProvider;
  const read: Production['sources']['read'] = (task, source, path, lines) => observe(task, source, path, lines, provider);
  const check: Production['sources']['check'] = (source, checkRevision) => {
    if (source.managed) {
      const live = openManaged(provider, source.id, source.managed);
      if (live.limits.some(limit => !source.limits?.includes(limit))) {
        throw new Problem('stale_input', '受管来源的当前覆盖已变化');
      }
      return true;
    }
    if (canonical(source.selection) !== canonical(selection(ports, source))) {
      throw new Problem('out_of_scope', '来源授权或适配版本变化，请重新登记');
    }
    return !checkRevision || !source.commit || hasCommit(source.root, source.commit);
  };
  return {
    fix: source => fixedSource(source, ports),
    check,
    verify(task, source, scanned, manual, query) {
      if (!check(source, true)) return [source.id + ' 原提交不可用'];
      const gaps: string[] = [];
      if (source.commit && source.files) {
        const objects = [...new Set([...scanned, ...manual]
          .map(ref => source.files?.[ref.path]).filter((id): id is string => !!id))];
        return missingBlobs(source.root, objects).length ? [source.id + ' 固定对象不可读'] : [];
      }
      if (source.kind === 'directory' && !source.selection && query && changedMembers(source)) gaps.push(source.id + ' 反查范围成员已变化');
      if (source.kind === 'directory' || source.managed) {
        for (const path of new Set(scanned.map(ref => ref.path))) {
          try {
            read(task.task, source, path);
          } catch (error) {
            if (!(error instanceof Problem) || error.result !== 'stale_input') throw error;
            gaps.push(source.id + '/' + path + ' ' + error.message);
          }
        }
      }
      for (const entry of manual) {
        try {
          if (read(task.task, source, entry.path, entry.lines).observation.id !== entry.id) gaps.push(source.id + ' 原证据已变化');
        } catch (error) {
          if (!(error instanceof Problem) || error.result !== 'stale_input') throw error;
          gaps.push(source.id + ' ' + error.message);
        }
      }
      return gaps;
    },
    list(task, fixed, state, next) {
      const store = openScan(root, task.workspace, task.task);
      if (fixed.managed) {
        const page = managedPage(provider, fixed, store.sourcePage(state)?.next, maxBatchMembers, maxFile);
        const receipt = { next: page.next, limits: page.limits };
        if (page.next !== undefined) return store.append(state, page.members, receipt);
        store.seal(state, next, page.members, receipt);
        return next;
      }
      return fixed.commit ? listGit(root, task, store, state) : listDirectory(store, state, fixed, next);
    },
    recheck(task, fixed, state, checkAccess = false, options) {
      if (fixed.managed) {
        if (checkAccess) managedUnchanged(provider, openScan(root, task.workspace, task.task), state.source, fixed,
          options?.allowUnavailableMembers);
        else check(fixed, true);
      } else if (!fixed.commit) directoryUnchanged(openScan(root, task.workspace, task.task), state, fixed, checkAccess);
    },
    snapshot: sourceSnapshot,
    read,
    readBatch: (source, members) => readMembers(source, members, ports),
    parseable: path => canParse(path, ports),
    missingCached(source, members) {
      return source.commit ? new Set(missingBlobs(source.root, [...new Set(members.map(member => member.key!))])) : new Set();
    },
    linked(previous, next) {
      if (previous.managed || next.managed) return previous.managed?.scope === next.managed?.scope;
      return !previous.commit || !next.commit || previous.commit === next.commit ||
        hasCommit(next.root, previous.commit) && ancestor(next.root, previous.commit, next.commit);
    },
    differences(previous, next) {
      const byId = new Map(previous.map(source => [source.id, source]));
      return next.flatMap(current => {
        const old = byId.get(current.id);
        return old?.managed && current.managed && current.managed.revision !== old.managed.revision ?
          [managedDifference(provider, old, current, maxFile)] : [];
      });
    },
  };
}
