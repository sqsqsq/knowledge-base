import { copyFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { siteInputs, verifySiteInputs } from '../site-build.mjs';
import { buildRoles, candidateName, candidateSites, compareRoleContents, copyPayload, makeCandidate, payloadNames,
  prepareLockedCache, readCandidate, releaseInfo, roles, sourceArchive, unpackPair } from './build.mjs';
import { checkChecksums, commitId, digest, hash, hexDigest, inventory, makeDirectory, readJson, realDirectory, repoDirectory, requireThat, run,
  storeDirectory, tempAt, unzip, versionParts, writeJson } from './fs.mjs';
import { ancestor, checkout, git, mainlineState, ref, snapshotPath, sourceSnapshot, statusGit, verifiedImport } from './git.mjs';

export const selectionName = 'selection.json';
export const localRoot = root => makeDirectory(root, 'local');
export const transportCandidate = root => join(root, 'candidate');

export function transport(root, requireCache = false) {
  checkChecksums(root, ['local'], requireCache ? [] : ['maintenance/npm-cache.zip']);
  const manifest = readCandidate(transportCandidate(root));
  requireThat(candidateSites(manifest).length === 0, 'A transport cannot carry internal site modules.');
  const maintenance = join(root, 'maintenance');
  const source = readJson(join(maintenance, 'source.json'));
  requireThat(source.format === 1 && versionParts(source.version) && source.version === manifest.version &&
    isDeepStrictEqual(source.source, { commit: manifest.source.commit, fingerprint: manifest.source.fingerprint }) &&
    manifest.source.buildCommit === source.source.commit && manifest.source.standardFingerprint === source.source.fingerprint &&
    source.lockSha256 === manifest.lockSha256 && source.files?.['.gitattributes'] &&
    source.files?.['package-lock.json']?.sha256 === source.lockSha256 &&
    Object.entries(source.files).every(([path, item]) => snapshotPath(path) &&
      ['100644', '100755'].includes(item?.mode) && hexDigest(item.sha256)), 'Inconsistent source or candidate manifest.');
  const cache = join(maintenance, 'npm-cache.zip');
  if (requireCache) requireThat(hexDigest(source.npmCacheContentSha256) && digest(cache) === source.npmCacheSha256,
    'Missing or altered locked dependency cache.');
  return { candidate: manifest, source, sourceZip: join(maintenance, sourceArchive(source)), cache };
}

export function extractSource(delivery, stage) {
  const root = join(stage, 'incoming');
  unzip(delivery.sourceZip, root);
  const files = sourceSnapshot(root, Object.entries(delivery.source.files).map(([path, data]) => [path, data.mode]));
  requireThat(isDeepStrictEqual(files, delivery.source.files), 'Source archive differs from the controlled snapshot manifest.');
  return root;
}

export function releaseNumber(value) {
  requireThat(typeof value === 'string' && /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-r[1-9]\d*)?$/.test(value),
    'Use a product release number V or V-rN.');
  return value;
}

export function integration(repo, imported, requested) {
  const { branch, head, mainline } = mainlineState(repo, imported);
  requireThat(mainline && branch === mainline && head && ancestor(repo, imported, head),
    'Check out an integrated mainline containing the verified import.');
  const chosen = requested ?? head;
  requireThat(commitId(chosen) && ancestor(repo, imported, chosen) && ancestor(repo, chosen, head),
    'The selected integration commit is outside the mainline history for this import.');
  return { branch, head, chosen };
}

