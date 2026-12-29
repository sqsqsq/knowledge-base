import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { checkSite, siteInputs, verifySiteInputs } from '../site-build.mjs';
import { cleanEnv, commitId, compareFiles, digest, hash, hexDigest, inventory, npmRunner,
  readJson, requireThat, run, toolchain, unzip, versionParts, writeJson } from './fs.mjs';

export const roles = ['workspace', 'access'];
export const documentNames = ['producer.md', 'init.example.json'];
export const candidateName = 'candidate.json';
export const releaseName = 'kb-enterprise-release.json';
export const archiveName = (role, edition = 'enterprise') =>
  'kb-' + (edition === 'enterprise' ? 'enterprise-' : '') + role + '.zip';
export const metadataName = role => role === 'workspace' ? 'kit/version.json' : 'release.json';
export const payloadNames = [...roles.map(role => archiveName(role)), ...documentNames];
export const sourceArchive = source => 'knowledge-base-' + source.version + '-source.zip';

function labelFor(role) {
  return role === 'workspace' ? 'kb.cmd' : 'kb-access.cmd';
}

function verifyRole(root, expected) {
  const metadata = readJson(join(root, metadataName(expected.role)));
  requireThat(metadata.distribution === 'archive' && metadata.edition === expected.edition &&
    metadata.role === expected.role && metadata.version === expected.version &&
    isDeepStrictEqual(metadata.source, { commit: expected.commit, fingerprint: expected.fingerprint }),
    'Archive metadata differs for ' + expected.edition + '/' + expected.role);
  requireThat(existsSync(join(root, labelFor(expected.role))), 'Missing role launcher.');
  requireThat(expected.edition === 'enterprise' || !metadata.siteModule, 'Site module reached a standard archive.');
  checkSite(join(root, 'kit'), expected.role, metadata.siteModule);
  return metadata;
}

export function unpackRole(dir, manifest, stage, role) {
  const path = join(stage, role);
  unzip(join(dir, archiveName(role)), path);
  const metadata = verifyRole(path, {
    edition: 'enterprise', role, version: manifest.version,
    commit: manifest.source.buildCommit, fingerprint: manifest.source.fingerprint,
  });
  requireThat(isDeepStrictEqual(metadata, manifest.archives[role].metadata), 'Exact package metadata differs for ' + role);
  return path;
}

export function unpackPair(dir, manifest, stage) {
  return Object.fromEntries(roles.map(role => [role, unpackRole(dir, manifest, stage, role)]));
}

export function candidateSites(manifest) {
  const entries = roles.flatMap(role => manifest.archives?.[role]?.metadata?.siteModule ?? [])
    .sort((left, right) => left.role.localeCompare(right.role));
  requireThat(isDeepStrictEqual(entries, manifest.siteModules ?? []),
    'Candidate site module list differs from its role metadata.');
  return entries;
}
export function readCandidate(dir) {
  const value = readJson(join(dir, candidateName));
  requireThat(value.format === 1 && value.product === 'kb-enterprise' && value.edition === 'enterprise' &&
    value.state === 'candidate' && versionParts(value.version) && commitId(value.source?.commit) &&
    commitId(value.source.buildCommit) && hexDigest(value.source.fingerprint) && hexDigest(value.source.standardFingerprint),
  'Invalid enterprise candidate identity.');
  checkPayload(dir, value);
  candidateSites(value);
  return value;
}

export function checkPayload(dir, manifest) {
  for (const role of roles) {
    const archive = manifest.archives?.[role];
    requireThat(archive?.file === archiveName(role) && archive.role === role &&
      hexDigest(archive.sha256) && digest(join(dir, archive.file)) === archive.sha256,
    'Archive digest differs for ' + role);
  }
  for (const file of documentNames) {
    const sha256 = manifest.documents?.[file];
    requireThat(hexDigest(sha256) && digest(join(dir, file)) === sha256, 'Document digest differs: ' + file);
  }
}

export function copyPayload(from, to) {
  for (const file of payloadNames) copyFileSync(join(from, file), join(to, file));
}

export function releaseInfo(source) {
  return JSON.parse(run(process.execPath, ['--input-type=module', '-e',
    "import { releaseSource } from './scripts/release.mjs'; console.log(JSON.stringify(releaseSource()));"],
  { cwd: source, env: cleanEnv() }));
}

