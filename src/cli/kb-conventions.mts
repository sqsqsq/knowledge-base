import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { assembleWorkspaceConventions, conventionWorkspaceV } from '../api/convention-workspace.mjs';
import { garbled, Problem } from '../shared/values.mjs';

try {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(0));
  if (garbled(text)) throw new Problem('invalid_arguments', '标准输入里的中文已变成问号，未执行。请先把 $OutputEncoding 设为 UTF-8。原文本来就有连续问号时可写成 \\u003f');
  const input = JSON.parse(text);
  if (input?.conventionWorkspaceV !== conventionWorkspaceV || process.argv.length > 2) {
    throw new Problem('invalid_arguments', '请由工作区制品启动并提供技术约定 1 版请求');
  }
  const run = assembleWorkspaceConventions(fileURLToPath(new URL('../../', import.meta.url)));
  const result = await (async () => {
    switch (input.operation) {
      case 'catalog': return run.catalog(input.selection, input.after, input.limit);
      case 'prepare': return run.prepare(input.selection, input.expected, input.draft);
      case 'review': return run.review(input.revision);
      case 'trial': return run.trial(input.revision, input.point);
      case 'receipt': return run.receipt(input.kind, input.revision);
      default: throw new Problem('invalid_arguments', '未知技术约定操作');
    }
  })();
  process.stdout.write(JSON.stringify(result) + '\n');
} catch (error) {
  const result = error instanceof Problem ? error.result : error instanceof SyntaxError ? 'invalid_arguments' : 'unavailable';
  process.exitCode = { invalid_arguments: 2, out_of_scope: 3, stale_input: 4, unavailable: 5 }[result];
  process.stdout.write(JSON.stringify({ result, gaps: [error instanceof Problem ? error.message : '无法读取或保存技术约定工作项'] }) + '\n');
}
