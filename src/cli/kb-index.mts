import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runtimeKit } from '../shared/resources.mjs';
import { buildIndex, validBuild } from '../api/index-build.mjs';

let args: unknown;
try {
  if (process.argv.length === 2) args = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(0)));
} catch {
  args = undefined;
}
if (!validBuild(args)) {
  process.exitCode = 2;
  process.stdout.write(JSON.stringify({ status: 'invalid_request' }) + '\n');
} else {
  try {
    const { source } = JSON.parse(readFileSync(join(runtimeKit(import.meta.url), 'version.json'), 'utf8'));
    const result = await buildIndex(args, source?.fingerprint);
    process.stdout.write(JSON.stringify({ status: 'paused' in result ? 'partial' : 'ok', ...result,
      peakKiB: process.resourceUsage().maxRSS }) + '\n');
  } catch (error) {
    process.exitCode = 5;
    process.stdout.write(JSON.stringify({ status: 'unavailable', gaps: [
      error instanceof Error ? error.message : '索引构建失败',
    ] }) + '\n');
  }
}
