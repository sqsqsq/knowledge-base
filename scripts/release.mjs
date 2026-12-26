import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { accessApiVersion, protocols } from '../src/ports/access.mts';
import { workspaceApiVersion, workspaceCompatibility } from '../src/ports/workspace-version.mts';
import { workspaceCommands } from '../src/api/workspace-request.mts';

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function inputs() {
  const fixed = ['package.json', 'package-lock.json', 'tsconfig.json', 'tsconfig.access.json',
    'scripts/build.mjs', 'scripts/release.mjs', 'scripts/package-access.mjs', 'scripts/package-workspace.mjs'];
  for (const dir of ['src', 'rules', 'hosts', 'skills/access', 'skills/workspace']) {
    for (const name of readdirSync(dir, { recursive: true })) {
      const path = join(dir, name);
      if (statSync(path).isFile()) fixed.push(path.replaceAll('\\', '/'));
    }
  }
  return fixed.sort();
}

function sourceCommit(files) {
  const git = args => execFileSync('git', ['--no-replace-objects', ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  try {
    const commit = git(['rev-parse', '--verify', 'HEAD']);
    const tracked = new Set(git(['ls-tree', '-r', '-z', '--name-only', '--full-name', commit, '--', ...files]).split('\0'));
    if (files.every(file => tracked.has(file)) && !git(['status', '--porcelain=v1', '--', ...files])) return commit;
  } catch {
    // Source archives and workspaces without a commit still have a reproducible input digest.
  }
  return null;
}

export function release(workspace, distribution = 'archive') {
  const files = inputs();
  const fingerprint = sha256(JSON.stringify(files.map(path => [path, sha256(readFileSync(path))])));
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  const packages = lock.packages;
  return {
    version, source: { commit: sourceCommit(files), fingerprint }, role: workspace ? 'workspace' : 'access',
    distribution,
    ...protocols,
    apiVersion: workspace ? workspaceApiVersion : accessApiVersion,
    runtime: { node: '24.x', git: 'Git sources and formal Git references',
      ...(workspace ? { python: '3.10+ for Python AST' } : {}) },
    dependencies: { yaml: packages['node_modules/yaml'].version,
      ...(workspace ? { typescript: packages['node_modules/typescript'].version } : {}) },
    ...(workspace ? { ...workspaceCompatibility, commands: workspaceCommands } : {}),
  };
}

export function releaseDirectory(metadata) {
  return join('dist', 'releases', metadata.version + '-' + metadata.source.fingerprint);
}

export function report(path) {
  process.stdout.write(JSON.stringify({ archive: path, sha256: sha256(readFileSync(path)) }) + '\n');
}
