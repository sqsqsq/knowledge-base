import { parseArgs, type ParseArgsConfig } from 'node:util';

// The command table validates the public syntax even before an operation is available.
const commands = new Map([
  ['status', { slots: 1, options: [] }],
  ['doctor', { slots: 0, options: [] }],
  ['init', { slots: 0, options: ['config-file', 'apply'] }],
  ['ask', { slots: 0, options: ['knowledge', 'ref', 'question-file', 'request-file', 'target'] }],
  ['build', { slots: 0, options: ['source', 'goal-file', 'previous', 'feedback-file'] }],
  ['resume', { slots: 1, options: ['item', 'uses', 'independent'] }],
  ['read', { slots: 1, options: ['item', 'source', 'path', 'lines', 'evidence', 'result', 'revision', 'independent'] }],
  ['submit', { slots: 1, options: ['item', 'file'] }],
  ['review', { slots: 1, options: ['at', 'values-file'] }],
  ['prepare', { slots: 1, options: [] }],
  ['judge', { slots: 1, options: ['file', 'item'] }],
  ['publish', { slots: 0, options: ['revision', 'target', 'item', 'preview'] }],
  ['verify', { slots: 0, options: ['revision', 'manifest', 'target', 'item'] }],
  ['migrate', { slots: 0, options: ['from', 'workspace-id', 'stopped', 'apply', 'rollback'] }],
]);

export const workspaceCommands = Object.freeze([...commands.keys()]);

export function parseCommand(args: string[]) {
  const [command, ...rest] = args;
  const spec = command && commands.get(command);
  if (!spec) throw new Error('Unknown command');

  const options: ParseArgsConfig['options'] = {
    json: { type: 'boolean' },
    workspace: { type: 'string' },
  };
  for (const name of spec.options) {
    const flag = ['apply', 'preview', 'independent', 'stopped', 'rollback'].includes(name);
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
  const file = values['config-file'] ?? values['goal-file'] ?? values.file ?? values['values-file']
    ?? values['request-file'] ?? values['question-file'];
  const requestFile = values['request-file'] as string | undefined;
  const knowledge = values.knowledge as string | undefined;
  const ref = values.ref as string | undefined;
  if (command === 'ask' && (!file || requestFile && (requestFile !== '-' || values['question-file'] || knowledge || ref || values.target)
      || !!knowledge !== !!ref || knowledge && (values.workspace || values.target))) throw new Error('Invalid query target');
  if (['init', 'build', 'submit'].includes(command) && typeof file !== 'string') {
    throw new Error('Missing input file');
  }
  if (['resume', 'read', 'submit', 'review', 'prepare'].includes(command) && !task) throw new Error('Missing task');
  const sources = values.source as string[] | string | undefined;
  if (command === 'build' && !Array.isArray(sources)) throw new Error('Missing source');
  if (values['feedback-file'] && (!values.previous || values['feedback-file'] === '-')) throw new Error('Invalid feedback');
  const item = values.item as string | undefined;
  const evidence = values.evidence as string | undefined;
  const path = values.path as string | undefined;
  const lines = values.lines as string | undefined;
  const result = values.result as string | undefined;
  const revision = values.revision as string | undefined;
  const uses = values.uses as string | undefined;
  const independent = values.independent === true;
  if (independent && command === 'resume' && (item || uses)) throw new Error('Independent reading must use the original scope');
  if (independent && command === 'read' && (!path || !sources)) throw new Error('Independent reading needs a source path');
  if (command === 'submit' && !item) throw new Error('Missing item');
  if (command === 'judge' && (!!task !== !!file || item && !task)) throw new Error('Invalid judgment');
  if (command === 'migrate' && (!values.from || !values['workspace-id'])) throw new Error('Missing workspace identity');
  if (command === 'read') {
    const saved = result && revision && /^[1-9]\d*$/.test(revision) && Number.isSafeInteger(Number(revision))
      && !item && !evidence && !sources && !path && !lines;
    const fromEvidence = item && evidence && !sources && !path && !lines;
    const fromSource = item && sources && path && !evidence;
    if (!saved && (result || revision || !(fromEvidence || fromSource))) throw new Error('Invalid read');
  }
  return {
    command, workspace: values.workspace as string | undefined, task,
    file: typeof file === 'string' ? file : undefined, apply: values.apply === true,
    sources: Array.isArray(sources) ? [...new Set(sources)] : [],
    source: typeof sources === 'string' ? sources : undefined, item, evidence, path, lines, result, uses, independent,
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
    requestFile, knowledge, ref,
  };
}
