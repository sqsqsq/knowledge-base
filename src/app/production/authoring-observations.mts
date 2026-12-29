import type { WriteIntent, WriteReference, WriteStatus } from '../../ports/authoring.mjs';
import type { Condition } from '../../knowledge/records.mjs';
import type { Effect, Scalar } from '../../knowledge/model/semantics.mjs';
import { normalizeEffect, object, scalar, sortScalars } from '../../knowledge/model/semantics.mjs';
import type { Values } from '../../knowledge/reconstruction/rules.mjs';
import { asList, domain } from '../../knowledge/grid.mjs';

export class WriteIssue extends Error {
  choices?: WriteReference[];
  constructor(readonly status: WriteStatus, message: string) {
    super(message);
  }
}

export function required(value: string | undefined, name: string) {
  if (!value?.trim()) throw new WriteIssue('ambiguous', '请指定' + name);
  return value;
}

const words = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
export const listed = (value: string) => [...new Set(value.split(/[,，、]/).map(item => item.trim()).filter(Boolean))];

function comparison(text: string) {
  const match = /^\s*([^!=<>≤≥≠＜＞＝！≦≧≈≡]+?)\s*(!=|=)\s*(.+?)\s*$/u.exec(text);
  const field = match?.[1]?.trim();
  if (!match || !field || /&(?:lt|gt);$/i.test(field) || /^[!=]/.test(match[3]!)) {
    throw new WriteIssue('unsupported', '比较语法仅支持“业务字段 = 值”和“业务字段 != 值”。请用 note 保留原话，或从独立原位核实可枚举取值后再登记：' + text);
  }
  return { field, symbol: match[2]!, value: match[3]! };
}

export function explicitScalar(text: string): Scalar | undefined {
  if (!text.startsWith('json:')) return;
  let value: unknown;
  try { value = JSON.parse(text.slice(5)); }
  catch { throw new WriteIssue('unsupported', 'json: 后需要一个 JSON 字符串、数字或布尔值。'); }
  if (!scalar(value)) throw new WriteIssue('unsupported', 'json: 后需要一个非空 JSON 字符串、有限数字或布尔值。');
  return value;
}

export function conditionText(value: Scalar) {
  return typeof value === 'string' && !/^(?:json:|true$|false$|[-+]?\d)/.test(value) ? value : 'json:' + JSON.stringify(value);
}

function selectScalar(field: string, written: string, available: readonly Scalar[]) {
  const explicit = explicitScalar(written);
  const matches = available.filter(value => explicit === undefined ? String(value) === written : value === explicit);
  if (matches.length > 1) throw new WriteIssue('ambiguous', '“' + field + '”的“' + written + '”存在同形的不同类型，请写明 ' +
    matches.map(conditionText).join(' 或 ') + '。');
  return matches[0];
}

export function axes(intent: WriteIntent, sources: string[]) {
  const result: Record<string, Condition> = Object.create(null);
  const unrecognized: string[] = [];
  const { records, prose } = passages(sources);
  for (const text of intent.axis ?? []) {
    const { field, value, symbol } = comparison(text);
    const written = listed(value);
    if (symbol !== '=' || !written.length || result[field]) throw new WriteIssue('ambiguous', '请逐项登记唯一的条件值域');
    const observed = [...new Set(records.map(row => row[field]).filter(scalar))];
    const named: Scalar[] = [];
    const missing: string[] = [];
    for (const token of written) {
      const explicit = explicitScalar(token);
      const spelling = String(explicit ?? token);
      const sourceValues = observed.filter(value => String(value) === spelling);
      const textSupported = prose.some(source => literal(source, spelling)) ||
        (!sourceValues.length && explicit === undefined && sources.some(source => literal(source, spelling)));
      const found = selectScalar(field, token, [...new Set([...sourceValues, ...textSupported ? [spelling] : []])]);
      if (found === undefined) missing.push(token);
      else if (!named.includes(found)) named.push(found);
    }
    if (missing.length) unrecognized.push('“' + field + '”的 ' + missing.map(value => '“' + value + '”').join('、'));
    result[field] = { named };
  }
  if (unrecognized.length) throw new WriteIssue('needs_evidence', '所引原位未识别到列值 ' + unrecognized.join('，') +
    '。请沿用有据的原值，或补能核实这些业务取值的定义或独立观察。待核范围可用 unknown 保留。');
  for (const [texts, member] of [[intent.other, 'rest'], [intent.unknown, 'unseen']] as const) {
    for (const text of texts ?? []) {
      const { field, value, symbol } = comparison(text);
      const axis = result[field];
      if (symbol !== '=' || !axis || axis.named.some(item => String(item) === value) || axis[member]) {
        throw new WriteIssue('ambiguous', '请在原有轴上登记不同的兜底或未核情况');
      }
      if (member === 'rest') {
        if (!sources.some(source => /\belse\b|否则|其余|其他情况|其他方式|其它/.test(source) || literal(source, value))) {
          throw new WriteIssue('needs_evidence', '未取得“' + field + '”的兜底依据');
        }
        axis.rest = value;
      } else axis.unseen = [value];
    }
  }
  return result;
}

