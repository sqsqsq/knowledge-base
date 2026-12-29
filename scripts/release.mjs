import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { accessApiVersion, protocols } from '../src/ports/access.mts';
import { workspaceApiVersion, workspaceCompatibility } from '../src/ports/workspace-version.mts';
import { workspaceCommands } from '../src/api/workspace-request.mts';
import { buildProjects, buildTarget } from './build-targets.mjs';

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const trees = ['src', 'rules', 'hosts', 'skills/access', 'skills/workspace', 'skills/enterprise'];
const inputTrees = () => existsSync('site') ? [...trees, 'site'] : trees;
const fixed = ['.gitattributes', 'package.json', 'package-lock.json', ...buildProjects,
  'scripts/build-targets.mjs', 'scripts/build.mjs', 'scripts/site-build.mjs', 'scripts/release.mjs', 'scripts/package-role.mjs',
  'scripts/package-access.mjs', 'scripts/package-workspace.mjs', 'scripts/package-enterprise.mjs'];

export function releaseInputs() {
  const files = [...fixed];
  for (const tree of inputTrees()) {
    for (const entry of readdirSync(tree, { recursive: true, withFileTypes: true })) {
      const path = join(entry.parentPath, entry.name).replaceAll('\\', '/');
      if (entry.isFile()) files.push(path);
      else if (!entry.isDirectory()) throw new Error('Invalid release input: ' + path);
    }
  }
  return files.sort();
}

function sourceCommit(files) {
  const git = args => execFileSync('git', ['--no-replace-objects', ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
  });
  try {
    const commit = git(['rev-parse', '--verify', 'HEAD']).trim();
    const tracked = new Set(git(['ls-tree', '-r', '-z', '--name-only', '--full-tree', commit]).split('\0'));
    if (files.every(file => tracked.has(file)) &&
        !git(['status', '--porcelain=v1', '--', ...fixed, ...inputTrees()]).trim()) return commit;
  } catch {
    // Source archives and workspaces without a commit still have a reproducible input digest.
  }
  return null;
}

export function releaseSource() {
  const files = releaseInputs();
  const fingerprint = sha256(JSON.stringify(files.map(path => [path, sha256(readFileSync(path))])));
  const { version } = json('package.json');
  const lock = json('package-lock.json');
  if (lock.version !== version || lock.packages[''].version !== version) {
    throw new Error('Product version must match the root lock entry.');
  }
  return { version, source: { commit: sourceCommit(files), fingerprint } };
}

export function release(target, distribution = 'archive', source = releaseSource()) {
  const { edition, role } = buildTarget(typeof target === 'boolean'
    ? { edition: 'standard', role: target ? 'workspace' : 'access' } : target);
  const workspace = role === 'workspace';
  const { packages } = json('package-lock.json');
  return {
    ...source, edition, role, distribution, ...protocols,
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
