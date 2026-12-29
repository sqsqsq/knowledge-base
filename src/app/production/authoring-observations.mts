import type { WriteIntent, WriteReference, WriteStatus } from '../../ports/authoring.mjs';
import type { Condition, NumericRange } from '../../knowledge/records.mjs';
import type { Effect, Scalar } from '../../knowledge/model/semantics.mjs';
import { all, normalizeEffect, object, scalar, sortScalars } from '../../knowledge/model/semantics.mjs';
import { agreesWithAxes, comparisons, complements, rangePredicate, splitConditions, symbols, validRange,
  type Boundary, type NumericCondition } from '../../knowledge/model/numeric-conditions.mjs';
import { intersect } from '../../knowledge/judgment/conditions.mjs';
import type { Scan } from '../../knowledge/reconstruction/inventory.mjs';
import type { EvidenceLocation } from '../../knowledge/reconstruction/model.mjs';
import { canonical } from '../../shared/values.mjs';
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
    throw new WriteIssue('unsupported', '比较语法仅支持“业务字段 = 值”和“业务字段 != 值”。数量条件请写明确的比较、有限数字和单位。请用 note 保留原话，或从独立原位核实可枚举取值后再登记：' + text);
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

const decimal = '[-+]?(?:[0-9]+(?:\\.[0-9]+)?|\\.[0-9]+)(?:[eE][-+]?[0-9]+)?';
const rangeDeclaration = new RegExp('^number\\s+([^\\s|,\\[\\]]+)(?:\\s*\\[\\s*(' + decimal + '|\\*)\\s*,\\s*(' +
  decimal + '|\\*)\\s*\\])?\\s*\\|\\s*([^|]+?)\\s*\\|\\s*(unrounded|不舍入)$', 'iu');
const numericExpression = new RegExp('^([^!=<>]+?)\\s*(<=|>=|<|>)\\s*(' + decimal + ')\\s+([^\\s|,;]+)$', 'iu');

function decimalNumber(text: string) {
  function plain(raw: string) {
    const [mantissa, power] = raw.toLowerCase().split('e');
    const [whole = '', fraction = ''] = mantissa!.replace(/^[-+]/u, '').split('.');
    const digits = (whole + fraction).replace(/^0+/u, '');
    const significant = digits.replace(/0+$/u, '');
    return significant ? (raw.startsWith('-') ? '-' : '') + significant + 'e' +
      ((power === undefined ? 0 : Number(power)) - fraction.length + digits.length - significant.length) : '0';
  }
  const value = Number(text);
  return Number.isFinite(value) && plain(text) === plain(String(value)) ? value : NaN;
}