export function conditions(expressions: readonly string[] | undefined, axes: Record<string, Condition>) {
  const result: Values = Object.create(null);
  for (const text of expressions ?? []) {
    const { field, value, symbol } = comparison(text);
    const axis = axes[field];
    if (!axis) throw new WriteIssue('needs_evidence', '原位清点未登记“' + field + '”');
    const values = domain(axis);
    const selected = selectScalar(field, value, values);
    if (selected === undefined) throw new WriteIssue('needs_evidence', '清点未登记“' + field + ' = ' + value + '”');
    if (symbol === '!=' && (axis.unseen?.length || values.length < 2)) {
      throw new WriteIssue('needs_evidence', '值域尚不足以核对“' + text + '”的其余情况');
    }
    const satisfying = symbol === '=' ? [selected] : values.filter(option => option !== selected);
    const previous = result[field];
    const possible = previous === undefined ? satisfying : asList(previous).filter(value => satisfying.includes(value));
    if (!possible.length) throw new WriteIssue('contradiction', '同一分支的条件互斥：' + text);
    result[field] = possible.length === 1 ? possible[0]! : sortScalars(possible);
  }
  return result;
}

export function outcome(expressions: readonly string[] | undefined): Effect {
  const result: Effect = Object.create(null);
  for (const text of expressions ?? []) {
    const { field, symbol, value } = comparison(text);
    if (symbol !== '=') throw new WriteIssue('unsupported', '业务结果需要明确赋值：' + text);
    const slot = /^(?:状态|写入状态|state)$|[\p{L}\p{N}]状态$/u.test(field) ? 'state' :
      /^(?:返回|returns)$/.test(field) ? 'returns' : /^(?:发送|追加请求|发出|sends)$/.test(field) ? 'sends' : field;
    if (slot === 'sends') result.sends = [...result.sends ?? [], ...listed(value)];
    else {
      if (Object.hasOwn(result, slot) && result[slot] !== value) {
        throw new WriteIssue('contradiction', '同一结果槽有不同值：' + field);
      }
      result[slot] = value;
    }
  }
  if (!normalizeEffect(result)) throw new WriteIssue('unsupported', '请给出可复核的业务结果和结果值');
  return result;
}

export function literal(source: string, text: string) {
  const english = text.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ');
  if (/^[a-z\d_][a-z\d_.-]*(?: [a-z\d_][a-z\d_.-]*)*$/.test(english)) {
    const passage = source.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
    const part = (index: number, direction: number) => /[a-z\d_]/.test(passage[index] ?? '') ||
      /[.-]/.test(passage[index] ?? '') && /[a-z\d_]/.test(passage[index + direction] ?? '');
    let at = passage.indexOf(english);
    while (at !== -1) {
      if (!part(at - 1, -1) && !part(at + english.length, 1)) return true;
      at = passage.indexOf(english, at + english.length);
    }
    return false;
  }
  const target = words(text);
  if (!target) return false;
  const passage = words(source);
  if (passage.includes(target)) return true;
  if (!/^仅.+/.test(target)) return false;
  return [...passage.matchAll(/仅/g)].some(match => {
    const start = match.index + 1;
    const next = passage.indexOf(target.slice(1), start);
    return next >= start && next <= start + 8;
  });
}

const initialFields = ['initialState', 'beforeState', '初态', '原状态'];
const returnFields = ['returns', 'result', '返回'];
const finalFields = ['afterState', 'nextState', 'finalState', 'state', '终态'];
const sendFields = ['sends', 'outbox', '发送'];

