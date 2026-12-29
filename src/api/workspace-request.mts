import { parseArgs, type ParseArgsConfig } from 'node:util';

export const validUseCheckSection = (section: string) =>
  /^\/(?:items|sourceBasis)(?:\/(?:0|[1-9]\d{0,11}))?$/.test(section);

// The command table validates the public syntax even before an operation is available.
const commands = new Map([
  ['status', { slots: 1, options: [] }],
  ['doctor', { slots: 0, options: [] }],
  ['init', { slots: 0, options: ['config-file', 'apply'] }],
  ['ask', { slots: 0, options: ['knowledge', 'ref', 'question-file', 'request-file', 'target'] }],
  ['build', { slots: 0, options: ['source', 'from-knowledge', 'goal-file', 'previous', 'feedback-file'] }],
  ['resume', { slots: 1, options: ['item', 'uses', 'independent', 'section', 'cursor', 'page-size', 'request-file'] }],
  ['read', { slots: 1, options: ['item', 'source', 'path', 'lines', 'evidence', 'result', 'revision', 'independent', 'find',
    'section', 'cursor', 'page-size'] }],
  ['submit', { slots: 1, options: ['item', 'file'] }],
  ['write', { slots: 1, options: ['request-file', 'recover', 'draft', 'item', 'event', 'target', 'summary', 'section', 'cursor', 'page-size', 'at'] }],
  ['try-read', { slots: 1, options: ['request-file', 'check', 'section', 'cursor', 'page-size', 'evidence', 'probe'] }],
  ['review', { slots: 1, options: ['at', 'values-file', 'summary', 'section', 'cursor', 'page-size', 'compare-file'] }],
  ['prepare', { slots: 1, options: ['request-file', 'summary'] }],
  ['organize', { slots: 0, options: ['request-file'] }],
  ['judge', { slots: 1, options: ['file', 'item'] }],
  ['publish', { slots: 0, options: ['revision', 'target', 'item', 'preview'] }],
  ['verify', { slots: 0, options: ['revision', 'manifest', 'target', 'item'] }],
  ['migrate', { slots: 0, options: ['from', 'workspace-id', 'stopped', 'apply', 'rollback'] }],
]);

export const workspaceCommands = Object.freeze([...commands.keys()]);

const proseExample = `format: kb.prose/1
at: 上次回执的 revision，或 review <任务> --summary --json 的 writeRevision
type: BusinessObject
name: 对象名称
kind: implementation

## 一条判断的标题
写清条件、结果和例外，一段只写一件事。
依据 相对路径#L12-L20

## 另一条判断
可以引用多处原件。
依据 相对路径#L3-L9
依据 另一文件#L40-L52
`;

const organizeExample = { format: 'kb.organize/1', action: 'preview', target: '已登记的知识目标编号', base: 'doctor 返回的 knowledge.commit，空仓为 null' };

export function commandUsage(command: string | undefined) {
  const spec = commands.get(command ?? '');
  if (!spec) return { usage: 'kb.cmd <' + workspaceCommands.join(' | ') + '> …' };
  return { usage: ['kb.cmd', command, ...spec.slots ? ['<任务>'] : [], ...spec.options.map(name => '[--' + name + ']'), '[--json]'].join(' '),
    ...(command === 'write' ? { input: '--request-file 后写稿件文件的路径，或用 - 从标准输入读取，均为 UTF-8。已有对象用 target 代替 type 和 name。', example: proseExample } : {}),
    ...(command === 'organize' ? { input: '--request-file 后写 JSON 文件的路径，或用 - 从标准输入读取。先 preview，确认后带 layout 与 previewDigest 执行 prepare，合入后带 preparation 执行 verify。',
      example: organizeExample } : {}) };
}

export function validProbeSelection(source: unknown, probe: unknown) {
  const id = /^[a-f0-9]{64}$/;
  return typeof source === 'string' && id.test(source) && typeof probe === 'string' && id.test(probe);
}

