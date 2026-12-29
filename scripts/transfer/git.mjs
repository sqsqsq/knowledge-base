import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cleanEnv, commitId, digest, hash, hexDigest, inventory,
  realDirectory, requireThat, run, safePath, versionParts } from './fs.mjs';

export function git(repo, args, extraEnv = {}, input) {
  return run('git', ['--no-replace-objects', '-c', 'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'),
    '-c', 'core.autocrlf=false', '-c', 'core.eol=lf', '-c', 'core.quotePath=false', ...args], {
    cwd: repo, env: { ...cleanEnv(), GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', ...extraEnv }, input,
  });
}

function optional(runGit, codes = [1]) {
  try { return runGit().trim(); }
  catch (error) {
    if (codes.includes(error.cause?.status)) return null;
    throw error;
  }
}

export function repository(path) {
  const root = realDirectory(path);
  const actual = optional(() => git(root, ['rev-parse', '--show-toplevel']), [128]);
  requireThat(actual && realDirectory(resolve(actual)) === root, 'Select the exact root of an existing local Git worktree.');
  return root;
}

export function ref(repo, name) {
  return optional(() => git(repo, ['rev-parse', '--verify', '--quiet', '--end-of-options', name + '^{commit}']));
}

export const ancestor = (repo, before, after) => before === after ||
  optional(() => git(repo, ['merge-base', '--is-ancestor', before, after])) !== null;

export function committedTree(repo, commit) {
  requireThat(commitId(commit), 'Expected a full Git commit ID.');
  return git(repo, ['ls-tree', '-r', '-z', '--full-tree', commit]).split('\0').filter(Boolean).map(line => {
    const match = /^(100644|100755) blob [a-f0-9]+\t(.+)$/u.exec(line);
    requireThat(match, 'Snapshot contains a link, submodule or nonregular file: ' + line);
    return [safePath(match[2]), match[1]];
  });
}

export function snapshotPath(file) {
  const allowed = /^(?:(?:docs|examples|hosts|rules|scripts|skills|src|tests)\/.+|\.gitattributes|\.gitignore|AGENTS\.md|README\.md|package(?:-lock)?\.json|tsconfig(?:\.[a-z-]+)?\.json)$/;
  const privatePath = /(?:^|\/)(?:node_modules|dist|temp|reports|local|\.kb|\.npmrc|\.env(?:\.[^/]*)?|kb\.(?:workspace|sources|targets|reading)\.json|[^/]*\.sqlite(?:-(?:wal|shm|journal))?|[^/]*\.pem)(?:\/|$)|^docs\/site\//i;
  return allowed.test(file) && !privatePath.test(file);
}

export function checkout(repo, commit, stage) {
  const copy = join(stage, 'source');
  git(stage, ['-c', 'protocol.file.allow=always', 'clone', '--quiet', '--shared', '--no-checkout',
    '--no-tags', '--template=', '--', repo, copy]);
  git(copy, ['checkout', '--detach', '--quiet', commit]);
  return copy;
}

export function checkoutTree(repo, commit, stage, name = 'checkout') {
  const root = join(stage, name);
  mkdirSync(root);
  const env = { GIT_INDEX_FILE: join(stage, name + '-index') };
  git(repo, ['--work-tree=' + root, 'read-tree', commit], env);
  git(repo, ['--work-tree=' + root, 'checkout-index', '--all', '--prefix=' + root.replaceAll('\\', '/') + '/'], env);
  return root;
}

export function sourceSnapshot(root, modes) {
  const files = inventory(root, new Set(['.git']));
  const modeMap = new Map(modes);
  requireThat(modes.length === Object.keys(files).length && Object.keys(files).every(file => modeMap.has(file)),
    'Source checkout differs from the tracked export paths.');
  return Object.fromEntries(Object.entries(files).map(([file, sha256]) => [file, { mode: modeMap.get(file), sha256 }]));
}

const standardRef = 'refs/heads/standard';
const importTag = version => 'refs/tags/import/v' + version;

function importRecord(repo, commit) {
  if (!commitId(commit)) return null;
  const msg = git(repo, ['show', '-s', '--format=%B', commit]);
  const row = /^KB-Import-Record: (.+)$/m.exec(msg);
  if (!row) return null;
  try {
    const record = JSON.parse(row[1]);
    if (!versionParts(record.version) || !commitId(record.commit) || !hexDigest(record.fingerprint) ||
        !hexDigest(record.snapshot)) return null;
    return record;
  } catch { return null; }
}

