import type { Condition, ConventionRule, Identity, Operand, Operation, ProposalInput, Scalar, Scope, Value } from '../../ports/conventions.mjs';
import { conventionsV } from '../../ports/conventions.mjs';
import { canonical, digest, Problem } from '../../shared/values.mjs';

type RecordValue = Record<string, unknown>;
type Parser<T> = (value: unknown) => T;

export function invalid(field: string): never {
  throw new Problem('invalid_arguments', '技术约定字段或语义不支持：' + field);
}

const object = (value: unknown): value is RecordValue => value !== null && typeof value === 'object' &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

function shape(value: unknown, fields: string[], name: string) {
  if (!object(value) || Object.keys(value).some(key => !fields.includes(key))) return invalid(name);
  return value;
}

const text = (value: unknown) => typeof value === 'string' && value.trim() ? value : invalid('文本');
const list = <T,>(value: unknown, parse: Parser<T>) => Array.isArray(value) ? Array.from(value, parse) : invalid('列表');
function nonempty<T>(value: unknown, parse: Parser<T>) {
  const items = list(value, parse);
  return items.length ? items : invalid('空列表');
}

export function normalized<T>(values: readonly T[]): T[] {
  const keyed = new Map(values.map(value => [canonical(value), value]));
  return [...keyed.keys()].sort().map(key => keyed.get(key)!);
}

function scalar(value: unknown): Scalar {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value === 0 ? 0 : value;
  return invalid('标量');
}

function constant(value: unknown): Value {
  return Array.isArray(value) ? list(value, scalar) : scalar(value);
}

const members = (value: unknown) => normalized(nonempty(value, scalar));

function condition(raw: unknown): Condition {
  if (object(raw) && raw.kind === 'members') return { kind: raw.kind, values: members(shape(raw, ['kind', 'values'], '条件').values) };
  const { kind } = shape(raw, ['kind'], '条件');
  if (kind === 'irrelevant' || kind === 'unknown') return { kind };
  return invalid('条件种类');
}

export function parseScope(raw: unknown): Scope {
  return normalized(nonempty(raw, row => {
    if (!object(row)) return invalid('条件组');
    return Object.fromEntries(Object.entries(row).map(([name, value]) => [text(name), condition(value)]));
  }));
}

export function parseIdentity(raw: unknown): Identity {
  const { family, role, output } = shape(raw, ['family', 'role', 'output'], '约定身份');
  return { family: text(family), role: text(role), output: text(output) };
}

function operand(raw: unknown): Operand {
  const item = shape(raw, ['from', 'value', 'name', 'identity', 'revision'], '取值');
  switch (item.from) {
    case 'literal':
      return { from: item.from, value: constant(shape(item, ['from', 'value'], '常量').value) };
    case 'field':
    case 'context':
      return { from: item.from, name: text(shape(item, ['from', 'name'], '观察字段').name) };
    case 'rule': {
      const ref = shape(item, ['from', 'identity', 'revision'], '前驱');
      return { from: item.from, identity: parseIdentity(ref.identity), revision: text(ref.revision) };
    }
    default:
      return invalid('取值方式');
  }
}

function operation(raw: unknown): Operation {
  if (!object(raw)) return invalid('规则操作');
  switch (raw.op) {
    case 'copy': {
      const { input } = shape(raw, ['op', 'input'], '取值');
      return { op: raw.op, input: operand(input) };
    }
    case 'tuple': {
      const { items } = shape(raw, ['op', 'items'], '有序键');
      return { op: raw.op, items: nonempty(items, operand) };
    }
    case 'select': {
      const { cases, otherwise } = shape(raw, ['op', 'cases', 'otherwise'], '有序选择');
      return { op: raw.op, cases: nonempty(cases, entry => {
        const { when, value } = shape(entry, ['when', 'value'], '选择分支');
        return { when: normalized(nonempty(when, test => {
          const { input, values } = shape(test, ['input', 'values'], '分支前提');
          return { input: operand(input), values: members(values) };
        })), value: operand(value) };
      }), otherwise: operand(otherwise) };
    }
    case 'member': {
      const { input, values } = shape(raw, ['op', 'input', 'values'], '集合匹配');
      return { op: raw.op, input: operand(input), values: members(values) };
    }
    case 'alias': {
      const { input, entries, otherwise } = shape(raw, ['op', 'input', 'entries', 'otherwise'], '别名');
      if (otherwise !== 'identity' && otherwise !== 'unknown') return invalid('未声明别名的处置');
      const parsed = normalized(nonempty(entries, entry => {
        const { from, to } = shape(entry, ['from', 'to'], '别名项');
        return { from: scalar(from), to: constant(to) };
      }));
      if (new Set(parsed.map(entry => entry.from)).size !== parsed.length) return invalid('别名存在不同目标');
      return { op: raw.op, input: operand(input), entries: parsed, otherwise };
    }
    case 'lookup': {
      const { key, table } = shape(raw, ['op', 'key', 'table'], '有界关联');
      return { op: raw.op, key: operand(key), table: text(table) };
    }
    default:
      return invalid('规则操作');
  }
}

export function parseConventionRule(raw: unknown): ConventionRule {
  const item = shape(raw, ['conventionV', 'identity', 'scope', 'operation'], '规则');
  if (item.conventionV !== conventionsV) return invalid('规则版本');
  return { conventionV: conventionsV, identity: parseIdentity(item.identity), scope: parseScope(item.scope),
    operation: operation(item.operation) };
}

export function conventionRevision(rule: unknown) {
  return digest(canonical(parseConventionRule(rule)));
}

export function parseProposal(raw: unknown): ProposalInput {
  const item = shape(raw, ['conventionV', 'question', 'before', 'rule', 'premises', 'expected', 'limits',
    'preserved', 'counterexamples', 'evidence', 'recheck'], '本地提议');
  if (item.conventionV !== conventionsV) return invalid('提议版本');
  return {
    conventionV: conventionsV, question: text(item.question), before: item.before === null ? null : text(item.before),
    rule: parseConventionRule(item.rule), premises: list(item.premises, text), expected: text(item.expected),
    limits: list(item.limits, text), preserved: list(item.preserved, text),
    counterexamples: nonempty(item.counterexamples, text), recheck: nonempty(item.recheck, text),
    evidence: normalized(list(item.evidence, value => {
      const { purpose, reference } = shape(value, ['purpose', 'reference'], '提议依据');
      if (purpose !== 'support' && purpose !== 'counterexample' && purpose !== 'prior_path') return invalid('依据用途');
      return { purpose, reference: text(reference) };
    })),
  };
}