export function parseCommand(args: string[], entry: 'ordinary' | 'managed' = 'ordinary') {
  const [command, ...rest] = args;
  const spec = command && commands.get(command);
  if (!spec) throw new Error('Unknown command');

  const options: ParseArgsConfig['options'] = {
    json: { type: 'boolean' },
    workspace: { type: 'string' },
  };
  for (const name of spec.options) {
    const flag = ['apply', 'preview', 'independent', 'stopped', 'rollback', 'summary', 'draft', 'check', 'from-knowledge'].includes(name);
    const repeatable = (name === 'source' && command === 'build') ||
      (name === 'item' && (command === 'publish' || command === 'verify'));
    options[name] = { type: flag ? 'boolean' : 'string', multiple: repeatable };
  }
  const { values, positionals, tokens } = parseArgs({
    args: rest, options, allowPositionals: true, tokens: true,
  });
  if (positionals.length > spec.slots || positionals.some(value => !value.trim())) {
    throw new Error('Invalid positional arguments');
  }
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind === 'option-terminator') throw new Error('Unexpected option terminator');
    if (token.kind !== 'option') continue;
    if ((seen.has(token.name) && !options[token.name]?.multiple) || token.value?.trim() === '') {
      throw new Error('Invalid option');
    }
    seen.add(token.name);
  }
  const task = positionals[0];
  const compareFile = values['compare-file'];
  const handoff = compareFile !== undefined ? 'compare' as const : values.section === '/handoff' && command === 'review' ? 'page' as const : undefined;
  if (handoff && (values.at !== undefined || values['values-file'] !== undefined || values.summary ||
      handoff === 'compare' && (compareFile !== '-' || values.section !== undefined || values.cursor !== undefined ||
        values['page-size'] !== undefined))) throw new Error('Invalid handoff arguments');
  const file = values['config-file'] ?? values['goal-file'] ?? values.file ?? values['values-file']
    ?? values['request-file'] ?? values['question-file'] ?? compareFile;
  const requestFile = values['request-file'] as string | undefined;
  // The command line reads a named file itself. An installed host passes the content along.
  const readable = requestFile === '-' || entry !== 'managed' && !!requestFile;
  if (command === 'organize' && !readable || command === 'prepare' && requestFile !== undefined && !readable) throw new Error('Expected one organize request');
  const knowledge = values.knowledge as string | undefined;
  const ref = values.ref as string | undefined;
  if (command === 'ask' && (!file || requestFile && (requestFile !== '-' || values['question-file'] || knowledge || ref || values.target)
      || !!knowledge !== !!ref || knowledge && (values.workspace || values.target))) throw new Error('Invalid query target');
  const useCheck = command === 'try-read' && values.check === true;
  const evidence = values.evidence as string | undefined;
  const probe = values.probe as string | undefined;
  const useCheckPage = useCheck && typeof values.section === 'string' ? {
    section: values.section, cursor: values.cursor as string | undefined,
    pageSize: values['page-size'] === undefined ? undefined : Number(values['page-size']),
  } : undefined;
  if (command === 'try-read' && (!useCheck && (requestFile !== '-' || values.section) ||
      useCheck && requestFile !== undefined && requestFile !== '-' ||
      evidence !== undefined && (entry === 'managed' || !useCheck || requestFile !== undefined || useCheckPage) ||
      probe !== undefined && !validProbeSelection(evidence, probe) ||
      !useCheckPage && (values.cursor || values['page-size']) ||
      useCheckPage && !validUseCheckSection(useCheckPage.section))) {
    throw new Error('Invalid trial request or author check');
  }
  const recover = values.recover as string | undefined;
  const writeDraft = command === 'write' && values.draft === true ? { item: values.item as string | undefined,
    event: values.event as string | undefined, target: values.target as string | undefined } : undefined;
  const writeOutput = command === 'write' && ['summary', 'section', 'cursor', 'page-size', 'at'].some(name => seen.has(name)) ? {
    summary: values.summary === true, section: values.section as string | undefined, cursor: values.cursor as string | undefined,
    pageSize: values['page-size'] === undefined ? undefined : Number(values['page-size']), at: values.at as string | undefined,
  } : undefined;
  if (command === 'write') {
    if (Number(!!requestFile) + Number(!!recover) + Number(!!writeDraft) !== 1 || requestFile && !readable ||
        recover && !/^[\p{L}\p{N}_.-]+$/u.test(recover) || writeDraft && writeOutput && !writeOutput.section ||
        !writeDraft && (values.item || values.event || values.target)) {
      throw new Error('Expected a write request, exact receipt or draft scope');
    }
  }
  if (['init', 'build', 'submit'].includes(command) && typeof file !== 'string') {
    throw new Error('Missing input file');
  }
  if (['resume', 'read', 'submit', 'write', 'try-read', 'review', 'prepare'].includes(command) && !task) throw new Error('Missing task');
  const formalOnly = values['from-knowledge'] === true;
  const sources = formalOnly && command === 'build' ? [] : values.source as string[] | string | undefined;
  if (command === 'build' && !Array.isArray(sources)) throw new Error('Missing source');
  if (formalOnly && (values.source || values.previous)) throw new Error('A task over K alone takes neither sources nor a predecessor');
  if (values['feedback-file'] && (!values.previous || values['feedback-file'] === '-')) throw new Error('Invalid feedback');
  const item = values.item as string | undefined;
  const path = values.path as string | undefined;
  const lines = values.lines as string | undefined;
  const result = values.result as string | undefined;
  const revision = values.revision as string | undefined;
  const uses = values.uses as string | undefined;
  const find = values.find as string | undefined;
  const independent = values.independent === true;
  if (command === 'resume' && requestFile && (requestFile !== '-' || !independent || item || uses ||
      values.section || values.cursor || values['page-size'])) throw new Error('Invalid original material request');
  if (command === 'resume' && (values.section || values.cursor || values['page-size']) &&
      (typeof values.section !== 'string' || !(uses && values.section.startsWith('/query/') ||
        independent && values.section.startsWith('/material/')))) {
    throw new Error('A matching query or independent material section is required');
  }
  if (independent && command === 'resume' && uses) throw new Error('Independent reading must use the original scope');
  if (independent && command === 'read' && (!path || !sources)) throw new Error('Independent reading needs a source path');
  if (command === 'submit' && !item) throw new Error('Missing item');
  if (command === 'judge' && (!!task !== !!file || item && !task)) throw new Error('Invalid judgment');
  if (command === 'migrate' && (!values.from || !values['workspace-id'])) throw new Error('Missing workspace identity');
  if (command === 'read') {
    if (values.section || values.cursor || values['page-size']) {
      if (values.section !== '/next/evidence' || !item || independent || result || revision || evidence ||
          sources || path || lines || find) throw new Error('Invalid read evidence page');
    } else {
      const saved = result && revision && /^[1-9]\d*$/.test(revision) && Number.isSafeInteger(Number(revision))
        && !item && !evidence && !sources && !path && !lines;
      const fromEvidence = item && evidence && !sources && !path && !lines;
      const fromSource = item && sources && path && !evidence;
      if (saved && find || !saved && (result || revision || !(fromEvidence || fromSource))) throw new Error('Invalid read');
    }
  }
  return {
    command, workspace: values.workspace as string | undefined, task,
    file: typeof file === 'string' ? file : undefined, apply: values.apply === true,
    sources: Array.isArray(sources) ? [...new Set(sources)] : [],
    source: typeof sources === 'string' ? sources : undefined, item, evidence, path, lines, result, uses, find, independent,
    revision: command === 'read' && revision !== undefined ? Number(revision) : undefined, at: values.at as string | undefined,
    target: values.target as string | undefined, manifest: values.manifest as string | undefined,
    publishRevision: command === 'publish' || command === 'verify' ? revision : undefined,
    items: Array.isArray(values.item) ? [...new Set(values.item)] as string[] : [],
    preview: values.preview === true,
    migration: command === 'migrate' ? {
      from: values.from as string, identity: values['workspace-id'] as string, apply: values.apply === true,
      stopped: values.stopped === true, rollback: values.rollback === true,
    } : undefined,
    previous: values.previous as string | undefined, feedback: values['feedback-file'] as string | undefined,
    review: command === 'review' || command === 'resume' && (uses || independent) || command === 'read' && values.section
      ? { summary: values.summary === true, section: values.section as string | undefined,
      cursor: values.cursor as string | undefined, pageSize: values['page-size'] === undefined ? undefined : Number(values['page-size']) } : undefined,
    requestFile, ...(command === 'prepare' && values.summary === true && { summary: true }), useCheck, useCheckPage, ...(probe !== undefined && { probe }), recover, writeDraft,
    ...(writeOutput && { writeOutput }), knowledge, ref, handoff,
  };
}