export function buildRoles(source, stage, cache, all, expectedCommit, { internalSite = false } = {}) {
  const lock = readJson(join(source, 'package-lock.json'));
  const sites = siteInputs(source);
  requireThat(!sites.length || internalSite && !all, 'Site input is allowed only in an Enterprise internal build.');
  const launchNpm = npmRunner(source, stage, cache);
  const tool = { ...toolchain(), npmVersion: launchNpm('--version').trim(), nodeVersion: process.versions.node };
  requireThat(/^\d+\.\d+\.\d+/.test(tool.npmVersion), 'The selected npm CLI did not report its version.');
  try { launchNpm('ci'); }
  catch (error) {
    throw new Error('Offline npm ci failed with Node ' + tool.nodeVersion + ', npm ' + tool.npmVersion +
      ', explicit cache ' + cache + ', and lock ' + digest(join(source, 'package-lock.json')) + '. ' + error.message);
  }
  launchNpm('run', 'typecheck');
  const identity = releaseInfo(source);
  requireThat(identity.source.commit === expectedCommit, 'Build source is not the requested clean Git checkout.');
  const env = { ...cleanEnv(), TMP: stage, TEMP: stage, TMPDIR: stage };
  const directory = join(stage, 'archives');
  run(process.execPath, ['--input-type=module', '-e',
    "import { packageAll, packageEnterprise } from './scripts/package-enterprise.mjs'; " +
      "(process.env.KB_PACKAGE_ALL === '1' ? packageAll : packageEnterprise)(process.env.KB_PACKAGE_OUT, undefined, { internalSite: process.env.KB_PACKAGE_SITE === '1' });",
  ], { cwd: source, env: { ...env, KB_PACKAGE_OUT: directory, KB_PACKAGE_ALL: all ? '1' : '0', KB_PACKAGE_SITE: internalSite ? '1' : '0' } });
  const metadata = {};
  for (const edition of all ? ['enterprise', 'standard'] : ['enterprise']) {
    for (const role of roles) {
      const root = join(stage, edition + '-' + role);
      unzip(join(directory, archiveName(role, edition)), root);
      metadata[edition + '/' + role] = verifyRole(root, { edition, role, version: identity.version, ...identity.source });
    }
  }
  const siteModules = roles.flatMap(role => metadata['enterprise/' + role].siteModule ?? [])
    .sort((left, right) => left.role.localeCompare(right.role));
  verifySiteInputs(sites, siteModules);
  return { ...identity, directory, metadata, siteModules, workspace: join(stage, 'enterprise-workspace'),
    lock: digest(join(source, 'package-lock.json')), toolchain: {
      node: tool.nodeVersion, npm: tool.npmVersion, platform: tool.platform, lockVersion: lock.lockfileVersion,
    } };
}

export function makeCandidate(to, built, origin, mode, addedSource = {}) {
  const archives = {};
  for (const role of roles) {
    const file = archiveName(role);
    copyFileSync(join(built.directory, file), join(to, file));
    archives[role] = { file, role, sha256: digest(join(to, file)), metadata: built.metadata['enterprise/' + role] };
  }
  copyFileSync(join(built.workspace, '使用说明.md'), join(to, 'producer.md'));
  const example = join(built.workspace, 'kit', 'enterprise', 'config', 'init.example.json');
  if (existsSync(example)) copyFileSync(example, join(to, 'init.example.json'));
  else writeJson(join(to, 'init.example.json'), {
    format: 1, sources: [{ id: 'local-procedure', kind: 'directory', root: '../approved-source' }],
  });
  const documents = Object.fromEntries(documentNames.map(file => [file, digest(join(to, file))]));
  const manifest = { format: 1, product: 'kb-enterprise', edition: 'enterprise', state: 'candidate',
    version: origin.version, build: mode,
    source: { commit: origin.source.commit, fingerprint: built.source.fingerprint,
      standardFingerprint: origin.source.fingerprint, buildCommit: built.source.commit, ...addedSource },
    toolchain: built.toolchain, lockSha256: built.lock, cacheContentSha256: built.cacheContentSha256, archives, documents,
    siteModules: built.siteModules };
  writeJson(join(to, candidateName), manifest);
  return manifest;
}

export function compareRoleContents(original, rebuilt, originalMetadata, actualMetadata) {
  const comparison = role => {
    const path = metadataName(role);
    const originalFiles = inventory(original[role]);
    const rebuiltFiles = inventory(rebuilt[role]);
    const expectedMeta = { ...originalMetadata[role], source: {
      ...originalMetadata[role].source, commit: actualMetadata[role].source.commit,
    } };
    requireThat(isDeepStrictEqual(expectedMeta, actualMetadata[role]),
      'Rebuilt metadata differs beyond the independently verified commit for ' + role);
    rebuiltFiles[path] = originalFiles[path];
    compareFiles(originalFiles, rebuiltFiles, 'Rebuilt ' + role + ' content differs');
    return Object.keys(originalFiles).length;
  };
  return Object.fromEntries(roles.map(role => [role, comparison(role)]));
}

export function prepareLockedCache(source, available, pending) {
  const lock = readJson(join(source, 'package-lock.json'));
  requireThat(lock.lockfileVersion === 3 && lock.packages?.[''], 'Expected a v3 npm root lock.');
  const cache = join(pending, '_cacache', 'content-v2', 'sha512');
  for (const [name, dependency] of Object.entries(lock.packages)) {
    if (!name) continue;
    const token = /^sha512-([A-Za-z0-9+/]{86}==)$/.exec(dependency.integrity ?? '');
    requireThat(token && /^https:\/\//.test(dependency.resolved ?? '') && !dependency.hasInstallScript && !dependency.link,
      'Lock dependency needs separate offline preparation: ' + name);
    const encoded = Buffer.from(token[1], 'base64').toString('hex');
    const storePath = join(encoded.slice(0, 2), encoded.slice(2, 4), encoded.slice(4));
    const cached = join(available, '_cacache', 'content-v2', 'sha512', storePath);
    requireThat(existsSync(cached), 'Explicit cache lacks locked dependency ' + name + '@' + dependency.version);
    const bytes = readFileSync(cached);
    requireThat(createHash('sha512').update(bytes).digest('hex') === encoded,
      'Offline cache content differs from the lock integrity for ' + name + '@' + dependency.version);
    const target = join(cache, storePath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  }
  return hash(JSON.stringify(inventory(pending)));
}
