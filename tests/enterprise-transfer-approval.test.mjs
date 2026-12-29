import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { archiveName, documentNames, releaseName, roles } from '../scripts/transfer/build.mjs';
import { digest, hash, tempAt, writeChecksums, writeJson } from '../scripts/transfer/fs.mjs';
import { readRelease } from '../scripts/transfer/publish.mjs';

test('T17/T21/T22: the approval binds a specific original manifest and scope, independent of rewritten local checksums', () =>
  tempAt(tmpdir(), directory => {
    const key = generateKeyPairSync('ed25519');
    const otherKey = generateKeyPairSync('ed25519');
    const archiveRows = roles.map(role => {
      const file = archiveName(role);
      const path = join(directory, file);
      writeFileSync(path, 'synthetic approval validation payload ' + role);
      return [role, { file, role, sha256: digest(path) }];
    });
    const documents = Object.fromEntries(documentNames.map(name => {
      const file = join(directory, name);
      writeFileSync(file, 'synthetic document: ' + name);
      return [name, digest(file)];
    }));
    const one = '1'.repeat(40);
    const two = '2'.repeat(40);
    const three = '3'.repeat(40);
    const source = { commit: one, buildCommit: one, importCommit: two, integrationCommit: three,
      fingerprint: 'a'.repeat(64), standardFingerprint: 'a'.repeat(64) };
    const format = { format: 1, product: 'kb-enterprise', edition: 'enterprise', version: '1.0.0' };
    const archives = Object.fromEntries(archiveRows);
    const candidate = Buffer.from(JSON.stringify({ ...format, state: 'candidate', source, archives, documents }));
    const approval = { ...format, action: 'release-software', id: 'controlled-review', release: '1.0.0',
      source, candidateSha256: hash(candidate), scope: { modes: ['sqlite'], audiences: ['staff'] } };
    const raw = Buffer.from(JSON.stringify(approval));
    const publish = (overrides = {}) => {
      writeJson(join(directory, releaseName), {
        ...format, state: 'released', release: approval.release, candidateSha256: approval.candidateSha256,
        candidate: candidate.toString('base64'), source, archives, documents, approval: {
          record: raw.toString('base64'), signature: sign(null, raw, key.privateKey).toString('base64'),
          id: approval.id, scope: approval.scope,
        }, ...overrides,
      });
      writeChecksums(directory);
    };

    publish();
    const valid = readRelease(directory, key.publicKey);
    assert.equal(valid.report.source.integrationCommit, three);
    assert.throws(() => readRelease(directory, otherKey.publicKey), /signature is invalid/);
    publish({ source: { ...source, integrationCommit: one } });
    assert.throws(() => readRelease(directory, key.publicKey), /does not cover/);
    publish({ candidateSha256: '0'.repeat(64) });
    assert.throws(() => readRelease(directory, key.publicKey), /manifest digest differs/);
    publish({ approval: { ...valid.report.approval, scope: { modes: ['sqlite'], audiences: ['other'] } } });
    assert.throws(() => readRelease(directory, key.publicKey), /scope differ/);
    publish({ approval: { ...valid.report.approval, scope: { modes: ['graph'], audiences: ['staff'] } } });
    assert.throws(() => readRelease(directory, key.publicKey), /Invalid formal/);
    publish();
    const access = join(directory, archiveName('access'));
    const bytes = readFileSync(access);
    writeFileSync(access, Buffer.concat([bytes, Buffer.from('tampered archive')]));
    writeChecksums(directory);
    assert.throws(() => readRelease(directory, key.publicKey), /Archive digest differs for access/);
  }));
