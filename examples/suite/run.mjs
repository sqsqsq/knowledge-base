import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inDirectory, openSuite } from './host.mjs';

const [installation, workspace, command, task, input, output] = process.argv.slice(2);
try {
  const policy = JSON.parse(readFileSync(join(workspace, 'suite.policy.json'), 'utf8'));
  const suite = await openSuite({ installation, workspace, authorize: id =>
    Object.hasOwn(policy.tasks, id) ? policy.tasks[id] : undefined });
  let result;
  switch (command) {
    case 'prepare': result = suite.prepare(task); break;
    case 'draft':
      result = await suite.draft(task, input, () => readFileSync(inDirectory(workspace, output).full, 'utf8'));
      break;
    case 'submit': result = suite.submit(task, input); break;
    case 'deliver': result = suite.deliver(task, input, output); break;
    case 'receive': result = suite.receive(task, input); break;
    default: throw new Error('选择 prepare、draft、submit、deliver 或 receive');
  }
  // Checkpoints, task registration and actual materials belong to the original application.
  const { registration, investigation, ...response } = result;
  const publicCheck = value => value && { status: value.status, snapshot: value.snapshot, gaps: value.gaps, check: value.check };
  if (response.prepared) response.prepared = publicCheck(response.prepared);
  if (response.input) response.input = publicCheck(response.input);
  if (response.check?.snapshot) response.check = publicCheck(response.check);
  process.stdout.write(JSON.stringify({ ...response, next: investigation?.next ?? response.next }) + '\n');
} catch (error) {
  process.exitCode = 2;
  process.stderr.write(error.message + '\n');
}
