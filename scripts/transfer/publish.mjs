import { createPublicKey, verify } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { candidateName, candidateSites, checkPayload, copyPayload, payloadNames, releaseInfo, releaseName } from './build.mjs';
import { checkChecksums, hash, hexDigest, inventory, makeDirectory, readJson, repoDirectory, requireThat, storeDirectory,
  within, writeChecksums, writeJson } from './fs.mjs';
import { chosenCandidate, integration, releaseNumber, trialPair } from './receive.mjs';
import { checkout, verifiedImport } from './git.mjs';
import { siteInputs, verifySiteInputs } from '../site-build.mjs';

function trustKey(root, repo) {
  const file = process.env.KB_RELEASE_TRUST_KEY;
  requireThat(file && isAbsolute(file) && !within(root, file) && (!repo || !within(repo, file)),
    'Use KB_RELEASE_TRUST_KEY from the independently provisioned approval authority outside the transport and project.');
  const key = createPublicKey(readFileSync(file));
  requireThat(key.asymmetricKeyType === 'ed25519', 'Approval key must be an Ed25519 public key.');
  return key;
}

function approvedScope(scope) {
  return scope && isDeepStrictEqual(scope.modes, ['sqlite']) && Array.isArray(scope.audiences) &&
    scope.audiences.length > 0 && scope.audiences.every(value => typeof value === 'string' && value.trim());
}

function approvalRecord(document, signature, key, expected) {
  requireThat(signature.length === 64 && verify(null, document, key, signature),
    'Approval signature is invalid for the configured trusted authority.');
  const approval = JSON.parse(document.toString('utf8'));
  requireThat(approval.format === 1 && approval.product === 'kb-enterprise' && approval.edition === 'enterprise' &&
    approval.action === 'release-software' && typeof approval.id === 'string' && approval.id.trim() &&
    approvedScope(approval.scope) && approval.release === expected.release && approval.version === expected.version &&
    approval.candidateSha256 === expected.candidateSha256 && isDeepStrictEqual(approval.source, expected.source),
    'Trusted approval does not cover the exact candidate, integration commit and supported scope.');
  return approval;
}

export function readRelease(directory, key) {
  checkChecksums(directory);
  const report = readJson(join(directory, releaseName));
  requireThat(report.format === 1 && report.state === 'released' && report.product === 'kb-enterprise' &&
    report.edition === 'enterprise' && hexDigest(report.candidateSha256) && approvedScope(report.approval?.scope) &&
    isDeepStrictEqual(Object.keys(inventory(directory)).sort(), [...payloadNames, releaseName, 'SHA256SUMS.txt'].sort()),
  'Invalid formal enterprise release directory.');
  releaseNumber(report.release);
  requireThat(report.release === report.version || report.release.startsWith(report.version + '-r'),
    'Formal release number and product version differ.');
  const bytes = Buffer.from(report.candidate, 'base64');
  requireThat(hash(bytes) === report.candidateSha256, 'Original candidate manifest digest differs.');
  const candidate = JSON.parse(bytes.toString('utf8'));
  requireThat(candidate.format === 1 && candidate.product === report.product && candidate.edition === report.edition &&
    candidate.state === 'candidate' && candidate.version === report.version &&
    ['commit', 'fingerprint', 'standardFingerprint', 'buildCommit'].every(field => report.source?.[field] === candidate.source?.[field]) &&
    isDeepStrictEqual(candidate.archives, report.archives) && isDeepStrictEqual(candidate.documents, report.documents) &&
    isDeepStrictEqual(candidateSites(candidate), candidateSites(report)),
    'Published manifest differs from the approved candidate.');
  checkPayload(directory, report);
  if (key) {
    const approval = approvalRecord(Buffer.from(report.approval.record, 'base64'), Buffer.from(report.approval.signature, 'base64'),
      key, report);
    requireThat(approval.id === report.approval.id && isDeepStrictEqual(approval.scope, report.approval.scope),
      'Formal receipt and approved scope differ.');
  }
  return { report, candidate };
}

