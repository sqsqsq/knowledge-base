import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { buildTarget } from './build-targets.mjs';
import { release } from './release.mjs';
import { assembleSite, checkSite, siteInputs } from './site-build.mjs';

const workspace = { edition: 'standard', role: 'workspace' };
const workspaceDocs = ['AGENTS.md', '使用说明.md'];
const hosts = ['claude', 'codex', 'dsh', 'pi'];
const accessDocs = ['targets.example.json', '接入说明.md'];
const graphReaderDocs = ['graph-reader.md', 'graph-reader.example.json'];
const graphWriterDocs = ['graph-writer.md', 'graph-writer.example.json'];
const production = [
  /^(?:api|ports)\/(?:workspace|conventions\.|convention-)|^api\/(?:handoff-workspace|index(?:-build)?)\./,
  /(?:^|\/)(?:use-check|try-read)(?:[./-]|$)|^adapters\/providers\/candidate\./,
  /^publication\//,
  /^(?:api|ports|knowledge)\/convention-collaboration[/.]/,
  /^cli\/(?!kb-access\.)/,
  /^app\/(?!consumption\/)/,
  /^adapters\/(?!providers\/|index\/read[/.]|records\/read[/.])/,
  /^knowledge\/(?:reconstruction|conventions)\//,
  /^investigation\/(?:item|incremental)\./,
  /(?:typescript\.cjs|\.py|\.sqlite)$/,
];
const enterpriseAccess = /^enterprise\/(?:access\/|shared\/|graph\/(?:read|shared)\/|config\/(?:reader\.example\.json|graph-reader\.(?:md|example\.json))$)/;
const installedConfig = /(?:^|\/)(?:kb\.(?:targets|reading|graph-reading|graph-writing|workspace|sources)\.json|publisher\.json|reader\.json)$/;