export function mainlineState(repo, imported, bootstrap = false) {
  const branch = optional(() => git(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD']));
  const head = ref(repo, 'HEAD');
  const origin = optional(() => git(repo, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']));
  let mainline = origin?.startsWith('refs/remotes/origin/') ? origin.slice('refs/remotes/origin/'.length) : null;
  mainline ??= importRecord(repo, imported)?.mainline ?? null;
  if (!mainline && bootstrap && branch && branch !== 'standard') {
    const branches = git(repo, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).trim().split('\n').filter(Boolean);
    if (!branches.length || branches.length === 1 && branches[0] === branch) mainline = branch;
  }
  return { branch, head, mainline: mainline === 'standard' ? null : mainline };
}

export function statusGit(repo, version, previousImport) {
  const standard = ref(repo, standardRef);
  const imported = ref(repo, importTag(version));
  const record = importRecord(repo, standard);
  const { branch, head, mainline } = mainlineState(repo, previousImport ?? standard ?? imported, !standard && !imported && !previousImport);
  const changes = git(repo, ['status', '--porcelain=v1', '--untracked-files=all']).trimEnd();
  const history = git(repo, ['tag', '--list', 'import/v*']).trim().split('\n').filter(Boolean);
  return { repo, branch, head, mainline, standard, imported, record, changes, history,
    integrated: !!(head && mainline && branch === mainline && imported && ancestor(repo, imported, head)),
    missingImportTag: !!(record && ref(repo, importTag(record.version)) !== standard) };
}

function snapshotIdentity(source, files) {
  return { version: source.version, commit: source.source.commit, fingerprint: source.source.fingerprint,
    snapshot: hash(JSON.stringify(files)) };
}

function verifyImport(repo, commit, stage, incoming, name) {
  const recorded = importRecord(repo, commit);
  requireThat(recorded, 'The selected commit has no import record.');
  const former = sourceSnapshot(checkoutTree(repo, commit, stage, name), committedTree(repo, commit));
  const hashFormer = hash(JSON.stringify(former));
  requireThat(recorded.snapshot === hashFormer, 'Recorded import snapshot differs from its actual Git checkout.');
  if (incoming) requireThat(Object.entries(incoming).every(([key, value]) => recorded[key] === value),
    'This version already names a different source snapshot.');
  return former;
}

function compareSnapshots(before, after) {
  const deleted = Object.keys(before).filter(path => !after[path]);
  const added = Object.keys(after).filter(path => !before[path]);
  const modified = Object.keys(after).filter(path => before[path] &&
    (before[path].sha256 !== after[path].sha256 || before[path].mode !== after[path].mode));
  const renamed = [];
  for (const path of [...deleted]) {
    const same = (left, right) => left.sha256 === right.sha256 && left.mode === right.mode;
    const matches = added.filter(next => same(before[path], after[next]));
    if (matches.length !== 1 || deleted.filter(old => same(before[old], after[matches[0]])).length !== 1) continue;
    renamed.push({ from: path, to: matches[0] });
    deleted.splice(deleted.indexOf(path), 1);
    added.splice(added.indexOf(matches[0]), 1);
  }
  return { added, modified, deleted, renamed };
}

function isNewer(next, previous) {
  const a = versionParts(next);
  const b = versionParts(previous);
  const differing = a.findIndex((part, index) => part !== b[index]);
  return differing !== -1 && a[differing] > b[differing];
}

function assertStandardNotCheckedOut(repo) {
  requireThat(!git(repo, ['worktree', 'list', '--porcelain']).split(/\r?\n/).includes('branch ' + standardRef),
    'Leave standard checked out in no worktree before updating its ref.');
}

function updateRefs(repo, rows) {
  git(repo, ['update-ref', '--no-deref', '--stdin'], {}, ['start', ...rows, 'prepare', 'commit', ''].join('\n'));
}

function assertSameStatus(repo, previous, version, previousImport) {
  requireThat(JSON.stringify(statusGit(repo, version, previousImport)) === JSON.stringify(previous), 'Git state changed after preview. Retry from status.');
}

export async function importSource({ repo, source, files, extracted, stage, apply, acceptReadme, previousImport }) {
  const { version } = source;
  const state = statusGit(repo, version, previousImport);
  requireThat(state.branch && state.branch !== 'standard' && !state.changes,
    'Import requires a clean attached main worktree. Finish pending changes first.');
  requireThat(![standardRef, importTag(version)].some(name =>
    optional(() => git(repo, ['symbolic-ref', '--quiet', name]))), 'Import requires direct standard and import refs.');
  requireThat(state.standard || previousImport || !state.history.length, 'Recover standard with --previous-import <verified commit> first.');
  requireThat(state.mainline && state.branch === state.mainline, state.mainline ?
    'Check out the repository mainline ' + state.mainline + ' before importing.' :
    'Cannot identify the mainline from local Git references or the verified import record.');
  const gitDir = git(repo, ['rev-parse', '--absolute-git-dir']).trim();
  requireThat(!['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer']
    .some(name => existsSync(join(gitDir, name))), 'Complete or abort the in-progress Git operation before importing.');
  const incoming = snapshotIdentity(source, files);
  const recovery = previousImport !== undefined;
  const base = previousImport ?? state.standard;
  if (recovery) {
    requireThat(commitId(base) && ref(repo, base) === base && (!state.standard || state.standard === base),
      'Recovery requires the exact verified import commit, without replacing an existing standard ref.');
    requireThat(!state.standard || state.missingImportTag, 'No standard ref or import tag needs repair.');
  }
  if (base) requireThat(state.standard || recovery, 'Verify the prior import before rebuilding standard.');

  if (state.imported) verifyImport(repo, state.imported, stage, incoming, 'existing-version');
  let former = {};
  let parent = base;
  if (base) {
    former = verifyImport(repo, base, stage, undefined, 'prior-import');
    const record = importRecord(repo, base);
    const tag = ref(repo, importTag(record.version));
    requireThat(tag === base || recovery && !tag, 'The standard ref needs its matching verified import tag.');
    if (recovery) {
      requireThat(tag || state.standard || base === state.imported, 'Verify the missing ref against a retained import tag or standard.');
      const plan = { result: 'recovery_preview', branch: state.branch, importCommit: base, version: record.version, tag: importTag(record.version) };
      if (!apply) return plan;
      assertSameStatus(repo, state, version, previousImport);
      assertStandardNotCheckedOut(repo);
      updateRefs(repo, [...(!state.standard ? ['create ' + standardRef + ' ' + base] : ['verify ' + standardRef + ' ' + base]),
        ...(!tag ? ['create ' + importTag(record.version) + ' ' + base] : ['verify ' + importTag(record.version) + ' ' + base])]);
      return { ...plan, result: 'restored' };
    }
    if (state.imported) {
      requireThat(ancestor(repo, state.imported, base), 'Import tag is outside the verified standard history.');
      return { result: 'already_imported', importCommit: state.imported, branch: state.branch, version };
    }
    requireThat(isNewer(version, record.version), 'Import only accepts a newer version than the verified standard.');
    requireThat(state.head && ancestor(repo, base, state.head), 'Finish integrating the last import before accepting another version.');
  } else {
    const ignored = git(repo, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard']);
    requireThat(!ignored, 'First import requires an empty worktree or a README-only worktree without extra files.');
    if (state.head) {
      const tracked = committedTree(repo, state.head);
      requireThat(tracked.length === 1 && /^readme(?:\.md)?$/i.test(tracked[0][0]) &&
        git(repo, ['rev-list', '--count', state.head]).trim() === '1',
      'Refusing to overwrite an existing project.');
      const file = tracked[0][0];
      former = { [file]: { mode: tracked[0][1], sha256: digest(join(repo, file)) } };
      parent = state.head;
    } else {
      requireThat(!git(repo, ['for-each-ref', '--format=%(refname)', 'refs/heads']).trim(), 'Unborn worktree belongs to an existing project.');
    }
  }

  const differences = compareSnapshots(former, files);
  const changed = [...differences.added, ...differences.modified, ...differences.deleted,
    ...differences.renamed.flatMap(row => [row.from, row.to])];
  const readme = !base && parent ? Object.keys(former)[0] : null;
  const plan = { result: 'import_preview', branch: state.branch, importBranch: 'standard', parent,
    ...incoming, differences, readme: readme && { path: readme, previous: readFileSync(join(repo, readme), 'utf8') },
    configurationReview: changed.filter(file => /(?:example\.json$|^docs\/enterprise\/|^src\/enterprise\/.*config)/.test(file)),
    compatibilityReview: changed.filter(file => /(?:^src\/ports\/|migrat|version|package-lock\.json$)/.test(file)),
    installedVersion: 'unverified' };
  if (!apply) return plan;
  requireThat(!readme || acceptReadme, 'Confirm the previewed placeholder is safe to replace, then specify --accept-readme.');
  assertSameStatus(repo, state, version, previousImport);
  assertStandardNotCheckedOut(repo);
  const env = { GIT_INDEX_FILE: join(stage, 'import-index') };
  const args = ['--work-tree=' + extracted];
  git(repo, [...args, 'add', '--force', '--', '.'], env);
  const executable = Object.keys(files).filter(path => files[path].mode === '100755');
  if (executable.length) git(repo, [...args, 'update-index', '--chmod=+x', '--', ...executable], env);
  const tree = git(repo, ['write-tree'], env).trim();
  const imported = git(repo, ['-c', 'commit.gpgSign=false', 'commit-tree', tree, ...(parent ? ['-p', parent] : []),
    '-m', 'Import KB Enterprise ' + version, '-m', 'KB-Import-Record: ' + JSON.stringify({ ...incoming, mainline: state.mainline })]).trim();
  verifyImport(repo, imported, stage, incoming, 'import-roundtrip');
  assertSameStatus(repo, state, version, previousImport);
  updateRefs(repo, [base ? 'update ' + standardRef + ' ' + imported + ' ' + base : 'create ' + standardRef + ' ' + imported,
    'create ' + importTag(version) + ' ' + imported]);
  return { ...plan, result: 'imported', importCommit: imported };
}

export function verifiedImport(repo, source, files, stage) {
  const imported = ref(repo, importTag(source.version));
  requireThat(imported, 'The matching import tag has not been verified or is missing.');
  verifyImport(repo, imported, stage, snapshotIdentity(source, files), 'verified-import');
  return imported;
}
