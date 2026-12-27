import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { brief, locate, readReview, readRun, requireThat } from './rsi/evidence.mjs';
import { compare } from './rsi/compare.mjs';

const usage = [
  'node scripts/rsi.mjs brief <run.json>',
  'node scripts/rsi.mjs locate <run.json> <review.json>',
  'node scripts/rsi.mjs compare <study.json>',
].join('\n');

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error(file + ': ' + error.message);
  }
}

function main(args) {
  if (args.length === 1 && args[0] === '--help') {
    process.stdout.write(usage + '\n');
    return;
  }
  const [command, file, reviewFile] = args;
  const count = { brief: 2, locate: 3, compare: 2 };
  requireThat(Object.hasOwn(count, command) && args.length === count[command], usage);
  const input = readJson(file);
  let result;
  if (command === 'compare') {
    const base = dirname(resolve(file));
    result = compare(input, relativeFile => readJson(resolve(base, relativeFile)));
  } else {
    const run = readRun(input);
    result = command === 'brief' ? brief(run) : locate(run, readReview(readJson(reviewFile), run));
  }
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}

try {
  main(process.argv.slice(2));
} catch (error) {
  process.stderr.write('RSI: ' + error.message + '\n');
  process.exitCode = 1;
}