export function checkFormal(root, directory, repo) {
  const key = process.env.KB_RELEASE_TRUST_KEY ? trustKey(root, repo) : null;
  return { ...readRelease(directory, key), approvalStatus: key ? 'verified' : 'requires_independent_trusted_receipt' };
}

export async function publish(root, repo, delivery, options, stage) {
  const release = releaseNumber(options.release);
  const { directory, manifest, data } = chosenCandidate(repo, release);
  const imported = verifiedImport(repo, delivery.source, delivery.source.files, stage);
  requireThat(imported === data.source.importCommit && data.version === delivery.source.version &&
    data.source.commit === delivery.source.source.commit && data.source.standardFingerprint === delivery.source.source.fingerprint &&
    (manifest.build === 'transfer' ? data.source.buildCommit === delivery.source.source.commit :
      manifest.build === 'internal' && data.source.buildCommit === data.source.integrationCommit),
    'This candidate belongs to a different import or build source.');
  const current = integration(repo, imported, data.source.integrationCommit);
  requireThat(current.head === current.chosen || options['allow-original-integration'],
    'Mainline advanced. Confirm the approval still applies to the original integration using --allow-original-integration.');
  requireThat(typeof options.approval === 'string' && isAbsolute(options.approval),
    'Supply the trusted approval record as an absolute local JSON path with its matching .sig file.');
  const checkoutRoot = checkout(repo, current.chosen, stage);
  const actual = releaseInfo(checkoutRoot);
  requireThat(actual.version === data.version && actual.source.fingerprint === data.source.fingerprint &&
    actual.source.commit === current.chosen, 'Candidate does not match the actual integrated build inputs.');
  verifySiteInputs(siteInputs(checkoutRoot), candidateSites(manifest));
  const key = trustKey(root, repo);
  const document = readFileSync(options.approval);
  const signature = readFileSync(options.approval + '.sig');
  const approval = approvalRecord(document, signature, key, data);
  const output = repoDirectory(repo, 'dist', 'releases', release);
  const summary = { ...data, siteModules: candidateSites(manifest), approval: approval.id, scope: approval.scope, directory: output,
    archive: 'unverified', installation: 'unverified' };
  if (existsSync(output)) {
    const { report } = readRelease(output, key);
    requireThat(report.candidateSha256 === data.candidateSha256 && report.release === release &&
      isDeepStrictEqual(report.source, data.source) && report.approval.record === document.toString('base64') &&
      report.approval.signature === signature.toString('base64'),
    'Release number already belongs to a different formal release.');
    return { result: 'already_released_locally', ...summary };
  }
  if (!options.apply) return { result: 'publish_preview', ...summary };
  await trialPair(root, directory, manifest, stage);
  const check = integration(repo, imported, data.source.integrationCommit);
  requireThat(check.head === current.head, 'Mainline changed during verification. Repeat the release preview.');
  const candidate = readFileSync(join(directory, candidateName));
  requireThat(hash(candidate) === data.candidateSha256, 'Candidate changed during publication check.');
  const report = {
    format: 1, product: manifest.product, edition: manifest.edition, state: 'released',
    version: manifest.version, release, source: data.source, toolchain: manifest.toolchain,
    archives: manifest.archives, documents: manifest.documents, siteModules: candidateSites(manifest),
    candidateSha256: data.candidateSha256,
    candidate: candidate.toString('base64'),
    approval: { id: approval.id, scope: approval.scope, record: document.toString('base64'), signature: signature.toString('base64') },
  };
  await storeDirectory(makeDirectory(repo, 'dist', 'releases'), release, pending => {
    copyPayload(directory, pending);
    writeJson(join(pending, releaseName), report);
    writeChecksums(pending);
    readRelease(pending, key);
  });
  return { result: 'released_locally', ...summary };
}
