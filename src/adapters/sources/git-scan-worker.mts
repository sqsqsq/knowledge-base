import { openScan, type Checkpoint } from '../workspace/scan-store.mjs';
import { hasCommit } from '../../access/git.mjs';
import { Problem } from '../../shared/values.mjs';
import { maxBatchMembers, skipped, versionedMember, type Member } from './members.mjs';
import { treeEntries } from './tree-stream.mjs';

export type GitScanWorkerArgs = [root: string, workspace: string, task: string, partition: string];

const [root, workspace, id, partition] = process.argv.slice(2);
try {
  if (!root || !workspace || !id || !partition) throw new Error('Missing scan identity');
  const scan = openScan(root, workspace, id);
  const { task, state } = scan.state();
  const source = task.sources[state.source];
  if (state.phase !== 'listing' || String(state.source) !== partition || !source?.commit ||
      !hasCommit(source.root, source.commit)) throw new Problem('stale_input', '固定提交或清点位置已变化');
  const allowed = source.selection && new Set(source.selection.paths);
  let cursor = 0;
  let point: Checkpoint = state;
  let batch: Member[] = [];
  for await (const entry of treeEntries(source.root, source.commit)) {
    if (allowed && !allowed.has(entry.path)) continue;
    allowed?.delete(entry.path);
    if (entry.path.split('/').some(part => ['.kb', '.git'].includes(part.toLowerCase()))) continue;
    const member = versionedMember(entry);
    if (++cursor <= state.cursor) continue;
    batch.push(member);
    if (batch.length === maxBatchMembers) {
      point = scan.append(point, batch);
      batch = [];
    }
  }
  if (cursor < state.cursor) throw new Problem('stale_input', '固定提交的成员不再可读');
  if (batch.length) point = scan.append(point, batch);
  const next = state.source + 1 < task.sources.length
    ? { phase: 'listing' as const, source: state.source + 1, cursor: 0 }
    : { phase: 'scanning' as const, source: 0, cursor: 0 };
  scan.seal(point, next, [...allowed ?? []].map(path => skipped(path, '获准成员未取得')));
} catch (error) {
  process.exitCode = error instanceof Problem && error.result === 'stale_input' ? 4 : 5;
}
