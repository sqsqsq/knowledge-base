import { digest, Problem } from '../../shared/values.mjs';
import { listed } from './authoring-observations.mjs';
import { proseFormat, type SourcePosition, type WriteIntent, type WriteOperation, type WriteRequest } from '../../ports/authoring.mjs';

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
  select: ['target', 'at', 'where', 'name', 'use', 'kind', 'stage', 'stageBasis', 'controls', 'scope', 'basis', 'prior', 'reason', 'text'],
  challenge: ['target', 'text', 'basis', 'when'],
  carry: ['target', 'text', 'basis', 'scope', 'reason', 'prior'],
  domain: ['target', 'to', 'kind', 'name', 'basis', 'text', 'domain'],
};
const domainFields = ['action', 'prior', 'space', 'axis', 'from', 'until', 'language', 'external', 'change', 'sources', 'destinations'];
const repeated = new Set(['basis', 'premise', 'when', 'effect', 'axis', 'other', 'unknown', 'stageBasis', 'where']);
const identifier = /^[\p{L}\p{N}_.-]+$/u;
const nonempty = (value: unknown): value is string => typeof value === 'string' && !!value.trim();

function invalid(message: string): never {
  throw new Problem('invalid_arguments', message);
}

function domainInput(id: string, value: unknown) {
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : invalid(id + ' 的 domain 须为对象');
  for (const [key, value] of Object.entries(input)) {
    if (!domainFields.includes(key)) invalid(id + ' 的字段未登记：domain-' + key);
    if (key === 'sources' || key === 'destinations') {
      const rows = Array.isArray(value) && value.length ? value : invalid(id + ' 的 ' + key + ' 须为非空列表');
      for (const row of key === 'sources' ? [{ members: rows }] : rows) {
        const { members, when, ...rest } = map(row);
        if (Object.keys(rest).length || ![members, when ?? ['-']].every(list => Array.isArray(list) && list.length && list.every(nonempty))) {
          invalid(id + (key === 'sources' ? ' 的旧引用请用 domain-source 逐条写' : ' 的去向请写 domain-to: 新成员，多个以、分隔，有条件时在后面加 when 字段 = 值'));
        }
      }
      continue;
    }
    const external = value as Record<string, unknown>;
    if (key === 'external' ? !value || typeof value !== 'object' || Object.keys(value).sort().join() !== 'key,namespace,period' ||
        !Object.values(external).every(nonempty) : !nonempty(value)) invalid(id + ' 的字段值无效：domain-' + key +
      (key === 'external' ? '，请依次写登记方、登记键和时期，以空格分隔' : ''));
  }
  if (input.action !== undefined && !['add', 'revise', 'withdraw'].includes(input.action as string)) invalid(id + ' 的 domain-action 只能是 add、revise 或 withdraw');
}

function map(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('需要一份编写请求');
  return value as Record<string, unknown>;
}

export function normalizeWriteRequest(value: unknown): WriteRequest {
  const request = map(value);
  if (Object.keys(request).some(key => !['format', 'request', 'at', 'mode', 'intents'].includes(key)) ||
      request.format !== undefined && request.format !== proseFormat ||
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
      if (key === 'domain') { domainInput(id, value); continue; }
      if (repeated.has(key) ? !Array.isArray(value) || !value.length || !value.every(nonempty) : !nonempty(value)) {
        invalid(id + ' 的字段值无效：' + key);
      }
    }
    if (nonempty(intent.group) && !identifier.test(intent.group)) invalid(id + ' 的组号无效');
    return intent as WriteIntent;
  });
  return { ...(request.format ? { format: proseFormat } : {}), request: request.request, at: request.at, mode: request.mode, intents };
}

const position = /^(?:source\(([^()]+)\)\/)?(.+?)#L(\d+)(?:-L?(\d+))?$/u;

