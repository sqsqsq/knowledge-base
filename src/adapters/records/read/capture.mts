import { spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type Options = { cwd: string; env?: NodeJS.ProcessEnv; input?: string; timeout?: number };
const maxBuffer = 64 * 1024 * 1024;
let pipes = true;

/** Runs a helper to completion. A restricted host may deny pipes and still let a child inherit open files. */
export function capture(file: string, args: string[], { input, ...options }: Options): { status: number | null; stdout: Buffer } {
  const common = { ...options, windowsHide: true };
  if (pipes) {
    const run = spawnSync(file, args, { ...common, input, maxBuffer, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'] });
    if ((run.error as NodeJS.ErrnoException | undefined)?.code !== 'EPERM') return { status: run.error ? null : run.status, stdout: run.stdout };
  }
  const dir = mkdtempSync(join(tmpdir(), 'kb-run-'));
  const opened: number[] = [];
  const open = (name: string, flag: string) => {
    const handle = openSync(join(dir, name), flag);
    opened.push(handle);
    return handle;
  };
  try {
    if (input !== undefined) writeFileSync(join(dir, 'in'), input);
    const run = spawnSync(file, args, { ...common, stdio: [input === undefined ? 'ignore' : open('in', 'r'), open('out', 'wx'), 'ignore'] });
    for (const handle of opened.splice(0)) closeSync(handle);
    if (run.error) return { status: null, stdout: Buffer.alloc(0) };
    pipes = false;
    const output = join(dir, 'out');
    return statSync(output).size > maxBuffer ? { status: null, stdout: Buffer.alloc(0) } : { status: run.status, stdout: readFileSync(output) };
  } finally {
    for (const handle of opened) closeSync(handle);
    rmSync(dir, { recursive: true, force: true });
  }
}
