import { gitRows } from '../../access/git.mjs';
import { treeRow } from '../records/formal-git-rows.mjs';

// This is the read-only tree iterator used by production discovery. The pathspec
// is explicit so the formal-record adapter can use the same stream for kb/.
export async function* treeEntries(root: string, revision: string, paths: string[] = []) {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision)) throw new Error('Invalid fixed Git object');
  for await (const row of gitRows(root, ['--literal-pathspecs', 'ls-tree', '-rzl', '--full-tree', revision, '--', ...paths])) yield treeRow(row);
}
