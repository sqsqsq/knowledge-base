import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

export function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}

export const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
export const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
export const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export const digest = path => hash(readFileSync(path));
export const hexDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const commitId = value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
export const versionParts = value => typeof value === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)
  ? value.split('.').map(Number) : null;

export function run(file, args, options = {}) {
  try {
    return execFileSync(file, args, {
      encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'], ...options,
    });
  } catch (error) {
    const message = [error.stderr, error.stdout].filter(Boolean).join('\n').trim();
    throw new Error(file + ' ' + args[0] + ' failed. ' + (message || error.message), { cause: error });
  }
}

export function cleanEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/^(?:npm_config_|git_|kb_enterprise_reading_root$|node_env$|node_options$|node_path$)/i.test(name)));
}

export function tempAt(parent, action) {
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(join(parent, 'kb-'));
  return Promise.resolve().then(() => action(root)).finally(() => rmSync(root, { recursive: true, force: true }));
}

export function realDirectory(path) {
  requireThat(isAbsolute(path), 'Supply an absolute directory path.');
  requireThat(lstatSync(path, { throwIfNoEntry: false })?.isDirectory(), 'Expected a local directory: ' + path);
  return realpathSync(path);
}

export function within(parent, child) {
  const rel = relative(parent, child);
  return rel === '' || !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}

export function makeDirectory(root, ...parts) {
  for (const part of parts) {
    root = join(root, part);
    if (!existsSync(root)) mkdirSync(root);
    requireThat(lstatSync(root).isDirectory(), 'Expected a regular directory: ' + root);
  }
  return root;
}

export function repoDirectory(root, ...parts) {
  for (const part of parts) {
    root = join(root, part);
    const status = lstatSync(root, { throwIfNoEntry: false });
    if (status) requireThat(status.isDirectory(), 'Expected a regular directory: ' + root);
  }
  return root;
}
export function safePath(path) {
  requireThat(typeof path === 'string' && path.split('/').every(part =>
    part && !/^[.-]{1,2}$/.test(part) && !/[<>:"\\|?*\x00-\x1f]|[. ]$/.test(part) &&
    !/^(?:CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³])(?:\.|$)/i.test(part) &&
    !/^\.git$/i.test(part) && !/^[\-~]/.test(part)),
  'Unsafe archive or Git path: ' + path);
  return path;
}

function uniquePaths(paths) {
  const known = new Set();
  for (const name of paths) {
    const key = safePath(name).normalize('NFC').toLowerCase();
    requireThat(!known.has(key), 'Duplicate path: ' + name);
    known.add(key);
  }
}

export function inventory(root, skip = new Set()) {
  requireThat(lstatSync(root, { throwIfNoEntry: false })?.isDirectory(), 'Expected a regular directory: ' + root);
  const entries = [];
  const scan = (directory, prefix) => {
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      const path = prefix + item.name;
      if (skip.has(path)) continue;
      requireThat(item.isFile() || item.isDirectory(), 'Link or special file in verified directory: ' + path);
      entries.push(safePath(path));
      if (item.isDirectory()) scan(join(directory, item.name), path + '/');
    }
  };
  scan(root, '');
  uniquePaths(entries);
  return Object.fromEntries(entries.sort().flatMap(path => {
    const file = join(root, path);
    return lstatSync(file).isFile() ? [[path, digest(file)]] : [];
  }));
}

const tar = process.platform === 'win32' ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'bsdtar';
const lines = output => output.trimEnd().split(/\r?\n/);

const powershell = process.platform === 'win32'
  ? join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : null;

function windowsZip(command, variables) {
  return run(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); " +
    'Add-Type -AssemblyName System.IO.Compression; Add-Type -AssemblyName System.IO.Compression.FileSystem; ' + command],
  { env: { ...cleanEnv(), ...variables } });
}

function entriesOf(zip) {
  if (!powershell) {
    const names = lines(run(tar, ['-tf', zip]));
    const types = lines(run(tar, ['-tvf', zip])).map(line => line[0]);
    requireThat(names.length === types.length, 'Unreadable archive list: ' + zip);
    return names.map((name, index) => ({ name, type: types[index] }));
  }
  const json = windowsZip(
    '$z=[IO.Compression.ZipFile]::OpenRead($env:KB_ZIP); try { ' +
    '$rows=@(foreach ($e in $z.Entries) { @{name=$e.FullName; attributes=$e.ExternalAttributes} }); ' +
    'ConvertTo-Json -InputObject $rows -Compress } finally { $z.Dispose() }', { KB_ZIP: zip });
  return JSON.parse(json).map(({ name, attributes }) => {
    const mode = (attributes >> 16) & 0xf000;
    const directory = name.endsWith('/');
    const valid = [0, directory ? 0x4000 : 0x8000].includes(mode) && !(attributes & 0x400);
    return { name, type: valid ? directory ? 'd' : '-' : '?' };
  });
}

