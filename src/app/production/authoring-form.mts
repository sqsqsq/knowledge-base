import { Problem } from '../../shared/values.mjs';
import type { WriteIntent, WriteOperation, WriteRequest } from '../../ports/authoring.mjs';

const common = ['group', 'item'];
const operations: Record<WriteOperation, string[]> = {
  object: ['name', 'type', 'basis', 'target', 'scope', 'anchor'],
  claim: ['target', 'kind', 'scope', 'text', 'basis'],
  note: ['target', 'text', 'basis'],
  link: ['target', 'relation', 'to', 'basis', 'scope', 'premise', 'text', 'kind'],
  field: ['target', 'name', 'value', 'basis', 'scope', 'unit', 'kind'],
  inventory: ['entry', 'target', 'scope', 'basis', 'event', 'axis', 'other', 'unknown', 'values', 'state',
    'reason', 'when', 'effect', 'name', 'version', 'way'],
  rule: ['target', 'use', 'name', 'kind', 'scope', 'event', 'exit', 'state', 'when', 'effect', 'basis',
    'stage', 'stageBasis', 'premise', 'reason', 'text'],
  rename: ['target', 'name', 'basis'],
  replace: ['target', 'text', 'value', 'unit', 'to', 'relation', 'basis', 'when', 'effect', 'stage', 'stageBasis',
    'state', 'exit', 'reason'],
  withdraw: ['target', 'reason', 'basis'],
  select: ['target', 'at', 'where', 'name', 'use', 'kind', 'stage', 'stageBasis'],
  challenge: ['target', 'text', 'basis', 'when'],
};
const repeated = new Set(['basis', 'premise', 'when', 'effect', 'axis', 'other', 'unknown', 'stageBasis', 'where']);
const identifier = /^[\p{L}\p{N}_.-]+$/u;
const nonempty = (value: unknown): value is string => typeof value === 'string' && !!value.trim();

function invalid(message: string): never {
  throw new Problem('invalid_arguments', message);
}

function map(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('需要一份编写请求');
  return value as Record<string, unknown>;
}

export function normalizeWriteRequest(value: unknown): WriteRequest {
  const request = map(value);
  if (Object.keys(request).some(key => !['request', 'at', 'mode', 'intents'].includes(key)) ||
      !nonempty(request.request) || !identifier.test(request.request) || !nonempty(request.at) ||
      request.mode !== 'apply' && request.mode !== 'preview' || !Array.isArray(request.intents) || !request.intents.length) {
    invalid('请提供 request、at、mode 和至少一个编写意图');
  }
  const ids = new Set<string>();
  const intents = request.intents.map(value => {
    const intent = map(value);
    const { id, op } = intent;
    if (!nonempty(id) || !identifier.test(id) || ids.has(id) || !nonempty(op) || !Object.hasOwn(operations, op)) {
      invalid('意图号重复、无效或操作未登记');
    }
    ids.add(id);
    const accepted = [...common, ...operations[op as WriteOperation]];
    for (const [key, value] of Object.entries(intent)) {
      if (key === 'id' || key === 'op' || value === undefined) continue;
      if (!accepted.includes(key)) invalid(id + ' 的字段未登记：' + key);
      if (repeated.has(key) ? !Array.isArray(value) || !value.length || !value.every(nonempty) : !nonempty(value)) {
        invalid(id + ' 的字段值无效：' + key);
      }
    }
    if (nonempty(intent.group) && !identifier.test(intent.group)) invalid(id + ' 的组号无效');
    return intent as WriteIntent;
  });
  return { request: request.request, at: request.at, mode: request.mode, intents };
}

export function parseWriteForm(text: string): WriteRequest {
  const header: Record<string, unknown> = {};
  const intents: Record<string, unknown>[] = [];
  let fields = header;
  let previous = '';
  for (const [index, line] of text.replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const section = /^##\s+(\S+)\s+(\S+)\s*$/.exec(line);
    if (section) {
      fields = { id: section[1], op: section[2] };
      intents.push(fields);
      previous = '';
      continue;
    }
    const field = /^([a-z][a-z-]*):[ \t]?(.*)$/i.exec(line);
    if (!field && previous === 'text' && /^[ \t]/.test(line)) {
      fields.text += '\n' + line.slice(1);
      continue;
    }
    if (!field) invalid('第 ' + (index + 1) + ' 行需要业务字段或意图标题');
    const key = field[1] === 'stage-basis' ? 'stageBasis' : field[1]!;
    const value = field[2]!;
    if (fields !== header && repeated.has(key)) fields[key] = [...(fields[key] as string[] | undefined) ?? [], value];
    else {
      if (Object.hasOwn(fields, key)) invalid('业务字段只能写一次：' + key);
      fields[key] = key === 'text' ? value : value.trim();
    }
    previous = key;
  }
  return normalizeWriteRequest({ ...header, intents });
}