/** `path#L3-L9`, optionally below `source(<id>)/`. Anything else is an ordinary reference. */
export function sourcePosition(value: string): SourcePosition | undefined {
  const [, source, path, from, to = from] = position.exec(value.trim()) ?? [];
  if (!path || !(Number(from) >= 1) || Number(to) < Number(from)) return;
  return { ...(source ? { source } : {}), path, lines: `${Number(from)}-${Number(to)}` };
}

const proseFields = ['format', 'request', 'at', 'mode', 'item', 'source', 'target', 'type', 'name', 'anchor', 'kind', 'scope', 'replace', 'reason'];
const basisLine = /^ {0,3}(?:[-*]\s+)?依据(?:[ \t]*[:：][ \t]*|[ \t]+)(.*(?:#L|:)\d.*?)\s*$/u;
const shortBasis = /^ {0,3}(?:[-*]\s+)?依据(?:[ \t]*[:：][ \t]*|[ \t]+)((?:basis|path)-[a-f0-9]{20})[ \t]*$/u;
/** Nothing but paths and line numbers after the word, yet not a citation this form can locate. */
const brokenBasis = /^ {0,3}(?:[-*]\s+)?依据[ \t:：]*(?:(?:\S+\.[A-Za-z]\w{0,9}(?:[#:]\S*)?|#?L?\d+(?:-L?\d+)?)[ \t、，,；;。]*)+$/u;
/** `用到 X` after the basis: this object uses X. `用于 X`: X uses this object. `参照 X`: X is only mentioned beside it. Before the basis every line is text. */
const usesLine = /^ {0,3}(?:[-*]\s+)?(用到|用于|参照)[ \t:：]+([^。；！？;!?]+?)[。；;]?\s*$/u;
const sectionLine = /^##\s+(.+?)(?:\s+#+)?\s*$/u;
const fenceLine = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})(.*)$/u;
const example = '依据 相对路径#L起-L止';

function basisOf(text: string, line: number, source?: string) {
  const found = [...text.matchAll(/(\S.*?(?:#L|:)\d+(?:-L?\d+)?)(?!\d)[ \t、，,；;。]*/gu)];
  if (found.map(([whole]) => whole).join('') !== text) invalid('第 ' + line + ' 行的依据无法定位，请写成：' + example);
  return found.map(([, value]) => {
    const at = sourcePosition(value!.replace(/:(?=\d+(?:-L?\d+)?$)/u, '#L'));
    if (!at) invalid('第 ' + line + ' 行的依据无法定位，请写成：' + example);
    const from = at.source ?? source;
    return (from ? 'source(' + from + ')/' : '') + at.path + '#L' + at.lines;
  });
}

/** One object, any number of sections. Every section states something and ends with where the original says so. */
export function parseProse(text: string): WriteRequest {
  const header: Record<string, string> = {};
  const sections: Section[] = [];
  let fence: { mark: string; line: number } | undefined;
  for (const [index, line] of text.replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
    const section = sections.at(-1);
    const title = fence ? undefined : sectionLine.exec(line)?.[1];
    if (title) { sections.push({ title, line: index + 1, body: [], basis: [], uses: [] }); continue; }
    if (!section) {
      if (!line.trim()) continue;
      const [, key = '', value = ''] = /^([a-z]+):[ \t]*(.*?)\s*$/u.exec(line) ?? [];
      if (!proseFields.includes(key)) invalid('第 ' + (index + 1) + ' 行应是头字段或二级标题。可用头字段：' + proseFields.join('、'));
      if (Object.hasOwn(header, key)) invalid('头字段只能写一次：' + key);
      if (value) header[key] = value;
      continue;
    }
    const [, mark, rest = ''] = fenceLine.exec(line) ?? [];
    const quoted = !!fence || !!mark;
    if (mark && !fence) fence = { mark, line: index + 1 };
    else if (mark && fence && mark.startsWith(fence.mark) && !rest.trim()) fence = undefined;
    const basis = quoted ? undefined : basisLine.exec(line)?.[1];
    const selected = quoted ? undefined : shortBasis.exec(line)?.[1];
    if (!basis && !selected && !quoted && brokenBasis.test(line)) invalid('第 ' + (index + 1) + ' 行的依据无法定位，请写成：' + example);
    const [, way, other] = !quoted && section.basis.length && usesLine.exec(line) || [];
    if (basis) section.basis.push(...basisOf(basis, index + 1, header.source));
    else if (selected) section.basis.push(selected);
    else if (other) section.uses.push({ name: other, by: way === '用于', rel: way === '参照' ? 'references' : 'uses' });
    else if (line.trim() && section.basis.length) {
      invalid('第 ' + (index + 1) + ' 行在依据之后又有正文。请另起一个二级标题，让每段正文与它的依据对应');
    } else section.body.push(line);
  }
  if (fence) invalid('第 ' + fence.line + ' 行打开的代码块没有闭合，其后的标题和依据都会被当作代码');
  if (header.format !== proseFormat) invalid('首行请写 format: ' + proseFormat);
  if (!sections.length) invalid('请至少写一段，以二级标题开始，末行写明依据，例如：' + example);
  for (const { title, line, body, basis, uses } of sections) {
    if (!body.some(row => row.trim()) && !uses.length) invalid('第 ' + line + ' 行的「' + title + '」没有正文');
    if (uses.length && openTitle.test(title)) invalid('第 ' + line + ' 行的「' + title + '」还是待核问题，不能登记对象关系。能够确认时请另写一段，否则去掉“用到”“用于”“参照”行');
    if (!basis.length && !openTitle.test(title)) invalid('第 ' + line + ' 行的「' + title + '」缺少依据行，例如：' + example);
  }
  const { target, type, name, anchor, kind, scope, replace, reason, item } = header;
  const created = type !== undefined || name !== undefined;
  const asked = sections.filter(section => openTitle.test(section.title));
  if (asked.length === sections.length && !target && !created && !replace) return prose(header, questions(asked, header));
  if ([target !== undefined, created, replace !== undefined].filter(Boolean).length !== 1 || created && (!type || !name) || replace && anchor) {
    invalid('头字段请三选一：target 指向已有对象，type 与 name 登记新对象，replace 指向要改写的一条');
  }
  if (replace && (sections.length - asked.length !== 1 || !reason)) invalid('replace 一次改写一条，并写明 reason');
  if (!replace && reason) invalid('reason 只用于 replace');
  if (replace && (scope || kind)) invalid('replace 只改正文和依据，沿用原条的 kind 与 scope，请去掉这两项。适用范围本身要改时，请撤回原条再另写');
  const shared = { group: 'prose', ...(item ? { item } : {}) };
  const used = new Set(['object']);
  const stated = sections.filter(section => !asked.includes(section));
  if (replace && stated.some(section => section.uses.length)) invalid('replace 只改这一条的正文和依据。对象间的用到、用于、参照请用 target 指向对象另写一段');
  const intents: WriteIntent[] = stated.filter(({ body }) => body.some(row => row.trim())).map(({ title, body, basis }) => {
    const base = title.replace(/[^\p{L}\p{N}_.-]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 60) || 'section';
    let id = base;
    for (let count = 2; used.has(id); count++) id = base + '-' + count;
    used.add(id);
    const text = body.join('\n').trim();
    return replace ? { id, op: 'replace', ...shared, target: replace, text, basis, reason } :
      { id, op: 'claim', ...shared, target: target && !anchor ? target : '@object', ...(kind ? { kind } : {}), scope: scope ?? title, text, basis };
  });
  if (created || anchor) intents.unshift({ id: 'object', op: 'object', ...shared, ...(target ? { target } : { type, name, ...(scope ? { scope } : {}) }),
    ...(anchor ? { anchor } : {}),
    basis: [...new Set(stated.flatMap(section => section.basis))] });
  // Each relation stands alone: an end that is not registered yet must not hold back the text.
  const self = created || anchor ? '@object' : target!;
  const uses = stated.flatMap(({ title, uses, basis }) => uses.map(use => ({ ...use, title, basis })));
  const links = uses.map(({ name, by, rel, title, basis }, index): WriteIntent => {
    let id = 'use-' + (index + 1);
    while (used.has(id)) id += '-';
    return { id, op: 'link', group: id, ...(item ? { item } : {}), target: by ? name : self, relation: rel, to: by ? self : name,
      // The heading names the occasion, as it does for the text. How the text is known says nothing about the relation,
      // except that a guess stays a guess.
      ...(kind === 'proposal' ? { kind } : {}), scope: scope ?? title, basis };
  });
  return prose(header, [...intents, ...questions(asked, header, shared), ...links]);
}

type Section = { title: string; line: number; body: string[]; basis: string[]; uses: { name: string; by: boolean; rel: string }[] };
const openTitle = /^待核(?:$|[\s:：（(、-])/u;

/** An unanswered question is kept with the task. It never becomes a statement. Beside statements it is kept only if they are. */
function questions(sections: Section[], { item }: Record<string, string>, shared: Pick<WriteIntent, 'group'> = {}): WriteIntent[] {
  return sections.map(({ title, body, basis }, index) => ({ id: 'open-' + (index + 1), op: 'carry', ...shared, ...(item ? { item } : {}),
    text: [title.replace(/^待核[\s:：、-]*/u, ''), body.join('\n').trim()].filter(Boolean).join('\n'), ...(basis.length ? { basis } : {}) }));
}

function prose(header: Record<string, string>, intents: WriteIntent[]) {
  const mode = header.mode ?? 'apply';
  if (!header.at) invalid('请在头字段 at 填写当前编写版本，即 review --summary 或上次写入回执给出的值');
  return normalizeWriteRequest({ format: proseFormat, at: header.at, mode, intents,
    request: header.request ?? 'prose-' + digest(JSON.stringify([header.at, mode, intents])).slice(0, 16) });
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
    if (!field) invalid('第 ' + (index + 1) + (line.startsWith('##') ? ' 行的标题须是“## 编号 操作”两个词，例如“## a1 claim”' : ' 行需要业务字段或意图标题'));
    const key = field[1] === 'stage-basis' ? 'stageBasis' : field[1]!;
    const value = field[2]!;
    if (fields !== header && key.startsWith('domain-')) {
      const domain = (fields.domain ??= {}) as Record<string, unknown>, name = key.slice(7);
      if (name === 'source' || name === 'to') {
        const [members = '', when, extra] = value.split(/\s+when\s+/u);
        if (extra !== undefined) invalid('一行 domain-to 只写一个 when，几个条件都要成立时用分号隔开');
        if (name === 'source') domain.sources = [...(domain.sources as string[] | undefined) ?? [], value.trim()];
        else domain.destinations = [...(domain.destinations as object[] | undefined) ?? [],
          { members: listed(members), ...(when === undefined ? {} : { when: when.split(/[;；]/).map(text => text.trim()).filter(Boolean) }) }];
        previous = key;
        continue;
      }
      if (Object.hasOwn(domain, name)) invalid('业务字段只能写一次：' + key);
      const [namespace, code, period, ...rest] = value.trim().split(/\s+/);
      domain[name] = name === 'external' && !rest.length ? { namespace, key: code, period } : value.trim();
    } else if (fields !== header && repeated.has(key)) fields[key] = [...(fields[key] as string[] | undefined) ?? [], value];
    else {
      if (Object.hasOwn(fields, key)) invalid('业务字段只能写一次：' + key);
      fields[key] = key === 'text' ? value : value.trim();
    }
    previous = key;
  }
  return normalizeWriteRequest({ ...header, intents });
}
