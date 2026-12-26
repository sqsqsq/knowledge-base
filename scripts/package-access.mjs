import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile } from './build.mjs';
import { release, releaseDirectory, report } from './release.mjs';

export function packageAccess(destination) {
  const metadata = release(false);
  destination ??= releaseDirectory(metadata);
  const stage = mkdtempSync(join(tmpdir(), 'kb-access-'));
  try {
    compile(stage, 'tsconfig.access.json', metadata);
    copyFileSync('src/cli/kb-access.cmd', join(stage, 'kb-access.cmd'));
    copyFileSync('skills/access/接入说明.md', join(stage, '接入说明.md'));
    writeFileSync(join(stage, 'targets.example.json'), JSON.stringify({ format: 1, targets: [] }) + '\n');
    mkdirSync(destination, { recursive: true });
    const archive = resolve(destination, 'kb-access.zip');
    execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), [
      '--options', 'zip:hdrcharset=UTF-8', '-a', '-cf', archive, '-C', stage,
      'kb-access.cmd', 'kit', 'release.json', 'targets.example.json', '接入说明.md',
    ]);
    return archive;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  report(packageAccess());
}
