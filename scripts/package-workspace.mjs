import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildWorkspace } from './build.mjs';
import { release, releaseDirectory, report } from './release.mjs';

export function packageWorkspace(destination) {
  const metadata = release(true);
  destination ??= releaseDirectory(metadata);
  const stage = mkdtempSync(join(tmpdir(), 'kb-build-'));
  try {
    buildWorkspace(stage, metadata);
    mkdirSync(destination, { recursive: true });
    const archive = resolve(destination, 'kb-workspace.zip');
    const tar = join(process.env.SystemRoot, 'System32', 'tar.exe');
    execFileSync(tar, [
      '--options', 'zip:hdrcharset=UTF-8', '-a', '-cf', archive, '-C', stage,
      'kb.cmd', 'kit', 'AGENTS.md', '使用说明.md',
      '.agents', '.claude', '.codex', '.dsh', '.pi',
    ]);
    return archive;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  report(packageWorkspace());
}