function role(row: Record<string, unknown>, candidates: string[]) {
  const names = candidates.filter(key => Object.hasOwn(row, key));
  return names.length === 1 ? row[names[0]!] : undefined;
}

function structured(text: string): Record<string, unknown> | undefined {
  if (!text.trimStart().startsWith('{')) return;
  try {
    const value: unknown = JSON.parse(text);
    return object(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function passages(sources: string[]) {
  const lines = sources.flatMap(source => source.split(/\r?\n/));
  return { records: lines.map(structured).filter(row => row !== undefined),
    prose: lines.filter(line => !line.trimStart().startsWith('{')).flatMap(line => line.split(/[。；;!?！？]+/)) };
}

function structuredExit(row: Record<string, unknown>, conditions: [string, Scalar][], initial: string | undefined,
    stateDomain: string[], effect: Effect) {
  if (!conditions.every(([field, value]) => row[field] === value)) return false;
  if (initial !== undefined && role(row, initialFields) !== initial) return false;
  return Object.entries(effect).every(([slot, expected]) => {
    if (slot === 'returns') return role(row, returnFields) === expected;
    if (slot === 'sends') {
      const messages = role(row, sendFields);
      return Array.isArray(messages) && JSON.stringify(messages.map(value => object(value) ? value.type : value)) === JSON.stringify(expected);
    }
    if (slot === 'state') {
      if (finalFields.some(field => Object.hasOwn(row, field))) return role(row, finalFields) === expected;
      // Execution records may report resulting values by item. Scalar input and return fields are not state writes.
      const values = Object.values(row).flatMap(value => object(value) ?
        Object.values(value).filter(value => typeof value === 'string' && stateDomain.includes(value)) : []);
      return values.length === 1 && values[0] === expected;
    }
    return Object.hasOwn(row, slot) && row[slot] === expected;
  });
}

function proseStates(sentence: string, stateDomain: string[]) {
  const cues = [...sentence.matchAll(/(?<initial>原状态|初态|初始状态|起初|先(?:处于|保持|为)|[从由](?=[^，,。]{1,32}(?:成为|变为|转为|改为))|处于(?=[^，,。]{1,24}时)|前(?!端|台|述|部)[^，,。]{0,12}?(?:处于|保持|是|为)|\bfrom\b(?=[^,]{1,32}\bto\b)|\b(?:before|initially|initial\s+state|starts?\s+(?:at|in)|prior\s+to)\b)|(?<result>终态|结果状态|后(?:成为|变为|转为|改为|进入|是|为)|随后|成为|变为|转为|改为|进入|写入|置为|更新为|\b(?:after|then|becomes?|moves?\s+(?:to|into)|transitions?\s+(?:to|into)|final\s+state|to)\b)/giu)];
  const observed = { initial: [] as string[], result: [] as string[] };
  for (const [index, cue] of cues.entries()) {
    if (cue[0].toLowerCase() === 'to' && cues[index - 1]?.[0].toLowerCase() !== 'from') continue;
    const next = cues[index + 1]?.index ?? sentence.length;
    const statement = sentence.slice(cue.index + cue[0].length, next).split(/[，,]/)[0]!;
    if (/不(?:是|为|再|会|能|得)|未(?:处于|变为)|\b(?:not|cannot)\b/iu.test(cue[0] + statement)) continue;
    const values = stateDomain.filter(value => literal(statement, value));
    if (values.length === 1) observed[cue.groups?.initial ? 'initial' : 'result'].push(values[0]!);
  }
  return observed;
}

// The author's interpretation remains an observation. Check that the operands refer to the same occurrence.
export function exitEvidenceGap(sources: string[], when: Values, effect: Effect, axes: Record<string, Condition>,
    exitState?: string[], stateDomain: string[] = []) {
  const { records, prose } = passages(sources);
  const sentences = prose.flatMap(sentence => {
    const different = Object.entries(when).some(([name, values]) => domain(axes[name]!).some(value =>
      typeof value === 'string' && !asList(values).includes(value) && literal(sentence, value)));
    return different ? sentence.split(/[，,]+/).filter(part => !Object.entries(when).some(([name, values]) =>
      domain(axes[name]!).some(value => typeof value === 'string' && !asList(values).includes(value) && literal(part, value)))) : [sentence];
  });
  if (Object.values(when).reduce<number>((size, values) => size * asList(values).length, exitState?.length ?? 1) > 4096) {
    return '此出口的输入组合超出当前核验范围。请按各个已经明确的原位提交可核范围，或先保存有据说明。';
  }
  const choices = Object.entries(when).reduce<[string, Scalar][][]>((points, [field, values]) =>
    points.flatMap(point => asList(values).map((value): [string, Scalar][] => [...point, [field, value]])), [[]]);
  function resultLabel(sentence: string, field: string) {
    const phrase = [...field];
    // Business labels may describe an observable aspect of the exact source wording.
    return literal(sentence, field) || phrase.length >= 4 && literal(sentence, phrase.slice(0, Math.ceil(phrase.length / 2)).join(''));
  }
  function passageConfirms(sentence: string, choice: [string, Scalar][], initial: string | undefined, known = stateDomain) {
    if (choice.some(([, value]) => typeof value !== 'string' || !literal(sentence, value))) return false;
    const observed = initial !== undefined || effect.state !== undefined ? proseStates(sentence, known) : undefined;
    if (initial !== undefined && (observed?.initial.length !== 1 || observed.initial[0] !== initial)) return false;
    return Object.entries(effect).every(([slot, value]) => {
      if (slot === 'state') return observed?.result.length === 1 && observed.result[0] === value;
      if (slot === 'sends') return (value as string[]).every(value => literal(sentence, value));
      if (typeof value !== 'string' || !literal(sentence, value)) return false;
      return slot === 'returns' || resultLabel(sentence, slot);
    });
  }
  for (const choice of choices) for (const initial of exitState ?? [undefined]) {
    if (records.some(row => structuredExit(row, choice, initial, stateDomain, effect)) ||
        sentences.some(sentence => passageConfirms(sentence, choice, initial))) continue;
    const typed = records.find(row => choice.every(([field, value]) => scalar(row[field]) && String(row[field]) === String(value)) &&
      structuredExit(row, choice.map(([field]) => [field, row[field] as Scalar]), initial, stateDomain, effect));
    if (typed) return '所引出口的条件类型与清点不同。请按原位校正值域后再写分支：' + choice.filter(([field, value]) => typed[field] !== value)
      .map(([field]) => field + ' = ' + conditionText(typed[field] as Scalar)).join('、');
    const inputs = choice.map(([field, value]) => ({ label: '条件“' + field + ' = ' + conditionText(value) + '”', value: String(value) }));
    if (initial !== undefined) inputs.push({ label: '原状态“' + initial + '”', value: initial });
    const effects = Object.entries(effect).flatMap(([slot, value]) => {
      const field = slot === 'returns' ? '返回' : slot === 'sends' ? '发送' : slot === 'state' ? '状态' : slot;
      return (Array.isArray(value) ? value : [value]).map(value => ({ label: '效果“' + field + ' = ' + String(value) + '”', value: String(value) }));
    });
    const terms = [...inputs, ...effects];
    const missing = terms.filter(({ value }) => !sources.some(source => literal(source, value)));
    if (missing.length) return '所引片段未识别到 ' + missing.map(({ label }) => label).join('、') +
      ' 的字面值。请回读原值，或补支持该业务表达的定义或独立观察。解释可先写成有依据的 claim。';
    const labels = Object.keys(effect).filter(slot => !['returns', 'sends', 'state'].includes(slot) &&
      !records.some(row => Object.hasOwn(row, slot)) && !prose.some(sentence => resultLabel(sentence, slot)));
    if (labels.length) return '所引片段未识别到结果字段' + labels.map(label => '“' + label + '”').join('、') +
      '。请沿用同一出口原文中的结果名称，或补该出口记录此字段与结果的依据。';
    const state = effect.state;
    if (state !== undefined && !stateDomain.includes(state) &&
        sentences.some(sentence => passageConfirms(sentence, choice, initial, [...stateDomain, state]))) {
      return '所引原文显示结果状态“' + state + '”，当前状态清点还未登记该值。请依据该原位用 inventory 的 state 清点补登，再核对出口。';
    }
    return '所引片段分别可见这些字面值，但当前核验无法在同一出口按角色关联 ' + terms.map(({ label }) => label).join('、') +
      '。请回读同一分支的条件与后果，或提供记录同次输入和结果的独立观察。解释可先写成有依据的 claim。';
  }
}
