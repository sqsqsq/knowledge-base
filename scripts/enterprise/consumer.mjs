import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';

const receiptName = 'kb-enterprise-release.json';
const archiveName = 'kb-enterprise-access.zip';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const sha256 = /^[a-f0-9]{64}$/;
const gitId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const archiveRoots = new Set(['kb-access.cmd', 'kit', 'release.json', 'targets.example.json', '接入说明.md']);
const tar = () => process.platform === 'win32' ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
const json = bytes => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));

function releaseIdentity(receipt, trustedSha256, archive) {
  if (basename(receipt) !== receiptName || !sha256.test(trustedSha256 ?? '')) {
    throw new Error('Provide the formal release receipt and its separately trusted SHA-256.');
  }
  const bytes = readFileSync(receipt);
  if (digest(bytes) !== trustedSha256) throw new Error('Release receipt differs from the trusted record.');
  const release = json(bytes);
  const selected = release?.archives?.access;
  if (release?.product !== 'kb-enterprise' || release.edition !== 'enterprise' || release.state !== 'released' ||
      typeof release.release !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(release.release) ||
      typeof release.version !== 'string' || !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(release.version) ||
      !sha256.test(release.source?.fingerprint ?? '') || !gitId.test(release.source?.buildCommit ?? '') ||
      !sha256.test(release.candidateSha256 ?? '') ||
      selected?.file !== archiveName || !sha256.test(selected.sha256 ?? '') || basename(archive) !== archiveName) {
    throw new Error('Receipt does not identify an approved Enterprise access release.');
  }
  return { format: 1, product: 'kb-enterprise', edition: 'enterprise', role: 'access',
    release: release.release, version: release.version, fingerprint: release.source.fingerprint,
    archiveSha256: selected.sha256, receiptSha256: trustedSha256, buildCommit: release.source.buildCommit };
}

function unpack(archive, directory) {
  const listing = execFileSync(tar(), ['-tf', archive], { encoding: 'utf8' }).trimEnd().split(/\r?\n/);
  const types = execFileSync(tar(), ['-tvf', archive], { encoding: 'utf8' }).trimEnd().split(/\r?\n/);
  if (!listing.length || types.length !== listing.length || types.some(line => !/^[-d]/.test(line))) {
    throw new Error('Only ordinary files and directories may be included in the read-only kit.');
  }
  const seen = new Set();
  for (const member of listing) {
    const name = member.replace(/\/$/, '');
    const parts = name.split('/');
    if (parts.some(part => !part || part === '.' || part === '..' || /[\\:<>|?*"\x00-\x1f]|[ .]$/.test(part)) ||
        seen.has(name.toLowerCase())) throw new Error('Archive has an invalid or duplicate member.');
    seen.add(name.toLowerCase());
  }
  mkdirSync(directory);
  execFileSync(tar(), ['-xf', archive, '-C', directory]);
  // Windows tar can list non-ASCII names in a local code page. Check their exact spelling on disk.
  const roots = readdirSync(directory, { withFileTypes: true });
  if (roots.length !== archiveRoots.size || roots.some(entry => !archiveRoots.has(entry.name) ||
      (entry.name === 'kit' ? !entry.isDirectory() : !entry.isFile()))) {
    throw new Error('ZIP does not have the Enterprise access directory structure.');
  }
}

function packageFiles(root) {
  const files = new Map();
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const path = join(entry.parentPath, entry.name);
    if (!entry.isFile()) throw new Error('Installed suite dependency contains a link or special file.');
    files.set(relative(root, path).split(sep).join('/'), digest(readFileSync(path)));
  }
  return files;
}

function useVerified({ receipt, archive, trustedSha256 }, run, parent = tmpdir()) {
  const lock = releaseIdentity(receipt, trustedSha256, archive);
  const bytes = readFileSync(archive);
  if (digest(bytes) !== lock.archiveSha256) throw new Error('Read-only ZIP differs from the formal receipt.');
  const stage = mkdtempSync(join(parent, 'kb-suite-'));
  try {
    const sealed = join(stage, archiveName);
    writeFileSync(sealed, bytes);
    const directory = join(stage, 'access');
    unpack(sealed, directory);
    const kit = json(readFileSync(join(directory, 'release.json')));
    if (kit.edition !== lock.edition || kit.role !== lock.role || kit.version !== lock.version ||
        kit.source?.fingerprint !== lock.fingerprint || kit.source?.commit !== lock.buildCommit ||
        kit.distribution !== 'archive' || kit.apiVersion !== 1 || !kit.providerVersions?.includes(2) ||
        !kit.consumeVersions?.includes('kb.consume/2')) {
      throw new Error('Read-only ZIP metadata or protocol differs from the formal receipt.');
    }
    return run(lock, directory);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

export function consumerLock(input) {
  return useVerified(input, lock => lock);
}

function verifyLock(expected, actual) {
  if (!isDeepStrictEqual(expected, actual)) throw new Error('Enterprise artifact differs from consumer.json. Rebind the suite explicitly.');
}

export function installConsumer(input, lock, installation) {
  const target = resolve(installation);
  const parent = realpathSync(dirname(target));
  return useVerified(input, (actual, directory) => {
    verifyLock(lock, actual);
    if (lstatSync(target, { throwIfNoEntry: false })) throw new Error('Use a new directory for the read-only kit.');
    renameSync(directory, target);
    return actual;
  }, parent);
}

export function verifyConsumer(input, lock, installation) {
  return useVerified(input, (actual, directory) => {
    verifyLock(lock, actual);
    if (installation && !isDeepStrictEqual(packageFiles(directory), packageFiles(realpathSync(installation)))) {
      throw new Error('Embedded read-only files differ from the verified release.');
    }
    return actual;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const { values, positionals: [command] } = parseArgs({ allowPositionals: true,
      options: { receipt: { type: 'string' }, archive: { type: 'string' }, 'trusted-sha256': { type: 'string' },
        lock: { type: 'string' }, installation: { type: 'string' } } });
    const input = { receipt: values.receipt, archive: values.archive, trustedSha256: values['trusted-sha256'] };
    if (!input.receipt || !input.archive || !values.lock || !['lock', 'install', 'check'].includes(command) ||
        command === 'install' && !values.installation) {
      throw new Error('Usage: consumer.mjs lock|install|check --receipt <file> --archive <file> --trusted-sha256 <hash> --lock <consumer.json> [--installation <directory>]');
    }
    if (command === 'lock') {
      writeFileSync(values.lock, JSON.stringify(consumerLock(input), null, 2) + '\n', { flag: 'wx' });
    } else {
      const locked = json(readFileSync(values.lock));
      if (command === 'install') installConsumer(input, locked, values.installation);
      else verifyConsumer(input, locked, values.installation);
    }
    process.stdout.write(JSON.stringify({ status: 'ok', action: command }) + '\n');
  } catch (error) {
    process.stdout.write(JSON.stringify({ status: 'invalid', reason: error.message }) + '\n');
    process.exitCode = 2;
  }
}