function checkKit(kit, { edition, role }) {
  for (const entry of readdirSync(kit, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const path = relative(kit, join(entry.parentPath, entry.name)).split(sep).join('/');
    if (!entry.isFile() || installedConfig.test(path)) throw new Error('Invalid package input: ' + path);
    const enterprise = path.startsWith('enterprise/') || /^api\/enterprise-/.test(path);
    if (edition === 'standard' && enterprise) throw new Error('Enterprise file reached the standard package: ' + path);
    if (role === 'access' && (production.some(pattern => pattern.test(path)) ||
        path === 'version.json' || enterprise && !enterpriseAccess.test(path) && !/^api\/enterprise-access\.(?:d\.mts|mjs)$/.test(path))) {
      throw new Error('Production file reached the read-only package: ' + path);
    }
  }
}

export function checkAccessKit(kit, edition = 'standard') {
  checkKit(kit, buildTarget({ edition, role: 'access' }));
}

export function compile(output, target, metadata = release(target, 'build'), project = buildTarget(target).project, { internalSite = false } = {}) {
  const selected = buildTarget(target);
  if (metadata.role !== selected.role || metadata.edition !== selected.edition) throw new Error('Build target and role metadata differ.');
  const kit = join(output, 'kit');
  const sites = siteInputs();
  if (sites.length && !(internalSite && selected.edition === 'enterprise' && metadata.distribution === 'archive' && metadata.source.commit)) {
    throw new Error('Site modules require the Enterprise internal rebuild of a committed integration.');
  }
  const site = sites.find(entry => entry.role === selected.role);
  execFileSync(process.execPath, [
    'node_modules/typescript/bin/tsc', '--project', project, '--outDir', kit,
  ], { stdio: 'inherit' });
  if (site) metadata = { ...metadata, siteModule: assembleSite(kit, site, project) };
  checkKit(kit, selected);
  checkFiles(kit, [selected.entry + '.mjs', selected.entry + '.d.mts']);

  const vendor = join(kit, 'vendor');
  const yaml = join(vendor, 'yaml');
  mkdirSync(yaml, { recursive: true });
  cpSync('node_modules/yaml/dist', join(yaml, 'dist'), {
    recursive: true, filter: path => !path.endsWith('.d.ts') && !path.endsWith('cli.mjs'),
  });
  const localYaml = JSON.parse(readFileSync('node_modules/yaml/package.json', 'utf8'));
  if (localYaml.version !== metadata.dependencies.yaml) throw new Error('Installed yaml differs from the lock file.');
  copyFileSync('node_modules/yaml/package.json', join(yaml, 'package.json'));
  copyFileSync('node_modules/yaml/LICENSE', join(yaml, 'LICENSE'));

  const rules = join(kit, 'rules');
  mkdirSync(rules, { recursive: true });
  for (const name of ['shared', 'conditions', 'comparison', 'links', 'index', 'plan', 'modeling']) {
    copyFileSync('rules/' + name + '.mjs', join(rules, name + '.mjs'));
  }
  const catalog = JSON.parse(readFileSync('rules/catalog.json', 'utf8'));
  for (const card of Object.values(catalog)) delete card.contrast;
  writeFileSync(join(rules, 'catalog.json'), JSON.stringify(catalog, null, 2) + '\n');
  writeFileSync(join(output, metadataPath(selected)), JSON.stringify(metadata, null, 2) + '\n');
  return metadata;
}

function metadataPath({ role }) {
  return role === 'workspace' ? 'kit/version.json' : 'release.json';
}

function launcherName({ role }) {
  return role === 'workspace' ? 'kb.cmd' : 'kb-access.cmd';
}

function launcher(target) {
  const name = launcherName(target);
  const original = readFileSync(join('src/cli', name), 'utf8');
  if (target.edition === 'standard') return original;
  const standardEntry = buildTarget({ edition: 'standard', role: target.role }).entry.replaceAll('/', '\\') + '.mjs';
  if (!original.includes(standardEntry)) throw new Error('The standard launcher entry has changed: ' + name);
  return original.replace(standardEntry, target.entry.replaceAll('/', '\\') + '.mjs');
}

export function productEntries(target) {
  const selected = buildTarget(target);
  return [launcherName(selected), 'kit', ...(selected.role === 'workspace'
    ? [...workspaceDocs, '.agents', ...hosts.map(host => '.' + host)]
    : ['release.json', ...accessDocs])];
}

function checkFiles(root, paths) {
  for (const path of paths) {
    if (!lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile()) {
      throw new Error('Missing package file: ' + path);
    }
  }
}

export function checkProduct(output, target, metadata) {
  const selected = buildTarget(target);
  if (!isDeepStrictEqual(readdirSync(output).sort(), productEntries(selected).sort())) {
    throw new Error('Unexpected files at the package root.');
  }
  if (!isDeepStrictEqual(JSON.parse(readFileSync(join(output, metadataPath(selected)), 'utf8')), metadata) ||
      metadata.edition !== selected.edition || metadata.role !== selected.role) {
    throw new Error('Package metadata does not match the selected edition and role.');
  }
  if (readFileSync(join(output, launcherName(selected)), 'utf8') !== launcher(selected)) {
    throw new Error('Package launcher does not match the selected edition and role.');
  }
  const kit = join(output, 'kit');
  checkKit(kit, selected);
  checkSite(kit, selected.role, metadata.siteModule);
  const roleEntry = selected.role === 'workspace' ? 'api/workspace' : 'api/access';
  const entries = [selected.entry, roleEntry];
  if (selected.edition === 'enterprise') {
    entries.push('api/enterprise-access', 'enterprise/graph/read/worker');
    if (selected.role === 'workspace') entries.push('api/enterprise-workspace', 'enterprise/graph/write/worker');
  }
  const graphDocs = selected.edition === 'enterprise' ? [...graphReaderDocs,
    ...(selected.role === 'workspace' ? graphWriterDocs : [])] : [];
  checkFiles(kit, [...graphDocs.map(name => 'enterprise/config/' + name),
    ...entries.flatMap(entry => [entry + '.mjs', entry + '.d.mts']),
    'rules/catalog.json', 'vendor/yaml/package.json']);
}

function workspaceFiles(output, metadata, edition) {
  copyFileSync('src/cli/kb-index.cmd', join(output, 'kit/cli/kb-index.cmd'));
  copyFileSync('src/adapters/syntax.py', join(output, 'kit/adapters/syntax.py'));
  const vendor = join(output, 'kit/vendor');
  const localTypeScript = JSON.parse(readFileSync('node_modules/typescript/package.json', 'utf8'));
  if (localTypeScript.version !== metadata.dependencies.typescript) throw new Error('Installed TypeScript differs from the lock file.');
  copyFileSync('node_modules/typescript/lib/typescript.js', join(vendor, 'typescript.cjs'));
  for (const notice of ['LICENSE.txt', 'ThirdPartyNoticeText.txt']) {
    copyFileSync(join('node_modules/typescript', notice), join(vendor, notice));
  }
  const docs = 'skills/workspace';
  for (const name of workspaceDocs) copyFileSync(join(docs, name), join(output, name));
  if (edition === 'enterprise') {
    const path = join(output, '使用说明.md');
    writeFileSync(path, readFileSync(path, 'utf8') + '\n' + readFileSync('skills/enterprise/工作区.md', 'utf8'));
  }
  const guideRoot = join(output, '.agents/kb');
  mkdirSync(guideRoot, { recursive: true });
  for (const file of readdirSync(docs, { withFileTypes: true })) {
    if (file.isFile() && file.name.endsWith('.md') && !workspaceDocs.includes(file.name)) {
      copyFileSync(join(docs, file.name), join(guideRoot, file.name));
    }
  }
  for (const host of hosts) {
    const skill = join(output, '.' + host, 'skills/kb/SKILL.md');
    mkdirSync(dirname(skill), { recursive: true });
    copyFileSync('hosts/kb.md', skill);
  }
  const prompt = join(output, '.pi/prompts/kb.md');
  mkdirSync(dirname(prompt), { recursive: true });
  writeFileSync(prompt, readFileSync('hosts/kb.md', 'utf8') + '\n用户请求\n\n$ARGUMENTS\n');
}

function accessFiles(output, edition) {
  const docs = edition === 'enterprise' ? 'skills/enterprise' : 'skills/access';
  copyFileSync(join(docs, '接入说明.md'), join(output, '接入说明.md'));
  if (edition === 'enterprise') copyFileSync('skills/enterprise/reader.example.json', join(output, 'targets.example.json'));
  else writeFileSync(join(output, 'targets.example.json'), JSON.stringify({ format: 1, targets: [] }) + '\n');
}

export function buildProduct(output, target, metadata = release(target, 'build'), options) {
  const selected = buildTarget(target);
  metadata = compile(output, selected, metadata, selected.project, options);
  writeFileSync(join(output, launcherName(selected)), launcher(selected));
  if (selected.role === 'workspace') workspaceFiles(output, metadata, selected.edition);
  else accessFiles(output, selected.edition);
  if (selected.edition === 'enterprise') {
    const config = join(output, 'kit/enterprise/config');
    mkdirSync(config, { recursive: true });
    for (const name of ['reader.example.json', ...graphReaderDocs, ...(selected.role === 'workspace' ? graphWriterDocs : [])]) {
      copyFileSync(join('skills/enterprise', name), join(config, name));
    }
  }
  return metadata;
}

export function buildWorkspace(output, metadata) {
  const defaults = release(workspace, 'build');
  buildProduct(output, workspace, { ...defaults, ...metadata });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length && args.length !== 2) throw new Error('Usage: build.mjs [edition role]');
  const target = args.length ? buildTarget({ edition: args[0], role: args[1] }) : buildTarget(workspace);
  const output = join('dist', target.output);
  rmSync(output, { recursive: true, force: true });
  const metadata = buildProduct(output, target);
  checkProduct(output, target, metadata);
}
