import { readFileSync, readSync } from 'node:fs';
import { bindLauncher } from '../api/workspace.mjs';
import { handoffInputBytes } from '../app/production/handoff-comparison.mjs';
import { exitCodes } from '../api/access.mjs';
import { Problem } from '../shared/values.mjs';

function invoke(launcherRoot: string, args: string[]) {
  let request: ReturnType<typeof bindLauncher>;
  try {
    request = bindLauncher(launcherRoot, args);
    if (!request) {
      return {
        result: 'target_conflict',
        gaps: ['启动器和指定根不一致'],
        next: '请使用目标根自己的启动器',
      };
    }
  } catch {
    return { result: 'invalid_arguments', gaps: ['命令、参数或工作区路径无效'], next: '请核对命令和工作区目录' };
  }

  let input: string | undefined;
  if (request.file) {
    try {
      let bytes: Buffer;
      if (request.handoff === 'compare') {
        const limit = Buffer.alloc(handoffInputBytes + 1);
        let length = 0;
        while (length < limit.length) {
          const more = readSync(0, limit, length, limit.length - length, null);
          if (!more) break;
          length += more;
        }
        if (length > handoffInputBytes) return { result: 'invalid_arguments', gaps: ['交接输入超过一页预算'] };
        bytes = limit.subarray(0, length);
      } else bytes = readFileSync(request.file === '-' ? 0 : request.file);
      input = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (error) {
      if (['ask', 'try-read'].includes(request.command) && !request.useCheck && request.requestFile === '-' && error instanceof TypeError) {
        return request.run('');
      }
      const code = (error as NodeJS.ErrnoException).code;
      const result = code === 'EACCES' || code === 'EPERM' ? 'out_of_scope' : 'invalid_arguments';
      return { result, gaps: ['无法读取 UTF-8 输入'], next: '请检查文件或标准输入' };
    }
  }
  try {
    return request.run(input);
  } catch (error) {
    if (error instanceof Problem) {
      return { result: error.result, gaps: [error.message], next: '请核对登记、任务范围及输入版本' };
    }
    const code = (error as NodeJS.ErrnoException).code;
    const result = code === 'EACCES' || code === 'EPERM' || code === 'ERR_SQLITE_ERROR' &&
      (error as { errcode?: number }).errcode === 8 ? 'out_of_scope' : 'unavailable';
    return { result, gaps: ['无法读取或保存工作区数据'], next: '请检查工作区文件和权限' };
  }
}

const [launcherRoot, ...args] = process.argv.slice(2);
const response = invoke(launcherRoot!, args);
const failures = new Map([
  ['target_conflict', 2], ['invalid_arguments', 2], ['configuration_conflict', 2],
  ['out_of_scope', 3], ['unavailable', 5],
  ['stale_input', 4], ['revision_conflict', 4],
]);
try {
  if ('status' in response) {
    process.exitCode = exitCodes[response.status as keyof typeof exitCodes] ?? 5;
    process.stdout.write(JSON.stringify(response) + '\n');
  } else {
    process.exitCode = failures.get(response.result) ?? 0;
    process.stdout.write(JSON.stringify({ workspace: null, ...response }) + '\n');
  }
} catch {
  process.exitCode = 5;
  process.stdout.write(JSON.stringify({ workspace: null, result: 'unavailable',
    gaps: ['命令回执未能编码'], next: '按任务编号用 status 或 review --summary 核对已保存结果' }) + '\n');
}
