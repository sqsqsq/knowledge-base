import { createHash } from 'node:crypto';
import { copyFileSync, lstatSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const roles = ['workspace', 'access'];
const sha256 = data => createHash('sha256').update(data).digest('hex');
const digest = path => sha256(readFileSync(path));
const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const load = createRequire(import.meta.url);

const sourceFile = role => 'site/' + role + '.mjs';
const artifactFile = role => 'enterprise/' + role + '/site-ports.mjs';
const defaultEntry = role => 'enterprise/' + role + '/base-entry.mjs';
const installedEntry = role => 'enterprise/' + role + '/entry.mjs';

export function siteInputs(root = '.') {
  const directory = join(root, 'site');
  const status = lstatSync(directory, { throwIfNoEntry: false });
  if (!status) return [];
  if (!status.isDirectory()) throw new Error('Expected a regular site directory.');
  const allowed = new Map(roles.map(role => [role + '.mjs', role]));
  return readdirSync(directory, { withFileTypes: true }).map(file => {
    const role = allowed.get(file.name);
    if (!role || !file.isFile()) throw new Error('Unknown site entry: site/' + file.name);
    const source = sourceFile(role);
    return { role, source, sourceSha256: digest(join(root, source)) };
  }).sort((left, right) => left.role.localeCompare(right.role));
}

export function verifySiteInputs(expected, metadata) {
  const actual = metadata.map(({ role, source, sourceSha256 }) => ({ role, source, sourceSha256 }));
  if (!isDeepStrictEqual(expected, actual)) throw new Error('Built site modules differ from the reviewed source checkout.');
}

function wrapper(role) {
  const workspace = [
    "import { runEnterpriseWorkspace } from './base-entry.mjs';",
    'runEnterpriseWorkspace(configure);',
  ];
  const access = [
    "import { assembleEnterpriseAccess } from '../../api/enterprise-access.mjs';",
    "import { serveJson } from '../../transport/stdio.mjs';",
    "import { localReadingInstallation, readingRootVariable } from './installation.mjs';",
    'if (process.argv.length !== 2) process.exitCode = 2;',
    'else {',
    '  const base = localReadingInstallation(process.env[readingRootVariable]);',
    '  const ports = configure(base.ports);',
    "  if (ports === undefined) await import('./base-entry.mjs');",
    '  else serveJson(assembleEnterpriseAccess(ports));',
    '}',
  ];
  return ["import configure from './site-ports.mjs';", ...(role === 'workspace' ? workspace : access), ''].join('\n');
}

function checkSource(entry, project) {
  const ts = load('typescript');
  const filename = resolve(entry.source);
  const content = readFileSync(filename, 'utf8');
  const ast = ts.createSourceFile(filename, content, ts.ScriptTarget.ES2024, true);
  const workspace = entry.role === 'workspace';
  const readForbidden = new Set(['process', 'global', 'globalThis', 'fetch', 'WebSocket']);
  const dynamic = new Set(['require', 'eval', 'Function', 'createRequire']);
  const workspaceImports = new Set(['node:fs', 'node:path', 'node:url', 'node:sqlite']);
  function visit(node) {
    const source = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier : undefined;
    if (source && (!workspace || !ts.isStringLiteral(source) || !workspaceImports.has(source.text)) ||
        ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        ts.isIdentifier(node) && (dynamic.has(node.text) || !workspace && readForbidden.has(node.text))) {
      throw new Error('Unsupported ' + entry.role + ' site dependency in ' + entry.source + ': ' + node.getText(ast));
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);

  const contract = resolve('site/.kb-role-contract.mts');
  const publicApi = workspace ? 'workspace' : 'enterprise-access';
  const ports = workspace ? 'Ports' : 'EnterpriseReadingPorts';
  const signature = workspace ? '(root: string, args: readonly string[]) => Partial<Ports> | undefined' :
    '(base: EnterpriseReadingPorts | undefined) => EnterpriseReadingPorts | undefined';
  const path = resolve(project);
  const loaded = ts.readConfigFile(path, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(loaded.config ?? {}, ts.sys, dirname(path));
  const config = { ...parsed.options, rootDir: undefined, allowJs: true, checkJs: true, noEmit: true };
  const host = ts.createCompilerHost(config);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, ...args) => resolve(name) === contract ? ts.createSourceFile(contract, [
    "import configure from './" + entry.role + ".mjs';",
    "import type { " + ports + " } from '../src/api/" + publicApi + ".mjs';",
    'const checked: ' + signature + ' = configure;',
  ].join('\n'), ts.ScriptTarget.ES2024, true) : getSourceFile(name, ...args);
  const program = ts.createProgram([contract], config, host);
  const errors = [loaded.error, ...parsed.errors, ...program.getOptionsDiagnostics()].filter(Boolean);
  for (const name of [contract, filename]) {
    const source = program.getSourceFile(name);
    if (!source) throw new Error('Missing type-check input: ' + name);
    errors.push(...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source));
  }
  if (errors.length) throw new Error('Invalid site contract for ' + entry.source + ':\n' +
    ts.formatDiagnostics(errors, { getCurrentDirectory: () => process.cwd(), getCanonicalFileName: path => path,
      getNewLine: () => '\n' }));
}

export function assembleSite(kit, entry, project) {
  checkSource(entry, project);
  const { role } = entry;
  const path = artifactFile(role);
  const base = join(kit, defaultEntry(role));
  const launcher = join(kit, installedEntry(role));
  renameSync(launcher, base);
  copyFileSync(entry.source, join(kit, path));
  writeFileSync(launcher, wrapper(role));
  return { ...entry, path, sha256: digest(join(kit, path)), baseEntrySha256: digest(base) };
}

export function checkSite(kit, role, expected) {
  const hasFile = path => lstatSync(join(kit, path), { throwIfNoEntry: false }) !== undefined;
  for (const group of roles) {
    if (group === role && expected) continue;
    if (hasFile(artifactFile(group)) || hasFile(defaultEntry(group))) throw new Error('Unexpected site code in the ' + role + ' package.');
  }
  if (!expected) return;
  const { source, sourceSha256, path, sha256: archiveSha256, baseEntrySha256 } = expected;
  const checkFile = (file, sha) => lstatSync(join(kit, file), { throwIfNoEntry: false })?.isFile() &&
    digest(join(kit, file)) === sha;
  if (expected.role !== role || source !== sourceFile(role) || path !== artifactFile(role) ||
      !isDigest(sourceSha256) || sourceSha256 !== archiveSha256 || !isDigest(baseEntrySha256) ||
      !checkFile(path, archiveSha256) || !checkFile(defaultEntry(role), baseEntrySha256) ||
      readFileSync(join(kit, installedEntry(role)), 'utf8') !== wrapper(role)) {
    throw new Error('Missing, altered or unconnected site module for the ' + role + ' package.');
  }
}
