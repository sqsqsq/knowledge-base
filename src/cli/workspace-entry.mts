import { readFileSync, readSync } from 'node:fs';
import type { bindLauncher } from '../api/workspace.mjs';
import { commandUsage } from '../api/workspace-request.mjs';
import { handoffInputBytes } from '../app/production/handoff-comparison.mjs';
import { exitCodes } from '../api/access.mjs';
import type { ReviewHint } from '../api/review-hint.mjs';
import type { Unwritten } from '../api/use-check-unwritten.mjs';
import { garbled, Problem } from '../shared/values.mjs';

function invoke(bind: typeof bindLauncher, launcherRoot: string, args: string[]) {
  let request: ReturnType<typeof bindLauncher>;
  try {
    request = bind(launcherRoot, args);
    if (!request) {
      return {
        result: 'target_conflict',
        gaps: ['启动器和指定根不一致'],
        next: '请使用目标根自己的启动器',
      };
    }
  } catch {
    const help = commandUsage(args[0]);
    if (args.some(arg => arg === '--help' || arg === '-h')) return { result: 'ok', ...help };
    return { result: 'invalid_arguments', gaps: ['命令、参数或工作区路径无效'], ...help, next: '请核对命令和工作区目录' };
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
    if (request.file === '-' && garbled(input)) return { result: 'invalid_arguments',
      gaps: ['标准输入里的中文已变成问号，未执行'], next: '请先把当前会话的 $OutputEncoding 设为 UTF-8，或改用 UTF-8 文件参数。原文本来就有连续问号时也用文件参数，JSON 里可写成 \\u003f' };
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

const recapFields = ['task', 'result', 'item', 'at', 'revision', 'writeRevision', 'key', 'patch', 'gapCount', 'reviewHint', 'next'];
/** A host may show only one end of a long reply. The other end then repeats what the caller acts on. */
function withRecap(response: Record<string, unknown>) {
  const { unwritten, ...rest } = response;
  const whole = JSON.stringify(response);
  if (whole.length <= 4096) return whole;
  const text = JSON.stringify(unwritten ? { ...rest, unwritten } : rest);
  const recap = Object.fromEntries(recapFields.flatMap(name => {
    const value = response[name] ?? (name === 'gapCount' && Array.isArray(response.gaps) ? response.gaps.length : undefined);
    return value === undefined || value === null || JSON.stringify(value).length > 1200 ? [] : [[name, value]];
  }));
  const lost = Array.isArray(response.carries) ? response.carries.filter(row => row.reason).slice(0, 3) : [];
  if (lost.length) recap.carries = lost;
  return text.slice(0, -1) + ',"recap":' + JSON.stringify(recap) + '}';
}

// One line: a console that guesses the encoding line by line misreads very short ones.
function hintLine({ question, source, site, original, was, draft }: ReviewHint) {
  const flat = (text: string) => text.replace(/\s+/gu, ' ');
  return ['待核：' + flat(question), site && '位置 ' + site + (source ? '（来源 ' + source + '）' : ''), original && '原式 ' + flat(original), was && '旧句 ' + flat(was), draft && '稿句 ' + flat(draft)]
    .filter(Boolean).join('　');
}

export function runWorkspaceCli(bind: typeof bindLauncher) {
  const [launcherRoot, ...args] = process.argv.slice(2);
  const response = invoke(bind, launcherRoot!, args);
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
      process.stdout.write(withRecap({ workspace: null, ...response }) + '\n');
      // A caller may keep only a few JSON fields. The question about the saved wording has to survive that.
      const hint = ['write', 'submit', 'build', 'resume'].includes(args[0]!) && 'reviewHint' in response ? response.reviewHint as ReviewHint : undefined;
      if (hint) process.stderr.write(hintLine(hint) + '\n');
      const open = 'unwritten' in response ? response.unwritten as Unwritten | undefined : undefined;
      if (open?.conditions || open?.uncited || open?.unlinked || open?.revised) process.stderr.write(`待核：本次列出 ${open.conditions?.length ?? 0} 处按字面未见于现稿的条件，` +
        `以及 ${open.uncited?.length ?? 0} 份没有结论引用的相关原件${open.unlinked ? `，${open.unlinked.length} 处只提到名称、读不到对方条件的对象` : ''}${open.revised ? `，${open.revised.length} 条旧句的限定没有再写` : ''}。见本回包的 unwritten\n`);
    }
  } catch {
    process.exitCode = 5;
    process.stdout.write(JSON.stringify({ workspace: null, result: 'unavailable',
      gaps: ['命令回执未能编码'], next: '按任务编号用 status 或 review --summary 核对已保存结果' }) + '\n');
  }
}
