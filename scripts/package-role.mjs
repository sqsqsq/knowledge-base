import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildTarget } from './build-targets.mjs';
import { buildProduct, checkProduct, productEntries } from './build.mjs';
import { release, releaseDirectory } from './release.mjs';

export function packageRole(target, destination, source, options) {
  const selected = buildTarget(target);
  const metadata = release(selected, 'archive', source);
  destination ??= releaseDirectory(metadata);
  const stage = mkdtempSync(join(tmpdir(), 'kb-build-'));
  try {
    checkProduct(stage, selected, buildProduct(stage, selected, metadata, options));
    mkdirSync(destination, { recursive: true });
    const archive = resolve(destination, selected.archive);
    const pending = mkdtempSync(join(destination, '.kb-archive-'));
    try {
      const candidate = resolve(pending, selected.archive);
      execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), [
        '--options', 'zip:hdrcharset=UTF-8', '-a', '-cf', candidate, '-C', stage, ...productEntries(selected),
      ]);
      renameSync(candidate, archive);
    } finally {
      rmSync(pending, { recursive: true, force: true });
    }
    return archive;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