export async function rebuild(root, repo, delivery, revision, stage, approvedCache) {
  const { source, candidate } = delivery;
  const imported = verifiedImport(repo, source, source.files, stage);
  const commit = ref(repo, revision);
  requireThat(commit, 'Unknown rebuild ref: ' + revision);
  if (commit !== imported) integration(repo, imported, commit);
  if (revision === 'standard') requireThat(commit === imported, 'standard does not point at the selected import.');
  requireThat(!approvedCache || commit !== imported, 'Rebuild the standard import with the cache shipped in its transport.');
  const work = checkout(repo, commit, stage);
  const sites = siteInputs(work);
  const records = makeDirectory(localRoot(root), 'rebuilds');
  const final = join(records, commit);
  if (existsSync(final)) {
    const existing = checkedRebuild(root, commit, source, imported);
    verifySiteInputs(sites, candidateSites(existing));
    if (commit === imported) {
      const original = unpackPair(transportCandidate(root), candidate, stage);
      const rebuilt = await tempAt(stage, pairStage => compareRebuildPair(original, unpackPair(final, existing, pairStage), candidate, existing));
      return { result: 'already_rebuilt', version: source.version, importCommit: imported, commit, directory: final, compared: rebuilt };
    }
    await tempAt(stage, pairStage => unpackPair(final, existing, pairStage));
    return { result: 'already_rebuilt', version: source.version, importCommit: imported, commit, directory: final, siteModules: candidateSites(existing) };
  }
  const cache = join(stage, 'cold-cache');
  let cacheContentSha256;
  if (approvedCache) {
    cacheContentSha256 = prepareLockedCache(work, realDirectory(approvedCache), cache);
  } else {
    unzip(delivery.cache, cache);
    cacheContentSha256 = hash(JSON.stringify(inventory(cache)));
    requireThat(cacheContentSha256 === source.npmCacheContentSha256, 'Offline cache contents differ.');
  }
  if (commit === imported) {
    requireThat(isDeepStrictEqual(sourceSnapshot(work, Object.entries(source.files).map(([path, data]) => [path, data.mode])),
      source.files), 'Clean rebuild checkout differs from verified source.');
  }
  const built = buildRoles(work, stage, cache, false, commit, { internalSite: commit !== imported });
  requireThat(built.version === source.version, 'Integrated product version differs from the source version.');
  let compared;
  if (commit === imported) {
    requireThat(built.source.fingerprint === source.source.fingerprint && built.lock === source.lockSha256,
      'Clean rebuild fingerprint or lock differs from verified source.');
    const original = unpackPair(transportCandidate(root), candidate, stage);
    compared = compareRoleContents(original, { workspace: built.workspace, access: join(stage, 'enterprise-access') },
      roleMetadata(candidate), Object.fromEntries(roles.map(role => [role, built.metadata['enterprise/' + role]])));
  }
  await storeDirectory(records, commit, pending => {
    const manifest = makeCandidate(pending, { ...built, cacheContentSha256 }, source, 'internal', { importCommit: imported });
    if (compared) requireThat(isDeepStrictEqual(manifest.documents, candidate.documents), 'Rebuilt documents differ.');
  });
  return { result: 'rebuilt', version: source.version, importCommit: imported, commit, directory: final,
    actualFingerprint: built.source.fingerprint, compared, cacheContentSha256, toolchain: built.toolchain, siteModules: built.siteModules };
}

function roleMetadata(manifest) {
  return Object.fromEntries(roles.map(role => [role, manifest.archives[role].metadata]));
}

function compareRebuildPair(original, rebuilt, candidate, existing) {
  requireThat(isDeepStrictEqual(candidate.documents, existing.documents), 'Rebuilt documents differ.');
  return compareRoleContents(original, rebuilt, roleMetadata(candidate), roleMetadata(existing));
}

function checkedRebuild(root, commit, source, imported) {
  const dir = join(localRoot(root), 'rebuilds', commit);
  requireThat(existsSync(dir), 'Rebuild the exact selected commit first.');
  const manifest = readCandidate(dir);
  requireThat(manifest.build === 'internal' && manifest.version === source.version &&
    manifest.source.commit === source.source.commit && manifest.source.standardFingerprint === source.source.fingerprint &&
    manifest.source.importCommit === imported && manifest.source.buildCommit === commit,
    'Rebuild result does not identify this source and exact commit.');
  return manifest;
}

export function chosenCandidate(repo, release) {
  const directory = repoDirectory(repo, 'dist', 'candidates', releaseNumber(release));
  const manifest = readCandidate(directory);
  const data = readJson(join(directory, selectionName));
  const candidateSha256 = digest(join(directory, candidateName));
  requireThat(data.release === release && data.version === manifest.version && data.candidateSha256 === candidateSha256 &&
    data.source.commit === manifest.source.commit && data.source.fingerprint === manifest.source.fingerprint &&
    data.source.standardFingerprint === manifest.source.standardFingerprint && data.source.buildCommit === manifest.source.buildCommit &&
    commitId(data.source.importCommit) && commitId(data.source.integrationCommit) &&
    isDeepStrictEqual(Object.keys(inventory(directory)).sort(), [...payloadNames, candidateName, selectionName].sort()),
    'Selected candidate files or identity differ.');
  return { directory, manifest, data };
}