export function unzip(zip, destination) {
  const entries = entriesOf(zip);
  requireThat(entries.length > 0 && entries.every(row => row.type === '-' || row.type === 'd'),
    'Archive contains a link or unsupported entry: ' + zip);
  uniquePaths(entries.map(row => row.name.replace(/\/$/, '')));
  mkdirSync(destination);
  if (powershell) {
    windowsZip('[IO.Compression.ZipFile]::ExtractToDirectory($env:KB_ZIP,$env:KB_ZIP_ROOT);',
      { KB_ZIP: zip, KB_ZIP_ROOT: destination });
  } else run(tar, ['-xf', zip, '-C', destination, '--no-same-permissions']);
  const files = inventory(destination);
  const expected = entries.filter(row => row.type === '-').map(row => row.name).sort();
  requireThat(isDeepStrictEqual(Object.keys(files), expected), 'Archive file list differs after extraction: ' + zip);
  return files;
}

export function zipFiles(root, files, output, stage) {
  const list = join(stage, 'archive-files');
  uniquePaths(files);
  writeFileSync(list, files.join('\n') + '\n');
  if (powershell) {
    windowsZip(
      '$z=[IO.Compression.ZipFile]::Open($env:KB_ZIP,[IO.Compression.ZipArchiveMode]::Create); try { ' +
      'foreach ($file in [IO.File]::ReadAllLines($env:KB_ZIP_LIST)) { ' +
      '[void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($z,(Join-Path $env:KB_ZIP_ROOT $file),$file) } ' +
      '} finally { $z.Dispose() }',
      { KB_ZIP: output, KB_ZIP_LIST: list, KB_ZIP_ROOT: root });
  } else {
    run(tar, ['--options', 'zip:hdrcharset=UTF-8', '-a', '-cf', output, '-C', root, '-T', list]);
  }
}

export function compareFiles(expected, observed, message) {
  if (isDeepStrictEqual(expected, observed)) return;
  const paths = [...new Set([...Object.keys(expected), ...Object.keys(observed)])].sort();
  const first = paths.find(path => expected[path] !== observed[path]);
  throw new Error(message + ': ' + first);
}

const checksumName = 'SHA256SUMS.txt';
export function writeChecksums(root) {
  const files = inventory(root, new Set([checksumName]));
  writeFileSync(join(root, checksumName), Object.entries(files).map(([file, sha]) => sha + '  ' + file).join('\n') + '\n');
}

export function checkChecksums(root, ignored = [], optionalMissing = []) {
  const entries = lines(readFileSync(join(root, checksumName), 'utf8')).map(line => {
    const parts = /^([a-f0-9]{64})  (.+)$/.exec(line);
    requireThat(parts, 'Invalid checksum manifest.');
    return [parts[2], parts[1]];
  });
  uniquePaths(entries.map(([name]) => name));
  requireThat(entries.every(([name]) => name !== checksumName && !ignored.some(path => name === path || name.startsWith(path + '/'))),
    'Invalid checksum coverage.');
  const expected = entries.filter(([path]) => !optionalMissing.includes(path) || existsSync(join(root, path)));
  compareFiles(Object.fromEntries(expected), inventory(root, new Set([checksumName, ...ignored])), 'Checksum or file list differs');
}

export async function storeDirectory(parent, name, action) {
  const output = join(parent, name);
  await tempAt(parent, async stage => {
    const pending = join(stage, 'pending');
    mkdirSync(pending);
    await action(pending);
    requireThat(!existsSync(output), 'Destination already exists: ' + output);
    renameSync(pending, output);
  });
  return output;
}

export function toolchain() {
  const node = process.execPath;
  requireThat(process.versions.node.startsWith('24.'), 'Node 24 is required. Set KB_NODE_EXE to its full executable path.');
  const npm = process.env.KB_NPM_CLI || join(dirname(node), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  requireThat(isAbsolute(npm) && lstatSync(npm, { throwIfNoEntry: false })?.isFile(),
    'Set KB_NPM_CLI to the matching npm-cli.js in your approved Node 24 distribution.');
  return { node, npm, platform: process.platform + '-' + process.arch };
}

export function npmRunner(cwd, stage, cache) {
  const { node, npm } = toolchain();
  const userConfig = join(stage, 'user.npmrc');
  const globalConfig = join(stage, 'global.npmrc');
  writeFileSync(userConfig, '');
  writeFileSync(globalConfig, '');
  const env = { ...cleanEnv(), PATH: dirname(node) + delimiter + (process.env.Path ?? process.env.PATH ?? ''),
    TMP: stage, TEMP: stage, TMPDIR: stage };
  const options = ['--offline', '--cache', cache, '--userconfig', userConfig, '--globalconfig', globalConfig,
    '--include=dev', '--no-audit', '--no-fund', '--ignore-scripts', '--logs-max=0'];
  return (command, ...args) => run(node, [npm, ...options, command, ...args], { cwd, env });
}