function declaredRange(field: string, value: string, sources: string[]): NumericRange | undefined {
  if (!/^number\s/i.test(value)) return;
  const parts = rangeDeclaration.exec(value);
  if (!parts) throw new WriteIssue('needs_evidence', '数量值域须写明单位、起算口径和不舍入约定');
  const [, unit, lower, upper, basis] = parts;
  const range = { unit: unit!, basis: basis!.trim(), precision: 'unrounded' as const,
    min: lower && lower !== '*' ? decimalNumber(lower) : undefined,
    max: upper && upper !== '*' ? decimalNumber(upper) : undefined };
  if (!validRange(range)) throw new WriteIssue('contradiction', '数值域的上下界无效');
  const spelling = (text: string) => text.normalize('NFKC').replace(/\s+/gu, '');
  const declaration = spelling(field + '=' + value);
  if (!sources.some(source => source.split(/\r?\n/).some(line =>
      spelling(line.replace(/^\s*(?:\/\/|#|[-*]\s)\s*/u, '').replace(/[。.]\s*$/u, '')) === declaration))) {
    throw new WriteIssue('needs_evidence', '所引原位未明确登记“' + field + '”的单位、数值范围、起算口径和精度');
  }
  return range;
}

export function axes(intent: WriteIntent, sources: string[]) {
  const result: Record<string, Condition> = Object.create(null);
  const unrecognized: string[] = [];
  const { records, prose } = passages(sources);
  for (const text of intent.axis ?? []) {
    const { field, value, symbol } = comparison(text);
    const written = listed(value);
    if (symbol !== '=' || !written.length || result[field]) throw new WriteIssue('ambiguous', '请逐项登记唯一的条件值域');
    const range = declaredRange(field, value, sources);
    if (range) {
      if (Object.values(result).some(axis => axis.range)) throw new WriteIssue('unsupported', '同一动作只支持一个数量字段');
      result[field] = { named: [], range };
      continue;
    }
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
      if (symbol !== '=' || !axis || axis.range || axis.named.some(item => String(item) === value) || axis[member]) {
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

export function conditions(expressions: readonly string[] | undefined, axes: Record<string, Condition>, mode: 'rule' | 'filter' = 'rule') {
  const result: Record<string, Scalar | Scalar[]> = Object.create(null);
  const bounds: { field: string; boundary: Boundary }[] = [];
  for (const text of expressions ?? []) {
    const normalized = text.normalize('NFKC').replace(/≤/g, '<=').replace(/≥/g, '>=').trim();
    const typed = numericExpression.exec(normalized);
    if (typed) {
      const [, label, symbol, raw, unit] = typed;
      const field = label!.trim();
      const range = axes[field]?.range;
      const value = decimalNumber(raw!);
      if (!range || range.unit !== unit || !Number.isFinite(value)) {
        throw new WriteIssue('needs_evidence', '数量字段、单位和数值精度须与有据清点一致：' + text);
      }
      bounds.push({ field, boundary: { op: symbols[symbol as keyof typeof symbols], value, unit: unit! } });
      continue;
    }
    const { field, value, symbol } = comparison(text);
    const axis = axes[field];
    if (!axis || axis.range) throw new WriteIssue('needs_evidence', '原位清点未登记“' + field + '”的列举条件');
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
  const ordered = [...new Map(bounds.map(row => [canonical(row), row])).values()]
    .sort((a, b) => a.boundary.value - b.boundary.value || a.boundary.op.localeCompare(b.boundary.op));
  const numeric = ordered.map(row => ({ [row.field]: row.boundary }));
  const when = { ...result, ...(numeric.length > 1 ? { all: numeric } : numeric[0]) };
  const checked = splitConditions(when);
  if (!checked || (mode === 'rule' || checked.numeric) && !agreesWithAxes(checked, axes)) {
    throw new WriteIssue('needs_evidence', '请写明同一数量字段的适用边界和单位');
  }
  if (checked.numeric) {
    const range = rangePredicate(checked.numeric.field, axes[checked.numeric.field]!.range!);
    if (intersect(all(when, range)).state !== 'yes') throw new WriteIssue('contradiction', '数量条件在已核值域内互斥或不可达');
  }
  return when;
}

export function describeConditions(when: Values) {
  const parts = splitConditions(when);
  if (!parts) return [];
  return [...Object.entries(parts.enums).map(([field, value]) => field + ' = ' + asList(value).map(conditionText).join('、')),
    ...parts.numeric?.bounds.map(bound => parts.numeric!.field + ' ' + comparisons[bound.op] + ' ' + bound.value + ' ' + bound.unit) ?? []];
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
    exitState?: string[], stateDomain: string[] = [], code?: { scan?: Scan; refs: EvidenceLocation[] }) {
  const fields = splitConditions(when);
  if (!fields) return '出口条件超出可核的单字段比较范围';
  const numeric = fields.numeric;
  if (numeric && code?.refs.some(row => /\.(?:[cm]?[jt]sx?|py)$/iu.test(row.path))) {
    return matchesNumericExit(code, fields.enums, numeric, effect, exitState) ? undefined :
      '所引代码未完整核实同一出口的数值守卫、结果和原始输入。请补守卫及返回原位，或保存有据说明。';
  }
  const { records, prose } = passages(sources);
  const selected = numeric ? prose.filter(sentence => {
    const returned = proseRangeReturn(sentence, numeric);
    return returned !== undefined && (effect.returns === undefined || returned === effect.returns);
  }) : prose;
  if (numeric && !selected.length) {
    return '所引原文未在同一句核实数值守卫、单位和明确的返回值。请补返回原位，或先保存有据说明。';
  }
  const enumValues = fields.enums;
  const sentences = selected.flatMap(sentence => {
    const different = Object.entries(enumValues).some(([name, values]) => domain(axes[name]!).some(value =>
      typeof value === 'string' && !asList(values).includes(value) && literal(sentence, value)));
    return different ? sentence.split(/[，,]+/).filter(part => !Object.entries(enumValues).some(([name, values]) =>
      domain(axes[name]!).some(value => typeof value === 'string' && !asList(values).includes(value) && literal(part, value)))) : [sentence];
  });
  if (Object.values(enumValues).reduce<number>((size, values) => size * asList(values).length, exitState?.length ?? 1) > 4096) {
    return '此出口的输入组合超出当前核验范围。请按各个已经明确的原位提交可核范围，或先保存有据说明。';
  }
  const choices = Object.entries(enumValues).reduce<[string, Scalar][][]>((points, [field, values]) =>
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
      if (slot === 'returns' && numeric) return proseRangeReturn(sentence, numeric) === value;
      if (typeof value !== 'string' || !literal(sentence, value)) return false;
      return slot === 'returns' || resultLabel(sentence, slot);
    });
  }
  for (const choice of choices) for (const initial of exitState ?? [undefined]) {
    if (!numeric && records.some(row => structuredExit(row, choice, initial, stateDomain, effect)) ||
        sentences.some(sentence => passageConfirms(sentence, choice, initial))) continue;
    const typed = !numeric && records.find(row => choice.every(([field, value]) => scalar(row[field]) && String(row[field]) === String(value)) &&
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

function proseRangeReturn(sentence: string, numeric: NumericCondition) {
  const roles = [...sentence.matchAll(/返回|\breturns?\b/giu)];
  if (roles.length !== 1 || /\b(?:or|unless|except|not)\b|或者|除非|例外|否则|并非/iu.test(sentence)) return;
  const role = roles[0]!;
  const written = sentence.slice(0, role.index).normalize('NFKC').replace(/≤/g, '<=').replace(/≥/g, '>=');
  const field = numeric.field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const expression = new RegExp('(?<![\\p{L}\\p{N}_])' + field + '\\s*(<=|>=|<|>)\\s*(' + decimal +
    ')\\s+([^\\s，,：:。；;]+)', 'gu');
  const found = [...written.matchAll(expression)];
  if (found.length !== numeric.bounds.length || !numeric.bounds.every(bound => found.some(match =>
    comparisons[bound.op] === match[1] && bound.value === decimalNumber(match[2]!) && bound.unit === match[3]))) return;
  const first = found[0]!;
  const last = found.at(-1)!;
  if (!/^\s*(?:当|若|如果|if\b|when\b)?\s*$/iu.test(written.slice(0, first.index)) ||
      !found.slice(1).every((next, index) => {
        const prior = found[index]!;
        return /^\s*(?:且|并且|and|&&)\s*$/iu.test(written.slice(prior.index + prior[0].length, next.index));
      }) || !/^\s*(?:时)?\s*[,，]?\s*(?:then\s*)?$/iu.test(written.slice(last.index + last[0].length))) return;
  // Only the literal in the return position counts. A separately marked log entry is not another outcome.
  const tail = sentence.slice(role.index + role[0].length);
  const value = /^\s*[:：]?\s*(?:"([^"]+)"|'([^']+)'|“([^”]+)”|([\p{L}\p{N}_][\p{L}\p{N}_-]*(?:\.[\p{L}\p{N}_-]+)*))/u.exec(tail);
  if (!value) return;
  const rest = tail.slice(value[0].length).trim().replace(/\.$/u, '');
  if (rest && !/^(?:[,，]\s*)?(?:and\s+(?:record|log)\s+|(?:并)?记录\s*)[\p{L}\p{N}_][\p{L}\p{N}_.-]*$/iu.test(rest)) return;
  return value.slice(1).find(part => part !== undefined);
}

function matchesNumericExit({ scan, refs }: { scan?: Scan; refs: EvidenceLocation[] },
    enums: Record<string, Scalar | Scalar[]>, numeric: NumericCondition, effect: Effect, exitState?: string[]) {
  if (!scan || Object.keys(enums).length || exitState?.length || Object.keys(effect).some(key => key !== 'returns')) return false;
  function covers(source: string, path: string, line: number, end = line) {
    return refs.some(ref => {
      if (ref.source !== source || ref.path !== path) return false;
      if (!ref.lines) return true;
      const [start, finish] = ref.lines.split('-').map(Number);
      return start! <= line && end <= finish!;
    });
  }
  const facts = new Map(scan.facts.map(fact => [fact.id, fact]));
  return scan.inventory.some(row => {
    if (row.kind !== 'exit' || !row.line || !row.path || !row.source || !covers(row.source, row.path, row.line) ||
        row.output?.kind !== 'literal' || row.output.scalar !== effect.returns ||
        row.effects?.incomplete || row.effects?.calls?.length || row.effects?.writes.length || row.effects?.sends.length ||
        !row.when?.length) return false;
    if (!scan.inventory.some(entry => entry.kind === 'entry' && entry.source === row.source && entry.path === row.path &&
        entry.entry === row.entry && entry.parameters?.includes(numeric.field))) return false;
    if (scan.facts.some(fact => fact.source === row.source && fact.path === row.path && fact.entry === row.entry &&
        fact.line <= row.line! && (fact.assignedName === numeric.field || fact.op === 'unresolved_assignment'))) return false;
    const conditions = row.when.map(([id, matched]) => {
      const fact = facts.get(id);
      const predicate = fact?.predicate;
      if (!fact || !predicate || predicate.kind !== 'binary' || !covers(fact.source, fact.path, fact.line, fact.end)) return;
      const [left, right] = predicate.parts ?? [];
      if (left?.kind !== 'name' || left.text !== numeric.field || right?.kind !== 'literal' || typeof right.scalar !== 'number') return;
      const op = Object.hasOwn(symbols, predicate.op ?? '') ? symbols[predicate.op as keyof typeof symbols] : undefined;
      if (op && decimalNumber(right.text) === right.scalar) return { op: matched ? op : complements[op], value: right.scalar };
    });
    const verified = conditions.filter(value => value !== undefined);
    if (verified.length !== conditions.length) return false;
    const predicate = (bounds: typeof verified) => all(...bounds.map(bound => ({
      [numeric.field]: { ...bound, unit: numeric.bounds[0]!.unit },
    })));
    const observed = predicate(verified);
    const intended = predicate(numeric.bounds);
    return intersect(all(observed, { not: intended })).state === 'no' &&
      intersect(all(intended, { not: observed })).state === 'no';
  });
}