export async function selectCandidate(root, repo, delivery, mode, release, apply, stage) {
  requireThat(mode === 'transfer' || mode === 'internal', 'Choose --source transfer or --source internal.');
  releaseNumber(release);
  const { source } = delivery;
  requireThat(release === source.version || release.startsWith(source.version + '-r'),
    'Release number must match this product version.');
  const imported = verifiedImport(repo, source, source.files, stage);
  checkedRebuild(root, imported, source, imported);
  const current = integration(repo, imported);
  let from;
  let manifest;
  const work = checkout(repo, current.chosen, stage);
  const actual = releaseInfo(work);
  requireThat(actual.version === source.version && actual.source.commit === current.chosen,
    'Current integration does not build the selected product version.');
  if (mode === 'transfer') {
    requireThat(actual.source.fingerprint === source.source.fingerprint,
      'Running inputs differ. Rebuild the integrated commit and select --source internal.');
    from = transportCandidate(root);
    manifest = delivery.candidate;
  } else {
    manifest = checkedRebuild(root, current.chosen, source, imported);
    requireThat(actual.source.fingerprint === manifest.source.fingerprint, 'Rebuild does not match the integrated source fingerprint.');
    from = join(localRoot(root), 'rebuilds', current.chosen);
  }
  verifySiteInputs(siteInputs(work), candidateSites(manifest));
  const data = { release, version: source.version, candidateSha256: digest(join(from, candidateName)),
    source: { ...manifest.source, importCommit: imported, integrationCommit: current.chosen } };
  const directory = repoDirectory(repo, 'dist', 'candidates', release);
  if (existsSync(directory)) {
    requireThat(isDeepStrictEqual(chosenCandidate(repo, release).data, data), 'Release number already selects different files or commit.');
    return { result: 'already_selected', ...data, siteModules: candidateSites(manifest), directory };
  }
  if (!apply) return { result: 'candidate_preview', ...data, siteModules: candidateSites(manifest), directory };
  // Inspect the exact pair before copying and again require the same selected manifest.
  unpackPair(from, manifest, stage);
  requireThat(integration(repo, imported).chosen === current.chosen, 'Mainline changed. Preview the candidate again.');
  await storeDirectory(makeDirectory(repo, 'dist', 'candidates'), release, pending => {
    copyPayload(from, pending);
    copyFileSync(join(from, candidateName), join(pending, candidateName));
    readCandidate(pending);
    requireThat(digest(join(pending, candidateName)) === data.candidateSha256, 'Candidate changed while staging.');
    writeJson(join(pending, selectionName), data);
  });
  return { result: 'candidate_selected', ...data, siteModules: candidateSites(manifest), directory };
}

export function describeStatus(repo, source) {
  const state = statusGit(repo, source.version);
  const steps = {
    import: 'Preview import.',
    recover_standard: 'Recover standard only from the prior verified tag and commit.',
    recover_tag: 'Recover the missing import tag from the verified standard snapshot.',
    rebuild: 'Rebuild the verified import. Integrate only after checking its result.',
    evaluate_release: 'Check the exact candidate or local release, then verify project archive and installation independently.',
  };
  const next = state.missingImportTag ? 'recover_tag' : !state.standard && state.history.length ? 'recover_standard' :
    !state.imported ? 'import' : !state.integrated ? 'rebuild' : 'evaluate_release';
  function list(kind) {
    const root = repoDirectory(repo, 'dist', kind);
    if (!existsSync(root)) return [];
    // Reading status never validates or updates packages at this location.
    return readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory() &&
      /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-r[1-9]\d*)?$/.test(entry.name)).map(entry => entry.name);
  }
  return { ...state, version: source.version, next: steps[next], localCandidates: list('candidates'),
    localReleases: list('releases'), archive: 'unverified', installation: 'unverified' };
}

export class LocalTrialUnavailable extends Error {}

export function localTrialPrerequisites(cwd) {
  const gitVersion = git(cwd, ['--version']).trim();
  run(process.execPath, ['--input-type=module', '-e', "import { DatabaseSync } from 'node:sqlite';"], { cwd });
  return { git: gitVersion, sqlite: true };
}

export async function trialPair(root, directory, manifest, stage, fallback) {
  const pair = unpackPair(directory, manifest, stage);
  const path = join(root, 'trial', 'local-trial.mjs');
  const script = existsSync(path) ? path : fallback;
  if (!script || !existsSync(script) || !existsSync(join(dirname(script), 'suite-reader.mjs'))) {
    throw new LocalTrialUnavailable('This maintenance tool lacks the local trial or independent suite reader.');
  }
  try { localTrialPrerequisites(stage); }
  catch (error) { throw new LocalTrialUnavailable('The local trial requires Git and Node SQLite. ' + error.message); }
  const { trialLocal } = await import(pathToFileURL(script).href);
  const outcome = await trialLocal({ ...pair, runDir: stage });
  if (outcome?.mode === 'local' && outcome.status === 'unavailable') {
    throw new LocalTrialUnavailable(outcome.reason ?? 'The installed kits cannot run the local trial.');
  }
  requireThat(outcome?.mode === 'local' && outcome.status === 'ok' && Array.isArray(outcome.observations) &&
    outcome.observations.length > 0, 'Local trial did not return verified observations.');
  return outcome;
}