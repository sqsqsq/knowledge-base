import { object as structured, scalar } from '../../../knowledge/model/semantics.mjs';
import { protocols } from '../../../ports/access.mjs';
import type { Change, Registration, Request, Scope, Step } from '../../../ports/legacy-consumption.mjs';

export type { Binding, Change, Decision, Issue, Progress, Registration, Request, Response, RuleRow, Scope,
  Step } from '../../../ports/legacy-consumption.mjs';
export const version = protocols.consume;
export const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
export const list = (value: unknown): value is string[] => Array.isArray(value) && value.every(text);
export const object = (value: unknown) => !!value && typeof value === 'object' && !Array.isArray(value);

function step(value: Step) {
  return object(value) && text(value.item) && text(value.input) && Number.isSafeInteger(value.revision) && value.revision >= 0;
}

export function scopes(values: Scope[]) {
  return Array.isArray(values) && values.every(row => object(row) && text(row.use) && text(row.owner) && text(row.reason) &&
    ['包含', '不包含', '待定'].includes(row.state) && (row.uses === undefined || list(row.uses)) &&
    (row.decision === undefined || text(row.decision))) && new Set(values.map(row => row.use)).size === values.length;
}

export function changes(values: Change[]) {
  return Array.isArray(values) && values.every(row => object(row) && text(row.kind) && text(row.item) &&
    text(row.from) && text(row.to) && (row.joins === undefined || list(row.joins)));
}

export function registration(value: Registration) {
  return object(value) && text(value.knowledge?.target) && text(value.knowledge?.snapshot) &&
    (value.knowledge.starts === undefined || list(value.knowledge.starts)) && scopes(value.scope) && changes(value.changes) && Array.isArray(value.rules) &&
    value.rules.every(rule => object(rule) && text(rule.ref) && text(rule.text)) &&
    Array.isArray(value.items) && value.items.every(item => object(item) && text(item.id) && text(item.topic) &&
      text(item.scope) && text(item.basis) && text(item.version) && text(item.reason) && text(item.owner) &&
      list(item.clauses) && list(item.unresolved) && list(item.options) && list(item.affects) &&
      ['use', 'exclude', 'pending'].includes(item.disposition));
}

export function valid(q: Request) {
  if (!object(q) || q.v !== version || !text(q.requestId) || !text(q.target) || !text(q.goal) ||
      !protocols.consumeOps.includes(q.op) || !changes(q.changes) || !scopes(q.scope) ||
      q.task !== undefined && !text(q.task) || q.snapshot !== undefined && !text(q.snapshot) ||
      q.values !== undefined && (!object(q.values) || !Object.values(q.values).every(value => scalar(value) ||
        structured(value) && Object.keys(value).length === 2 && typeof value.value === 'number' && scalar(value.value) && text(value.unit))) ||
      q.progress !== undefined && (!step(q.progress) || typeof q.progress.asked !== 'boolean') ||
      q.answer !== undefined && (!step(q.answer) || !text(q.answer.suggestion) || !list(q.answer.evidence)) ||
      q.registration !== undefined && (!registration(q.registration) || q.registration.knowledge.target !== q.target)) return false;
  const fields = ['v', 'op', 'requestId', 'target', 'task', 'snapshot', 'goal', 'scope', 'changes', 'values',
    'progress', 'answer', 'registration', 'decisions', 'activation', 'acceptance', 'requirements'];
  if (q.op !== 'prepare') fields.push('actual');
  if (q.op === 'verify') fields.push('stage');
  if (Object.keys(q).some(field => !fields.includes(field))) return false;
  if (q.op === 'prepare') return true;
  return (q.op !== 'verify' || q.stage === 'input' || q.stage === 'artifact') &&
    !!q.actual && object(q.actual) && text(q.actual.revision) && text(q.actual.purpose) && typeof q.actual.content === 'string';
}
