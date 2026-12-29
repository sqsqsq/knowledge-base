import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { assembleSite, checkSite, siteInputs, verifySiteInputs } from '../scripts/site-build.mjs';
import { digest, tempAt } from '../scripts/transfer/fs.mjs';

test('T02/T21: unknown inputs, omitted modules and production imports cannot become a read site', () =>
  tempAt(tmpdir(), stage => {
    const file = join(stage, 'site', 'access.mjs');
    const kit = join(stage, 'kit');
    const accessKit = join(kit, 'enterprise', 'access');
    mkdirSync(join(stage, 'site'));
    mkdirSync(accessKit, { recursive: true });
    writeFileSync(file, "import { writeFileSync } from 'node:fs';\nexport default () => ({ writeFileSync });\n");
    const [entry] = siteInputs(stage);

    assert.throws(() => assembleSite(kit, { ...entry, source: file }), /Unsupported access site dependency/);
    assert.throws(() => verifySiteInputs([entry], []), /differ from the reviewed source/);
    assert.throws(() => checkSite(kit, 'access', { ...entry, path: 'enterprise/access/site-ports.mjs',
      sha256: digest(file), baseEntrySha256: 'a'.repeat(64) }), /Missing, altered or unconnected/);
    writeFileSync(join(accessKit, 'site-ports.mjs'), 'export default () => undefined;\n');
    assert.throws(() => checkSite(kit, 'access'), /Unexpected site code/);

    writeFileSync(join(stage, 'site', 'private.mjs'), 'export default {};\n');
    assert.throws(() => siteInputs(stage), /Unknown site entry: site\/private\.mjs/);
  }));
