import { parseArgs } from 'node:util';
import { Problem } from '../../shared/values.mjs';
import { assembleGitReview } from './git-review.mjs';

export function bindGitReview(root: string, args: string[], options?: Parameters<typeof assembleGitReview>[1]) {
  const selection = { command: 'git-review', useCheck: false, handoff: undefined };
  if (args.length === 1 && ['--help', '-h'].includes(args[0]!)) return {
    ...selection, file: undefined, requestFile: undefined,
    run: () => ({ result: 'ok', usage: 'kb.cmd git-review <任务> --request-file <文件或->' }),
  };
  const { values, positionals } = parseArgs({
    args, allowPositionals: true, options: { 'request-file': { type: 'string' }, json: { type: 'boolean' } },
  });
  const file = values['request-file'];
  if (positionals.length !== 1 || !file?.trim()) throw new Error('Invalid Git review arguments');
  return {
    ...selection, file, requestFile: file,
    run(input?: string) {
      let request: unknown;
      try { request = JSON.parse(input ?? ''); } catch {
        throw new Problem('invalid_arguments', '送审请求需要 UTF-8 JSON');
      }
      return assembleGitReview(root, options)(positionals[0]!, request);
    },
  };
}
