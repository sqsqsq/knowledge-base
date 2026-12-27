import { spawnSync } from 'node:child_process';
import { lstatSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { directory } from './directory.mjs';

function executable() {
  const selected = process.env.KB_GIT_EXE;
  if (selected !== undefined) {
    if (isAbsolute(selected) && statSync(selected, { throwIfNoEntry: false })?.isFile()) return selected;
    throw new Error('Git unavailable');
  }
  for (const folder of (process.env.Path ?? '').split(delimiter)) {
    if (!isAbsolute(folder)) continue;
    const path = join(folder, 'git.exe');
    if (statSync(path, { throwIfNoEntry: false })?.isFile()) return path;
  }
  throw new Error('Git unavailable');
}

export function gitEnvironment() {
  const git = executable();
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/^GIT_/i.test(name)) delete env[name];
  Object.assign(env, {
    GIT_CONFIG_GLOBAL: 'NUL', GIT_CONFIG_NOSYSTEM: '1', GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '',
  });
  return { git, env };
}

function gitAt(root: string) {
  const { git, env } = gitEnvironment();
  function bytes(args: string[], allowMissing = false, input?: string) {
    const result = spawnSync(git, ['--no-replace-objects', '-c', 'core.fsmonitor=false', ...args], {
      cwd: root, env, windowsHide: true, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'], input,
      maxBuffer: 64 * 1024 * 1024,
    });
    if (result.status === 0) return result.stdout;
    if (allowMissing && result.status === 1) return undefined;
    throw new Error('Git inspection failed');
  }
  function run(args: string[], allowMissing = false) {
    return bytes(args, allowMissing)?.toString('utf8').trim();
  }
  return { run, bytes };
}

export function inspectGit(root: string, entries: string[], ref?: string) {
  if (!entries.includes('.git')) return { status: 'not_git_root' };
  const metadata = lstatSync(join(root, '.git'));
  if (metadata.isFile()) return { status: 'unsupported_gitfile' };
  if (!metadata.isDirectory()) return { status: 'not_git_root' };
  const { run } = gitAt(root);
  if (directory(run(['rev-parse', '--show-toplevel'])!) !== root) return { status: 'not_git_root' };
  if (!ref) return { status: 'readable' };
  if (run(['check-ref-format', ref], true) === undefined) return { status: 'invalid_ref' };
  // Git can expand even a full ref via DWIM. Match its exact name before peeling the object.
  const refs = run(['for-each-ref', '--format=%(refname) %(objectname)', '--', ref]);
  const match = refs?.split('\n').find(line => line.startsWith(ref + ' '));
  if (match) {
    const object = match.slice(ref.length + 1);
    const commit = run(['rev-parse', '--verify', '--quiet', '--end-of-options', object + '^{commit}'], true);
    if (commit) return { status: 'resolved', commit };
    return { status: 'missing_ref' };
  }
  const hasContent = entries.length > 1 || run(['for-each-ref', '--count=1', '--format=%(refname)']) ||
    run(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], true);
  return { status: hasContent ? 'missing_ref' : 'empty' };
}

export function head(root: string) {
  return gitAt(root).run(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], true);
}

export function hasCommit(root: string, commit: string) {
  return gitAt(root).run(['rev-parse', '--verify', '--quiet', commit + '^{commit}'], true) === commit;
}

export function missingBlobs(root: string, objects: string[]) {
  if (!objects.length) return [];
  const data = gitAt(root).bytes(['cat-file', '--batch-check'], false, objects.join('\n') + '\n')!;
  const lines = data.toString('ascii').split('\n');
  return objects.filter((object, index) => !lines[index]?.startsWith(object + ' blob '));
}

export function readBlob(root: string, commit: string, path: string, checkSize?: (size: number) => void) {
  const { bytes } = gitAt(root);
  const row = bytes(['--literal-pathspecs', 'ls-tree', '-zl', '--full-tree', commit, '--', path])!;
  if (!row.length) return undefined;
  const entry = /^(100644|100755) blob ([0-9a-f]+) +(\d+)\t([^\0]+)\0$/.exec(row.toString('utf8'));
  if (!entry || entry[4] !== path) return null;
  checkSize?.(Number(entry[3]));
  return bytes(['cat-file', 'blob', entry[2]!]);
}

export function tree(root: string, commit: string) {
  const { bytes } = gitAt(root);
  return bytes(['ls-tree', '-rzl', '--full-tree', commit])!.toString('utf8').split('\0').filter(Boolean).map(row => {
    const match = /^(\d+) (\w+) ([0-9a-f]+) +([0-9-]+)\t([\s\S]+)$/.exec(row);
    if (!match) throw new Error('Invalid Git tree');
    return { path: match[5]!, object: match[3]!, size: Number(match[4]), regular: ['100644', '100755'].includes(match[1]!) };
  });
}

export function blobs(root: string, files: ReturnType<typeof tree>) {
  const result = new Map<string, Buffer>();
  const { bytes } = gitAt(root);
  let batch: typeof files = [];
  let size = 0;
  function flush() {
    if (!batch.length) return;
    const data = bytes(['cat-file', '--batch'], false, batch.map(file => file.object + '\n').join(''))!;
    let offset = 0;
    for (const file of batch) {
      const line = data.indexOf(10, offset);
      const header = data.toString('ascii', offset, line);
      offset = line + 1;
      if (header === file.object + ' missing') continue;
      if (header !== file.object + ' blob ' + file.size || data[offset + file.size] !== 10) {
        throw new Error('Invalid Git blob');
      }
      result.set(file.path, data.subarray(offset, offset + file.size));
      offset += file.size + 1;
    }
    batch = [];
    size = 0;
  }
  for (const file of files) {
    if (size + file.size > 16 * 1024 * 1024) flush();
    batch.push(file);
    size += file.size;
  }
  flush();
  return result;
}

export function ancestor(root: string, commit: string, head: string) {
  return gitAt(root).run(['merge-base', '--is-ancestor', commit, head], true) !== undefined;
}
