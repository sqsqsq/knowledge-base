import type { UseCheckPosition, UseCheckProbe, UseCheckProbeSite, UseCheckSourceProbe } from '../../ports/use-check.mjs';
import { canonical, canonicalDigest, digest } from '../../shared/values.mjs';
import type { Fact, Row, Scan } from './inventory.mjs';
import type { Expression } from './model.mjs';
import { lineKeys, nameStrength } from './source-keys.mjs';
import { lineSpan } from './source-windows.mjs';
import { actionContrasts } from './source-action-contrast.mjs';
import { argumentValues, assignment, callArguments, compatible, conditionSite as guardKey, coveredReadPositions,
  factSite as physical, fieldWrite, leaf, member, name, objectPath, operands, owner, parentCall, readPositions, receiver,
  statementBefore, valueOperands } from './source-relation-terms.mjs';

type Direction = NonNullable<UseCheckProbe['direction']>;
type Point = { source?: string; path?: string; evidence: string[] };
type Site = (point: Point, role: string) => UseCheckProbeSite | undefined;
type Scope = { key: string; entry?: Row; facts: Fact[]; rows: Row[]; local?: LocalFacts };
type Related = UseCheckSourceProbe & { priority: number; preference: number; consequence: number;
  draft?: boolean; joint?: true; scope?: string; read?: boolean; yields?: true };
/** `from`: another file that defines this name. The import of the caller has to say so. */
type Unopened = { name: string; at: UseCheckProbeSite; from?: Row };
export type Takes = (caller: UseCheckPosition, name: string, from: { source?: string; path?: string }) => boolean;
const followed = (name: string) => lineKeys(name).some(key => key.strength >= nameStrength);
type Write = { scope: Scope; fact: Fact; target: NonNullable<ReturnType<typeof fieldWrite>> };
type Group = { scope: Scope; fields: Map<string, UseCheckProbeSite>; writes?: Map<string, Write>; result?: UseCheckProbeSite };
type Call = { scope: Scope; row: Row; target: string; at: UseCheckProbeSite; next?: UseCheckProbeSite;
  guard?: UseCheckProbeSite; check?: UseCheckProbeSite; conditional: boolean; consequence: number;
  args: ReturnType<typeof callArguments>; fact?: Fact; consumed?: Fact; checked?: Fact; relevant: boolean };

const limits = ['静态原文给出取材方向。实际绑定、装配和执行结果待核。'];
const before = (a: Fact, b: Fact) => a.line < b.line || a.line === b.line && a.column < b.column;
const exactName = (text: string) => text.trim().replace(/;$/u, '');
const control = (point: Fact) => point.op === 'guard' || point.op === 'write' || point.op === 'call' ||
  point.op === 'iterate' || point.op === 'return';
const file = (a: { source?: string; path?: string }, b: { source?: string; path?: string }) => a.source === b.source && a.path === b.path;
const explicit = (row: Related) => row.preference >= 3 ? row.preference : 0;
const compare = (a: Related, b: Related) => explicit(b) - explicit(a) || Number(!!b.draft) - Number(!!a.draft) ||
  b.preference - a.preference || b.priority - a.priority ||
  b.consequence - a.consequence || a.id.localeCompare(b.id);

function twoDistinct<T>(values: readonly T[], key: (value: T) => string) {
  const best = values[0];
  if (!best) return [];
  const different = values.find(value => key(value) !== key(best));
  return different ? [best, different] : [best];
}

function relationIdentity(kind: 'input' | 'effect', scope: Scope, position: UseCheckPosition, guard: Fact,
    holds: boolean, points: readonly Fact[]) {
  return kind + ':' + canonicalDigest(['source-operation/1', scope.key, position.snapshot, position.version,
    guardKey(guard), holds, points.map(physical)]);
}

type LocalFacts = ReturnType<typeof indexLocal>;

function callSite({ line, column, end, text }: Pick<Fact, 'line' | 'column' | 'end' | 'text'>) {
  return canonical([line, column, end, text]);
}

function predicateCalls(guards: Iterable<Fact>) {
  const found = new Map<string, Fact[]>();
  for (const guard of guards) {
    function visit(value: Expression) {
      if (value.kind === 'call' && value.at) {
        const key = callSite({ ...value.at, text: value.text });
        const checks = found.get(key) ?? [];
        checks.push(guard);
        found.set(key, checks);
      }
      for (const child of value.parts ?? []) visit(child);
      for (const child of Object.values(value.fields ?? {})) visit(child);
    }
    if (guard.predicate) visit(guard.predicate);
  }
  return found;
}

function valueRoots(values: readonly string[]) {
  return values.flatMap(valueOperands).map(reference => reference.split('.')[0]!);
}

function indexLocal(facts: Fact[], rows: Row[]) {
  const byLine = Map.groupBy(facts, fact => fact.line);
  const guards = new Map(facts.filter(fact => fact.op === 'guard').map(fact => [fact.id, fact]));
  const handlers = facts.filter(fact => fact.op === 'catch');
  const exitSite = ({ line, column, when }: Pick<Row, 'line' | 'column' | 'when'>) => canonical([line, column, when ?? []]);
  // Older facts need the scan's exit row, since a narrow read can hide a handler.
  const exits = new Set(rows.filter(row => row.kind === 'exit' && row.returns !== '隐式结束').map(exitSite));
  const guardedExits = Map.groupBy(facts.flatMap(fact => (fact.op === 'return' && fact.text !== '隐式结束' ||
    fact.op === 'raise' && (fact.mayHandleRaise === false || fact.mayHandleRaise === undefined && exits.has(exitSite(fact)))) ?
    fact.when.map(([id, yes]) => ({ fact, id, yes })) : []), row => row.id);
  const changes = Map.groupBy(facts.filter(fact => fact.op === 'assign' || fact.op === 'unresolved_assignment'),
    fact => assignment(fact)?.name ?? '');
  const targetWrites = Map.groupBy(facts.filter(fact => fact.op === 'write'), fact => {
    const target = fieldWrite(fact);
    return target ? `${target.object}.${target.field}` : '';
  });
  const commonConditions = new Map<string, Set<string>>();
  function conditionsOf(fact: Fact) {
    return fact.when.flatMap(([id, holds]) => {
      const guard = guards.get(id);
      return guard ? [canonical([guardKey(guard), holds])] : [];
    });
  }
  function controlledInEveryPath(fact: Fact, id: string, holds: boolean) {
    const guard = guards.get(id);
    if (!guard) return false;
    const key = physical(fact);
    let common = commonConditions.get(key);
    if (!common) {
      common = new Set(conditionsOf(fact));
      for (const sibling of byLine.get(fact.line) ?? []) {
        if (sibling === fact || physical(sibling) !== key) continue;
        const conditions = new Set(conditionsOf(sibling));
        for (const value of common) if (!conditions.has(value)) common.delete(value);
      }
      commonConditions.set(key, common);
    }
    return common.has(canonical([guardKey(guard), holds]));
  }
  const actualNames = new Map<Fact, Set<string>>();
  function actionNames(fact: Fact) {
    const existing = actualNames.get(fact);
    if (existing) return existing;
    const write = fact.op === 'write' ? fieldWrite(fact) : undefined;
    const supplied = fact.op === 'call' ? argumentValues(fact.text) : undefined;
    const callee = supplied && fact.text.slice(0, fact.text.indexOf('(')).trim();
    const object = write?.object || (callee && owner(callee));
    const names = new Set(valueRoots(write ? [write.value] : supplied ?? []));
    if (object && objectPath.test(object)) names.add(object.split('.')[0]!);
    actualNames.set(fact, names);
    return names;
  }
  const uses = new Map<string, Fact[]>();
  for (const fact of facts) if (control(fact)) for (const symbol of operands(fact.text)) {
    const entries = uses.get(symbol) ?? [];
    entries.push(fact);
    uses.set(symbol, entries);
  }
  const callRows = Map.groupBy(rows.filter(row => row.kind === 'use'), row => row.evidence[0]);
  const guardedOutputs = new Map<string, { fact: Fact; names: Set<string>; consequential: Set<string> }[]>();
  for (const fact of facts) {
    if (fact.op !== 'write' && fact.op !== 'call') continue;
    const continuing = fact.when.filter(([id, holds]) => guardedExits.get(id)?.some(exit => exit.yes !== holds &&
      before(exit.fact, fact) && compatible(exit.fact.when.filter(([other]) => id !== other), fact.when)) &&
      controlledInEveryPath(fact, id, holds));
    if (!continuing.length) continue;
    const names = actionNames(fact);
    if (!names.size) continue;
    const matching = (callRows.get(fact.evidence[0]) ?? []).filter(row => row.effect === fact.text);
    const values = fact.op === 'write' ? [fieldWrite(fact)?.value ?? ''] :
      matching.flatMap(row => row.flows?.map(flow => flow.split(' ← ', 2)[1] ?? '') ?? []);
    const supplied = fact.op === 'call' ? argumentValues(fact.text) ?? [] : [];
    // Keep ordinary arguments as evidence. Payloads, nested inputs and continuing results also affect ranking.
    const positional = matching.some(row => row.result === '直接返回' || row.result?.includes(' → ')) ? supplied :
      supplied.filter(arg => argumentValues(arg)?.length);
    const consequential = new Set(valueRoots([...values, ...positional]));
    for (const [id] of continuing) {
      const output = guardedOutputs.get(id) ?? [];
      output.push({ fact, names, consequential });
      guardedOutputs.set(id, output);
    }
  }
  return { byLine, guards, guardedExits, changes, targetWrites, uses, guardedOutputs, handlers, actionNames, controlledInEveryPath };
}

function local(scope: Scope) {
  return scope.local ??= indexLocal(scope.facts, scope.rows);
}

function operationRole(scope: Scope, fact: Fact, role: string) {
  const parallel = local(scope).byLine.get(fact.line)?.some(other => other.op === fact.op && other.column !== fact.column);
  return parallel ? `${role}（第 ${fact.column} 列）` : role;
}

function previous(facts: Fact[] | undefined, at: Fact, accept?: (fact: Fact) => boolean) {
  if (!facts?.length) return;
  let low = 0;
  let high = facts.length;
  while (low < high) {
    const index = (low + high) >>> 1;
    if (before(facts[index]!, at)) low = index + 1;
    else high = index;
  }
  for (let index = low - 1; index >= 0; index--) {
    const fact = facts[index]!;
    if (fact !== at && (!accept || accept(fact)) && compatible(at.when, fact.when)) return fact;
  }
}

function previousBinding(scope: Scope, symbol: string, at: Fact) {
  const { changes } = local(scope);
  const bound = previous(changes.get(symbol), at);
  const unknown = previous(changes.get(''), at);
  return unknown && (!bound || !before(unknown, bound)) ? unknown : bound;
}

function valueBefore(scope: Scope, symbol: string, use: Fact) {
  const before = previousBinding(scope, symbol, use);
  // A compatible write on only one possible path leaves the consumed value ambiguous.
  if (before?.op === 'assign' && required(before, use)) {
    return before;
  }
}

function inputOrigin(scope: Scope, symbol: string, use: Fact) {
  const input = valueBefore(scope, symbol, use);
  const alias = input && assignment(input)?.value;
  return input && alias && name.test(alias) ? valueBefore(scope, alias, input) : input;
}

function required(before: Fact, use: Fact) {
  return before.when.every(([guard, yes]) => use.when.some(([id, value]) => id === guard && value === yes));
}

function fieldBefore(scope: Scope, object: string, field: string, use: Fact) {
  const { targetWrites } = local(scope);
  // The RHS can start after the write's column while still belonging to that write.
  const completed = (write: Fact) => statementBefore(write, use);
  const write = previous(targetWrites.get(`${object}.${field}`), use, completed);
  if (!write) return;
  const [root, ...parts] = object.split('.');
  const bound = previousBinding(scope, root!, use);
  if (bound && !before(bound, write)) return;
  let prefix = root!;
  for (const part of parts) {
    prefix += '.' + part;
    const replacement = previous(targetWrites.get(prefix), use, completed);
    if (replacement && !before(replacement, write)) return;
  }
  return write;
}

function ordinaryAssignment(fact: Fact, site: Site) {
  if (fact.op !== 'assign' || /^\s*(?:let|const|var)\s/u.test(fact.text)) return false;
  // A complete statement or a matching full-span digest disambiguates an assignment from a declaration prefix.
  const original = site(fact, '');
  return fact.text.endsWith(';') || !!original?.digest && fact.column >= 1 && fact.column <= 560 &&
    digest(' '.repeat(fact.column - 1) + fact.text.replace(/\r\n/g, '\n')) === original.digest;
}

function reachingValue(scope: Scope, reference: string, action: Fact, site: Site) {
  const handler = previous(local(scope).handlers, action);
  const field = member(reference);
  const symbol = reference.split('.')[0]!;
  const written = field && fieldBefore(scope, field.object, field.field, action);
  if (written) {
    const binding = previousBinding(scope, symbol, written);
    const consumed = previousBinding(scope, symbol, action);
    if (binding?.id !== consumed?.id || binding &&
        (binding.op !== 'assign' || !required(binding, written) || !required(binding, action))) return;
    // A possible lexical declaration must be shared by both arms and precede their split.
    const receiverDeclaration = binding && !ordinaryAssignment(binding, site) ? binding : undefined;
    const value = fieldWrite(written)?.value.trim();
    return value && (!handler || !before(written, handler)) && required(written, action) ?
      { name: reference, fact: written, value, receiverDeclaration } : undefined;
  }
  const fact = valueBefore(scope, symbol, action);
  const value = fact && assignment(fact)?.value;
  if (fact && value && (!handler || !before(fact, handler)) && ordinaryAssignment(fact, site)) {
    return { name: symbol, fact, value };
  }
}

function valueNames(expression: Expression): string[] {
  if (expression.kind === 'name') return [expression.text];
  if (expression.kind === 'unknown') return [...operands(expression.text)];
  return [...(expression.parts ?? []), ...Object.values(expression.fields ?? {})].flatMap(valueNames);
}

function resultOrigin(scope: Scope, returned: Row, site: Site) {
  const outcome = local(scope).byLine.get(returned.line!)?.find(fact => fact.op === 'return' &&
    fact.evidence[0] === returned.evidence[0] && canonical(fact.when) === canonical(returned.when ?? []));
  if (!outcome || !returned.output) return;
  for (const symbol of new Set(valueNames(returned.output))) {
    const first = valueBefore(scope, symbol, outcome);
    const initial = first && assignment(first)?.value;
    if (!first || !initial) continue;
    const binding = name.test(initial) ? valueBefore(scope, initial, first) : first;
    const value = binding && assignment(binding)?.value;
    if (binding && value && !name.test(value)) {
      const origin = site(binding, '返回值依赖的取值原式');
      if (origin) return origin;
    }
  }
}

function callConsequences(scope: Scope, row: Row, at: UseCheckProbeSite, site: Site): Call | undefined {
  const target = row.target!;
  const expression = row.effect ?? '';
  const nearby = local(scope).byLine.get(row.line!) ?? [];
  const effect = nearby.find(fact => fact.op === 'call' && fact.text === expression &&
    fact.evidence[0] === row.evidence[0] && fact.when.length === (row.when?.length ?? 0) &&
    fact.when.every(([id, holds]) => row.when?.some(([key, yes]) => key === id && holds === yes)));
  const condition = nearby.find(fact => fact.op === 'guard' &&
    (effect ? compatible(effect.when, fact.when) : true) && (fact.text === expression || !!expression && fact.text.includes(expression)));
  const when = row.when ?? [];
  const gate = condition ?? [...when].reverse().map(([id]) => local(scope).guards.get(id)).find(Boolean);
  const following = row.result?.includes(' → ') ? row.evidence.slice(1).find(ref => ref !== row.evidence[0]) : undefined;
  const result = row.result?.split(' → ')[0];
  const written = member(result);
  const directWrite = written && nearby.find(fact => {
    const target = fact.op === 'write' && fieldWrite(fact);
    return target && target.object === written.object && target.field === written.field && compatible(when, fact.when);
  });
  const uses = result && name.test(result) ? (local(scope).uses.get(result) ?? []).filter(fact => fact.line > row.line! &&
    compatible(when, fact.when) && (previousBinding(scope, result, fact)?.line ?? 0) <= row.line!) : [];
  const now = local(scope);
  const usedByAction = uses.filter(fact => (fact.op === 'write' || fact.op === 'call') && now.actionNames(fact).has(result!));
  const read = usedByAction[0] ?? uses.find(fact => fact.op !== 'write' && fact.op !== 'call');
  const composed = effect && nearby.find(fact => fact !== effect && fact.op === 'call' &&
    fact.text !== effect.text && fact.text.includes(effect.text));
  const next = directWrite ? site(directWrite, '调用结果直接写入字段') : read && (read.op === 'write' || read.op === 'call') ? site(read, '返回值的后续使用') :
    following ? site({ ...row, evidence: [following] }, '返回值的后续使用') :
    read ? site(read, '返回值的后续使用') : composed ? site(composed, '调用结果的当场使用') : undefined;
  const guard = gate && site(gate, condition ? '调用参与的判断' : '调用的进入条件');
  const check = uses.find(fact => fact.op === 'guard');
  const relevant = !!next || !!condition || row.result === '直接返回';
  if (!relevant && !(receiver(owner(target)) && effect?.when.length)) return;
  const consequence = directWrite || read?.op === 'write' ? 18 : read?.op === 'call' || composed ? 8 : 0;
  function consumes(use: Fact) {
    if (!effect || !result) return false;
    const bound = valueBefore(scope, result, use);
    const caught = previous(local(scope).handlers, use);
    return bound && (!caught || !before(effect, caught)) && bound.line <= effect.line && bound.end >= effect.end &&
      assignment(bound)?.value === effect.text.trim();
  }
  return { scope, row, target, at, next, guard, check: check && site(check, '对返回值的检查'),
    conditional: !!condition, consequence: consequence + (check && consequence ? 6 : 0), fact: effect,
    args: callArguments(target, expression), relevant, consumed: usedByAction.find(consumes),
    checked: uses.find(fact => fact.op === 'guard' && fact.predicate && valueNames(fact.predicate).includes(result!) && consumes(fact)) };
}

function contiguous(a: UseCheckProbeSite, b: UseCheckProbeSite, role: string,
    covered?: (position: UseCheckPosition) => boolean): UseCheckProbeSite | undefined {
  const first = lineSpan(a.lines);
  const second = lineSpan(b.lines);
  if (!first || !second || !file(a, b) || a.version !== b.version || a.snapshot !== b.snapshot) return;
  const lines = `${Math.min(first.line, second.line)}-${Math.max(first.end, second.end)}`;
  const gap = Math.max(first.line - second.end, second.line - first.end) - 1;
  if (gap > 0 && (gap > 1 || !covered?.({ ...a, lines }))) return;
  if (lines === a.lines) return { ...a, role };
  if (lines === b.lines) return { ...b, role };
  const { ref: _ref, digest: _digest, ...position } = a;
  return { ...position, lines, role };
}

function armSites(facts: Fact[], site: Site, role: string, covered: (position: UseCheckPosition) => boolean) {
  const places = facts.toSorted((a, b) => a.line - b.line || a.column - b.column).map(fact => site(fact, role));
  const [first, second] = places;
  if (!first || !second) return;
  return contiguous(first, second, role, covered);
}

function bindingStrength(call: Call, entry: Row) {
  const target = call.target;
  const symbol = entry.name!;
  const here = file(call.row, entry);
  const object = owner(target);
  const namespace = owner(symbol);
  if (!object && entry.how === '方法') return -1;
  if (call.args && entry.positional && entry.keywords) {
    const skip = receiver(entry.positional[0] ?? '') && !!object ? 1 : 0;
    if (call.args.positional > entry.positional.length - skip || call.args.keywords.some(key => !entry.keywords!.slice(skip).includes(key))) return -1;
  }
  if (receiver(object)) return namespace === owner(call.row.entry ?? '') && here ? 4 : -1;
  if (target === symbol) return here ? 5 : 2;
  return 0;
}

function shapeDistance(call: Call, entry: Row) {
  if (!entry.positional || !call.args) return Infinity;
  const receiverSlots = owner(call.target) && receiver(entry.positional[0] ?? '') ? 1 : 0;
  const fixedSlots = new Set([...entry.positional, ...entry.keywords ?? []]).size;
  return Math.abs(fixedSlots - receiverSlots - call.args.positional - call.args.keywords.length);
}

function receiverBindings(scope: Scope, object: string, at: Fact) {
  const [root, ...parts] = object.split('.');
  const bound = previousBinding(scope, root!, at);
  let prefix = root!;
  return [bound?.id, ...parts.map(part => previous(local(scope).targetWrites.get(prefix += '.' + part), at)?.id)];
}

function outputs(scope: Scope, site: Site): Group[] {
  const groups: Group[] = [];
  for (const row of scope.rows) {
    if (new Set(row.keys).size < 2 || row.kind !== 'use' && !(row.kind === 'message' && row.way === '发送')) continue;
    const at = site(row, '同一次调用中的成组字段');
    if (!at) continue;
    const keys = new Set(row.keys);
    const shape = row.kind === 'use' && row.target ? callArguments(row.target, row.effect) : undefined;
    const payloads = row.kind === 'message' ? [row.keys!] : shape ? [shape.keywords, ...shape.payloads] : [];
    for (const payload of payloads) {
      const fields = new Map(payload.filter(key => keys.has(key)).map(key => [key, at]));
      if (fields.size >= 2) groups.push({ scope, fields });
    }
  }
  const writes = new Map<string, Write[]>();
  for (const fact of scope.facts) {
    if (fact.op !== 'write') continue;
    const target = fieldWrite(fact);
    if (!target || !objectPath.test(target.object)) continue;
    // Assignment to the receiver or any of its prefixes starts a different group of writes.
    const key = canonical([target.object, fact.when, receiverBindings(scope, target.object, fact)]);
    const siblings = writes.get(key) ?? [];
    siblings.push({ scope, fact, target });
    writes.set(key, siblings);
  }
  const represented = new Set<string>();
  for (const siblings of writes.values()) {
    const fields = new Map(siblings.flatMap(({ fact, target }) => {
      const at = site(fact, '同一产出对象的字段写入');
      return at ? [[target.field, at] as const] : [];
    }));
    if (fields.size < 2) continue;
    const byField = new Map(siblings.map(write => [write.target.field, write]));
    const locations = canonical([...fields.keys()].map(field => [field, physical(byField.get(field)!.fact)]));
    if (represented.has(locations)) continue;
    represented.add(locations);
    const { fact: last, target } = siblings.at(-1)!;
    const bindings = canonical(receiverBindings(scope, target.object, last));
    const returned = local(scope).uses.get(target.object.split('.')[0]!)?.find(fact => fact.op === 'return' && before(last, fact) &&
      exactName(fact.text) === target.object && required(last, fact) &&
      canonical(receiverBindings(scope, target.object, fact)) === bindings);
    groups.push({ scope, fields, writes: byField, result: returned && site(returned, '共同写入后的返回') });
  }
  return groups;
}

function sharedGate(facts: readonly Fact[], guards: ReadonlyMap<string, Fact>) {
  for (const [id, holds] of [...facts[0]?.when ?? []].reverse()) {
    const guard = guards.get(id);
    if (!guard) continue;
    const key = guardKey(guard);
    if (facts.every(fact => fact.when.some(([other, yes]) => {
      const candidate = guards.get(other);
      return candidate && yes === holds && guardKey(candidate) === key;
    }))) return { guard, holds };
  }
}

function writeInputs({ scope, fact, target }: Write) {
  const found = new Set<Fact>();
  const symbolsInScope = (text: string) => /=>|\b(?:for|lambda|function)\b/u.test(text) ? [] : operands(text);
  const queue = [{ at: fact, symbols: symbolsInScope(target.value) }];
  // Follow the few reaching assignments that can accompany the paired writes in one probe.
  for (let index = 0; index < queue.length && found.size < 3; index++) {
    const { at, symbols } = queue[index]!;
    for (const symbol of symbols) {
      const origin = valueBefore(scope, symbol, at);
      if (!origin || found.has(origin)) continue;
      found.add(origin);
      const value = assignment(origin)?.value;
      if (value) queue.push({ at: origin, symbols: symbolsInScope(value) });
      if (found.size === 3) break;
    }
  }
  return found;
}

function groupMaterial(group: Group, field: string, peer: string, site: Site, slots: number) {
  const writes = [group.writes?.get(field), group.writes?.get(peer)].filter(write => write !== undefined);
  if (!writes.length) return [...new Set([group.fields.get(field)!, group.fields.get(peer)!])];
  const pieces = new Map<string, { at: UseCheckProbeSite; weight: number; length: number }>();
  function include(at: UseCheckProbeSite | undefined, weight: number, length: number) {
    if (at?.lines && (pieces.get(at.lines)?.weight ?? 0) < weight) pieces.set(at.lines, { at, weight, length });
  }
  const { byLine, guards, guardedExits } = local(group.scope);
  const executions: Fact[] = [];
  const origins: Fact[] = [];
  for (const write of writes) {
    include(group.fields.get(write.target.field), 4, write.fact.text.length);
    const place = physical(write.fact);
    for (const fact of byLine.get(write.fact.line) ?? []) {
      if (physical(fact) !== place || fact.text !== write.fact.text) continue;
      executions.push(fact);
      origins.push(...writeInputs({ ...write, fact }));
    }
  }
  const first = writes[0]!.fact;
  // Bring the nearest controlling premise and any earlier exit on its opposite path.
  const gate = sharedGate(executions, guards);
  if (gate) {
    const { guard, holds } = gate;
    const exit = guardedExits.get(guard.id)?.find(({ fact, yes }) => fact.op === 'return' && yes !== holds && before(fact, first) &&
      compatible(fact.when.filter(([other]) => guard.id !== other), first.when));
    include(site(guard, holds ? '写入条件为真' : '写入条件为假'), 2, guard.text.length);
    if (exit) include(site(exit.fact, '另一分支先返回'), 2, exit.fact.text.length);
  }
  for (const variants of Map.groupBy(origins, physical).values()) {
    const origin = variants[0]!;
    include(site(origin, '写入值的取值原式'), 3, origin.text.length);
    // A fallback and an override can reach the same write along different paths.
    const branch = sharedGate((byLine.get(origin.line) ?? []).filter(fact => physical(fact) === physical(origin)), guards);
    if (branch && (!gate || guardKey(branch.guard) !== guardKey(gate.guard))) {
      include(site(branch.guard, '取值分支的条件'), 2, branch.guard.text.length);
    }
  }
  include(group.result, 1, first.entry.length);
  const position = (entry: { at: UseCheckProbeSite }) => lineSpan(entry.at.lines)!.line;
  const segments: { at: UseCheckProbeSite; weight: number; length: number }[] = [];
  for (const part of [...pieces.values()].sort((a, b) => position(a) - position(b))) {
    const last = segments.at(-1);
    const merged = last && last.length + part.length <= 440 && contiguous(last.at, part.at, '决定写入的条件、取值或产出');
    if (merged) segments[segments.length - 1] = { at: merged, weight: Math.max(last.weight, part.weight), length: last.length + part.length };
    else segments.push(part);
  }
  return segments.sort((a, b) => b.weight - a.weight || position(a) - position(b)).slice(0, slots)
    .sort((a, b) => position(a) - position(b)).map(({ at }) => at);
}

export function sourceRelations(scan: Scan, anchors: readonly UseCheckPosition[], site: Site,
    rowScope: (row: Row) => string, factScope: (fact: Fact) => string | undefined,
    fixed: (entry: Row, call: Fact, facts: Fact[]) => { fact: Fact; holds: boolean } | undefined,
    excludeIds: ReadonlySet<string> | undefined, preference: (at: UseCheckPosition) => number, relation?: string,
    draftUsed?: readonly UseCheckPosition[], takes?: Takes): Related[] {
  if (!anchors.length || relation !== undefined && !/^(?:input|effect):[a-f0-9]{64}$/u.test(relation)) return [];
  const inputOnly = relation?.startsWith('input:');
  const effectOnly = relation?.startsWith('effect:');
  const seen = readPositions(anchors);
  let verifiedCoverage: ReturnType<typeof coveredReadPositions> | undefined;
  const covered = (position: UseCheckPosition) => (verifiedCoverage ??= coveredReadPositions(anchors))(position) > 0;
  const draftCoverage = draftUsed?.length ? coveredReadPositions(draftUsed) : undefined;
  const cited = (positions: UseCheckProbeSite[]) => !!draftCoverage && positions.every(at => draftCoverage(at) > 0 && covered(at));
  const scopes = new Map<string, Scope>();
  const get = (key: string) => {
    const scope = scopes.get(key) ?? { key, facts: [], rows: [] };
    scopes.set(key, scope);
    return scope;
  };
  for (const row of scan.inventory) {
    if (row.by !== 'scan' || !row.entry || !['entry', 'use', 'message', 'exit'].includes(row.kind)) continue;
    const scope = get(rowScope(row));
    if (row.kind === 'entry') scope.entry = row;
    scope.rows.push(row);
  }
  for (const fact of scan.facts) {
    if (!['read', 'write', 'guard', 'return', 'raise', 'catch', 'call', 'iterate', 'assign', 'unresolved_assignment'].includes(fact.op)) continue;
    const key = factScope(fact);
    if (key) get(key).facts.push(fact);
  }
  const kept = new Map<Direction, Related[]>();
  const unopened: { row: Related; call: Unopened }[] = [];
  function add(direction: Direction, start: UseCheckProbeSite, targets: UseCheckProbeSite[], weight: number, key: unknown,
      reason: string, distinction: string, caveats = limits,
      context?: { anotherStart?: UseCheckProbeSite; opposite?: UseCheckProbeSite; output?: boolean; provider?: boolean; joint?: true;
        chain?: true; relation?: string; draft?: boolean; scope?: string; unopened?: Unopened }) {
    if (relation !== undefined && relation !== context?.relation) return false;
    const another = context?.anotherStart;
    const origin = another && seen(another) && (!seen(start) || preference(another) > preference(start)) ? another : start;
    const strength = seen(origin);
    const novelty = targets.some(target => context?.chain ? !covered(target) : seen(target) === 0) ? 24 : 0;
    const places = [start, ...targets].map(({ source, path, lines, version, snapshot }) => [source, path, lines, version, snapshot]);
    const id = canonicalDigest(['source-relation/1', direction, key, context?.chain ? places.map(canonical).sort() : places,
      ...context?.relation ? [context.relation] : []]);
    if (relation === undefined && excludeIds?.has(id)) return false;
    const chosen = preference(origin);
    const priority = weight + strength * 9 + novelty;
    const choices = kept.get(direction) ?? [];
    if (choices.some(row => row.id === id)) return true;
    // The existing identity uses the evidence order, independent of putting the counterpart first in the response.
    const evidence = origin === start ? targets : [start, ...targets.filter(at => at !== origin)];
    const opposite = context?.opposite === origin ? start : context?.opposite;
    const displayed = opposite ? [opposite, ...evidence.filter(at => at !== opposite)] : evidence;
    // A complete contrast still explains the draft's cited action when all its originals were already read.
    const citedContrast = chosen === 1 && context?.joint;
    const rooted = context?.output && context.provider && opposite && !covered(opposite);
    // A controlled use with an unread, grounded supplier can compete with an automatic follow-up. Explicit focus stays ahead.
    const preferred = rooted ? Math.max(chosen, 2) : novelty > 0 || citedContrast || chosen >= 3 && opposite ? chosen : 0;
    const row: Related = { id, priority, preference: preferred, consequence: !preferred && context?.output ? 1 : 0, joint: context?.joint, draft: context?.draft,
      relation: context?.relation, scope: context?.scope, read: !!citedContrast && [start, ...targets].every(covered),
      probe: { direction, reason, distinction, sites: [origin, ...origin === start ? displayed : displayed.slice(0, 3)], limitations: caveats } };
    choices.push(row);
    if (chosen && context?.unopened) unopened.push({ row, call: context.unopened });
    choices.sort(compare);
    if (choices.length > 4) choices.pop();
    kept.set(direction, choices);
    return true;
  }
  const allWrites: Write[] = [];
  const groups: Group[] = [];
  const calls: Call[] = [];
  const starts = new Map<string, UseCheckProbeSite>();
  const observed = new Set<string>();
  for (const scope of scopes.values()) {
    scope.facts.sort((a, b) => a.line - b.line || a.column - b.column);
    for (const fact of scope.facts) {
      if (!effectOnly && fact.op === 'write') {
        const target = fieldWrite(fact);
        if (target) allWrites.push({ scope, fact, target });
      }
      if (!['assign', 'guard', 'read', 'write', 'return', 'call'].includes(fact.op)) continue;
      const at = site(fact, '已读实现或产出');
      if (!at || !seen(at)) continue;
      observed.add(scope.key);
      const prior = starts.get(scope.key);
      if ((fact.op === 'write' || fact.op === 'return' && fact.text !== '隐式结束') && (!prior ||
          preference(prior) < preference(at) || preference(prior) === preference(at) && seen(prior) < seen(at))) starts.set(scope.key, at);
    }
    if (!starts.has(scope.key) && scope.entry) {
      const at = site(scope.entry, '已读定义');
      if (at && seen(at)) { starts.set(scope.key, at); observed.add(scope.key); }
    }
    if (relation === undefined) groups.push(...outputs(scope, site));
  }
  const observedNames = new Set([...starts.keys()].flatMap(key => {
    const symbol = scopes.get(key)?.entry?.name;
    return symbol ? [leaf(symbol)] : [];
  }));
  for (const scope of inputOnly ? [] : scopes.values()) for (const row of scope.rows) {
      if (row.kind !== 'use' || !row.target || !row.line || parentCall(row.target)) continue;
      const at = site(row, '调用位置');
      if (!at || !seen(at) && !observed.has(scope.key) && !observedNames.has(leaf(row.target))) continue;
      const call = at && callConsequences(scope, row, at, site);
      if (call) calls.push(call);
  }

  const knownWrites = allWrites.flatMap(producer => {
    const at = site(producer.fact, '候选赋值与取值');
    return at ? [{ at, producer, points: (!seen(at) ? 4 : 0) + (producer.target.value ? 2 : 0) }] : [];
  }).sort((a, b) => b.points - a.points || a.producer.fact.id.localeCompare(b.producer.fact.id));
  const writesByField = new Map([...Map.groupBy(knownWrites, row => row.producer.target.field)].map(([field, rows]) =>
    [field, { byScope: twoDistinct(rows, ({ producer }) => producer.scope.key),
      byFile: twoDistinct(rows, ({ producer }) => canonical([producer.fact.source, producer.fact.path])) }]));
  const writesByOwner = new Map([...Map.groupBy(knownWrites.filter(row => receiver(row.producer.target.object)),
    ({ producer: { fact, target } }) => canonical([fact.source, fact.path, owner(fact.entry), target.field]))].map(([key, rows]) =>
    [key, twoDistinct(rows, ({ producer }) => producer.scope.key)]));
  const declarations = Map.groupBy(effectOnly ? [] : scan.facts.filter(fact => fact.declaration), fact => fact.declaration!.name);
  for (const scope of effectOnly ? [] : scopes.values()) {
    if (!observed.has(scope.key)) continue;
    if (relation === undefined) for (const choice of actionContrasts(scope.facts, scope.rows, fact => {
      const position = site(fact, '');
      return !!position && seen(position) > 0;
    }, (reference, action) => reachingValue(scope, reference, action, site))) {
      const use = site(choice.action, '同一次使用处');
      const guard = site(choice.guard, '区分两支的判断');
      const yes = armSites(choice.yes, site, '条件为真时到达使用处的赋值', covered);
      const no = armSites(choice.no, site, '条件为假时到达使用处的赋值', covered);
      if (!use || !guard || !yes || !no) continue;
      const names = choice.names.map(name => name.length <= 64 ? name : name.slice(0, 61) + '…').join('、');
      add('effect', use, [guard, yes, no], choice.action.op === 'return' ? 122 : 116,
        ['joint-effect', guardKey(choice.guard), choice.names], '同一动作使用两条路径的不同取值',
        `两条局部路径通向同一次使用处。并读判断与两支赋值，核对 ${names} 采用的原式。`, limits,
        { anotherStart: guard, opposite: guard, joint: true, scope: scope.key });
    }
    // A local reassignment breaks the chain. Only simple assignments and compatible observed paths are followed.
    const visited = new Set<string>();
    for (const use of scope.facts) {
      if (!control(use)) continue;
      const useSite = site(use, use.op === 'guard' ? '取值影响的判断' : '取值的实际使用');
      if (!useSite) continue;
      const names = operands(use.text);
      const facts = local(scope);
      const reads: { from: Fact; read: Fact['member']; symbol?: string }[] = (facts.byLine.get(use.line) ?? [])
        .filter(fact => fact.op === 'read' && use.text.includes(fact.text))
        .map(fact => ({ from: fact, read: fact.member ?? member(fact.text) }));
      for (const symbol of names) {
        const input = inputOrigin(scope, symbol, use);
        if (input) reads.push({ from: input, read: member(assignment(input)?.value), symbol });
      }
      for (const { read, from, symbol } of reads) {
        if (!read || !compatible(from.when, use.when)) continue;
        const start = site(from, '取值起点');
        if (!start || !seen(start) && !seen(useSite)) continue;
        const key = canonical([physical(from), read, physical(use)]);
        if (visited.has(key)) continue;
        // Both the decision and later use must resolve to the same reaching value.
        const uses = symbol === undefined ? [] : (facts.guardedOutputs.get(use.id) ?? []).filter(({ fact, names }) =>
          names.has(symbol) && inputOrigin(scope, symbol, fact)?.id === from.id);
        const strong = uses.find(output => output.consequential.has(symbol!));
        function identity({ fact }: typeof uses[number]) {
          const branch = fact.when.find(([id]) => id === use.id);
          return branch && relationIdentity('input', scope, useSite!, use, branch[1], [from, fact]);
        }
        const output = relation === undefined ? strong ?? uses[0] : uses.find(candidate => identity(candidate) === relation);
        const dependent = output && site(output.fact, operationRole(scope, output.fact, '同一取值进入的后续动作'));
        const verified = dependent && output ? identity(output) : undefined;
        if (relation !== undefined && !verified) continue;
        visited.add(key);
        const consequential = !!output?.consequential.has(symbol!);
        const here = seen(start) ? start : useSite;
        const other = here === useSite ? start : useSite;
        const localSites = here.lines === other.lines ? [] : [other];
        const write = fieldBefore(scope, read.object, read.field, from);
        if (write) {
          const localWrite = site(write, required(write, from) ? '取值之前的本地写入' : '可能改变取值的本地写入');
          if (localWrite) add('input', here, [...localSites, localWrite, ...dependent ? [dependent] : []], 75 + (consequential && dependent ? 14 : 0),
            [key, write.id], '取值受本地写入影响',
            required(write, from) ? '先核本地赋值及随后读取，确认判断使用的这个值。' :
              '本地写入只在部分路径出现。核实际进入的分支以及读取时使用的是哪一个值。', limits,
            { anotherStart: other, opposite: localWrite, output: consequential && !!dependent, provider: required(write, from),
              relation: verified, draft: !!dependent && required(write, from) && !covered(localWrite) && cited([start, useSite, dependent]) });
          continue;
        }
        const expectedOwner = receiver(read.object) ? owner(from.entry) : '';
        const exact = expectedOwner && writesByOwner.get(canonical([from.source, from.path, expectedOwner, read.field]))
          ?.find(({ producer }) => producer.scope !== scope);
        const weak = writesByField.get(read.field);
        const candidate = exact || (expectedOwner ? weak?.byFile.find(({ producer }) => !file(from, producer.fact)) :
          weak?.byScope.find(({ producer }) => producer.scope !== scope));
        const picked = candidate || undefined;
        const declared = !picked && (declarations.get(read.field) ?? []).find(fact =>
          (!expectedOwner || !file(fact, from) || fact.entry === expectedOwner) && site(fact, '候选声明'));
        const declaration = declared ? site(declared, '候选声明') : undefined;
        const assigned = picked?.producer;
        const definitions = assigned ? [...operands(assigned.target.value)].flatMap(symbol => {
          const previous = valueBefore(assigned.scope, symbol, assigned.fact);
          const position = previous?.op === 'assign' && site(previous, '赋值使用的上游取值');
          return position && position.lines !== picked.at.lines ? [position] : [];
        }) : [];
        const upstream = dependent && picked && definitions[0] && contiguous(picked.at, definitions[0], '候选赋值及其上游取值');
        const provider = upstream || picked?.at || declaration;
        // Keep a separate supplier definition by sharing one site for the already covered local read and guard.
        const localFocus = preference(here);
        const otherFocus = preference(other);
        const together = dependent && picked && definitions[0] && !upstream && localSites.length &&
          (Math.max(localFocus, otherFocus) < 3 || localFocus === otherFocus) && contiguous(here, other, '取值及其前置判断');
        const compact = together && covered(together) ? together : undefined;
        const targets = [...compact ? [] : localSites, ...provider ? [provider] : [], ...dependent ? [dependent] : [],
          ...upstream ? [] : definitions.slice(0, 1)].slice(0, 3);
        const distinctSource = exact || picked && definitions[0] && weak?.byScope.length === 1;
        const draft = !!dependent && !!distinctSource && cited([start, useSite, dependent]) &&
          [provider, definitions[0]].some(at => at && targets.includes(at) && !covered(at));
        add('input', compact ?? here, targets,
          (picked ? 55 + picked.points + (exact ? 16 : 0) : declaration ? 43 : 25) +
            (use.op === 'guard' ? facts.guardedExits.get(use.id)?.some(exit => exit.fact.op === 'return') ? 18 : 12 : 0) +
            (consequential && dependent && (exact || !picked) ? 14 : 0),
          [key, picked?.producer.fact.id, declared ? declared.id : undefined],
          '取值参与后续判断或动作', dependent ? (picked ?
            '同一取值参与前置判断和后续动作，可并读实际用法与候选取值。' : '同一取值参与前置判断和后续动作，提供它的实现仍待核。') :
            picked ? '从取值及实际用法回查候选写入，核对象归属、赋值前的筛选与回退。' :
            '这处取值已经参与判断或动作。本段还需核是谁提供该值，以及会选择或排除哪些输入。',
          [...limits, picked ? '候选写入的字段与取值对应。接收对象是否同一须按原文核实。' : '当前材料只支持局部用法或声明线索。'],
          { anotherStart: compact ? undefined : other, opposite: provider ?? dependent, output: consequential && !!dependent,
            provider: !!exact, relation: verified, draft });
      }
    }
  }
  if (inputOnly) return kept.get('input') ?? [];

  const namedScopes = [...scopes.values()].filter(scope => scope.entry?.name);
  const definitionsByName = Map.groupBy(namedScopes, scope => leaf(scope.entry!.name!));
  const callersByName = Map.groupBy(calls.filter(call => call.relevant), call => leaf(call.target));
  const matches = new Map<Call, { candidate: Scope; strength: number; distance: number }[]>();
  function definitionsOf(call: Call) {
    const known = matches.get(call);
    if (known) return known;
    const definitions = (definitionsByName.get(leaf(call.target)) ?? []).flatMap(candidate => {
      const strength = bindingStrength(call, candidate.entry!);
      return candidate !== call.scope && strength >= 0 ? [{ candidate, strength, distance: shapeDistance(call, candidate.entry!) }] : [];
    }).sort((a, b) => b.strength - a.strength || a.distance - b.distance || a.candidate.key.localeCompare(b.candidate.key));
    matches.set(call, definitions);
    return definitions;
  }
  const byPredicate = new Map<string, Call[]>();
  for (const [scope, entries] of Map.groupBy(calls, call => call.scope)) {
    if (!observed.has(scope.key)) continue;
    const predicates = predicateCalls(local(scope).guards.values());
    for (const call of entries) {
      const guards = call.fact ? predicates.get(callSite(call.fact)) ?? [] : [];
      for (const guard of [...guards, ...call.checked ? [call.checked] : []]) {
        const calls = byPredicate.get(guard.id) ?? [];
        if ((effectOnly || calls.length < 2) && !calls.includes(call)) calls.push(call);
        byPredicate.set(guard.id, calls);
      }
    }
  }
  function decisive(call: Call, role: string) {
    const [best, runnerUp] = definitionsOf(call);
    if (!best || best.strength < 2 || runnerUp?.strength === best.strength) return;
    const returns = best.candidate.rows.filter(row => row.kind === 'exit' && row.output);
    const end = returns.findLast(row => row.returnKind !== 'literal' && row.returns !== '[]') ?? returns.at(-1);
    const returned = end && site(end, role);
    if (!returned || !end) return returned;
    const alternate = returns.find(row => row.line !== end.line && row.returns !== end.returns);
    const test = (alternate ?? end).when?.at(-1)?.[0];
    const guard = test && local(best.candidate).guards.get(test);
    const condition = guard && site(guard, role);
    const early = alternate && site(alternate, role);
    if (condition && early) {
      const branch = contiguous(condition, early, role, covered);
      if (branch) return contiguous(branch, returned, role, covered) ?? branch;
    }
    return end.returnKind === 'literal' ? condition || returned : returned;
  }
  function samePosition(a: UseCheckProbeSite, b: UseCheckProbeSite) {
    return file(a, b) && a.version === b.version && a.snapshot === b.snapshot && a.lines === b.lines;
  }
  function compactSites(places: UseCheckProbeSite[], role: string) {
    const compact: UseCheckProbeSite[] = [];
    for (const place of places.toSorted((a, b) => lineSpan(a.lines)!.line - lineSpan(b.lines)!.line)) {
      const prior = compact.at(-1);
      const combined = prior && contiguous(prior, place, role, covered);
      if (combined) compact[compact.length - 1] = combined;
      else compact.push(place);
    }
    return compact;
  }
  for (const call of calls) {
    if (!call.fact || !call.consumed || !observed.has(call.scope.key)) continue;
    const facts = local(call.scope);
    for (const [guardId, holds] of [...call.fact.when].reverse()) {
      // Consumption was resolved to the reaching assignment on this path, including at a shared use site.
      if (!facts.controlledInEveryPath(call.fact, guardId, holds) ||
          !call.consumed.when.some(([id, yes]) => id === guardId && yes === holds)) continue;
      const condition = facts.guards.get(guardId);
      for (const qualification of byPredicate.get(guardId) ?? []) {
        if (!condition || qualification === call || qualification.scope !== call.scope) continue;
        const gate = site(condition, '控制产出调用的完整条件');
        const used = site(call.consumed, operationRole(call.scope, call.consumed, '产出的实际使用'));
        if (!gate || !used) continue;
        const verified = qualification.fact && relationIdentity('effect', call.scope, gate, condition, holds,
          [qualification.fact, call.fact, call.consumed]);
        if (relation !== undefined && relation !== verified) continue;
        const produced = operationRole(call.scope, call.fact, '受控产出');
        const localSites = [qualification.at, gate, { ...call.at, role: produced }, used];
        const compact = compactSites(localSites, `资格、${produced}及${used.role}`);
        const start = [...compact.filter(covered), ...localSites.filter(place => seen(place))]
          .sort((a, b) => preference(b) - preference(a))[0];
        if (!start) continue;
        const rest = compact.filter(place => !samePosition(place, start));
        if (rest.length > 3) continue;
        const qualifications = decisive(qualification, '资格候选实现的原式');
        const production = decisive(call, '产出候选实现的原式');
        const endpoints = [qualifications, production].flatMap(place => place ? [place] : [])
          .sort((a, b) => Number(covered(a)) - Number(covered(b))).slice(0, 3 - rest.length);
        const sites = [...endpoints, ...rest];
        const missing = [qualifications && endpoints.includes(qualifications) ? '' : '资格',
          production && endpoints.includes(production) ? '' : '产出'].filter(Boolean);
        add('effect', start, sites, endpoints.length ? 96 : 40,
          ['guarded-result', qualification.row.id, call.row.id, guardId, holds, physical(call.consumed)],
          '资格判断控制产出及其实际使用', `按完整条件为${holds ? '真' : '假'}的路径，并读资格、产出调用和结果的实际使用。` +
            (missing.length ? `本组未附${missing.join('、')}实现原式，对应实现仍待查。` : '用两处候选实现的原式核对各自的作用。'), limits,
          { opposite: sites[0], joint: true, chain: true, relation: verified, scope: call.scope.key,
            draft: !!verified && endpoints.some(site => !covered(site)) && cited(localSites) });
      }
    }
  }
  if (effectOnly) return kept.get('effect') ?? [];
  const siblings = Map.groupBy(calls.flatMap(call => {
    const condition = call.fact?.when.at(-1);
    return receiver(owner(call.target)) && call.fact && condition && covered(call.at) &&
      local(call.scope).controlledInEveryPath(call.fact, ...condition) ? [{ call, condition }] : [];
  }), ({ call, condition }) => canonical([call.scope.key, owner(call.target), condition]));
  for (const group of siblings.values()) {
    const members = [...new Map(group.map(entry => [physical(entry.call.fact!), entry])).values()];
    if (members.length < 2 || members.length > 4) continue;
    const { call: example, condition: [id, holds] } = members[0]!;
    const guard = local(example.scope).guards.get(id);
    const gate = guard && site(guard, '共同进入条件');
    if (!gate || !covered(gate)) continue;
    const known = members.flatMap(({ call }) => {
      const [best, runnerUp] = definitionsOf(call);
      if (!best || best.strength < 4 || runnerUp?.strength === best.strength) return [];
      const write = best.candidate.facts.find(fact => fact.op === 'write');
      const output = (write && site(write, '尚待核对的调用作用')) || decisive(call, '尚待核对的返回原式');
      return output ? [{ call, output }] : [];
    });
    const focused = members.some(({ call }) => preference(call.at) >= 3);
    const next = known.find(({ call, output }) => !covered(output) && (!focused || preference(call.at) >= 3));
    if (!next || !known.some(({ output }) => covered(output))) continue;
    const context = compactSites([gate, ...members.map(({ call }) => call.at)], '同一条件下的并列调用');
    if (context.length > 3) continue;
    const [start, ...rest] = context;
    add('effect', start!, [next.output, ...rest], 68, ['sibling-effect', id, holds, next.call.row.id],
      '同一条件下的一处调用作用待核', `条件为${holds ? '真' : '假'}时有数处并列调用，可沿所列原式核实其中一处的实际作用。`, limits,
      { opposite: next.output, chain: true });
  }
  for (const call of calls) {
    if (!call.relevant) continue;
    const { at, row, next, guard, scope } = call;
    const anotherStart = [next, call.check, call.conditional ? guard : undefined]
      .filter((position): position is UseCheckProbeSite => !!position && seen(position) > 0)
      .sort((a, b) => preference(b) - preference(a) || seen(b) - seen(a))[0];
    if (!seen(at) && !anotherStart) continue;
    const definitions = definitionsOf(call);
    const best = definitions[0];
    if (!best) {
      add('effect', at, next && next.lines !== at.lines ? [next] : [], 28, [row.id, 'local'], '调用结果参与后续动作',
        '核被调实现实际返回什么，以及哪些输入会走空集、拒绝或继续。当前范围尚未定位到能解释结果的实现。', limits,
        { anotherStart });
      continue;
    }
    const peers = definitions.filter(({ strength }) => strength === best.strength);
    const top = peers.filter(({ distance }) => distance === best.distance);
    const exact = best.strength >= 4 && peers.length === 1;
    for (const { candidate, strength } of top.slice(0, 2)) {
      const exits = candidate.rows.filter(row => row.kind === 'exit' && row.output);
      const end = exits.findLast(row => row.returnKind !== 'literal' && row.returns !== '[]') ?? exits.at(-1);
      const other = end && exits.find(row => row.line !== end.line && row.returns !== end.returns);
      const args = call.fact?.arguments ?? call.args?.literals;
      const fixedGuard = exact && call.fact && args?.length ? fixed(candidate.entry!, { ...call.fact, arguments: args }, candidate.facts) : undefined;
      const condition = fixedGuard?.fact ?? (other && candidate.facts.find(fact => fact.op === 'guard' &&
        other.when?.some(([id]) => id === fact.id))) ?? candidate.facts.find(fact => fact.op === 'guard');
      const returned = end && site(end, call.conditional ? '决定判断的返回原式' : '实现的实际产出');
      const origin = end && resultOrigin(candidate, end, site);
      const branch = condition && site(condition, '实现中的条件');
      const contrast = other && site(other, '另一分支的返回');
      if (!returned && !branch) continue;
      const targets = [returned, ...fixedGuard ? [branch, origin] : [origin, branch], contrast, next ?? guard].flatMap(target => target &&
        (target.path !== at.path || target.lines !== at.lines) ? [target] : []);
      const unique = [...new Map(targets.map(target => [canonical([target.source, target.path, target.lines]), target])).values()];
      add('effect', at, unique.slice(0, 3), 54 + strength * 3 + (call.conditional ? 7 : 0) + call.consequence,
        [row.id, candidate.entry!.id, fixedGuard?.holds],
        '从调用追到决定结果的实现', (fixedGuard ? `按静态参数代入，所列条件为${fixedGuard.holds ? '真' : '假'}。` : '') +
          '并读调用、返回或分支原式，核实际传入的情形能走到哪一种结果。',
        [...limits, exact ? '同文件匹配仍须核实运行时覆盖。' : '候选按名称和可见参数形状收窄。实际绑定与同名歧义仍须核实。'],
        { anotherStart, opposite: unique[0], scope: scope.key, unopened: strength >= 2 && peers.length === 1 &&
          !!call.fact && !previousBinding(scope, call.target.split('.')[0]!, call.fact) && !scope.entry?.parameters?.some(row => row.split(/[^\p{L}\p{N}_$]+/u).includes(call.target)) &&
          unique.every(target => target === next || target === guard || !covered(target)) ? { name: call.target, at, from: exact ? undefined : candidate.entry! } : undefined });
    }
  }

  const byField = new Map<string, Group[]>();
  for (const group of groups) for (const field of group.fields.keys()) {
    const entries = byField.get(field) ?? [];
    entries.push(group);
    byField.set(field, entries);
  }
  const byPair = new Map<string, Group[]>();
  function paired(first: string, second: string) {
    const key = canonical([first, second].sort());
    const earlier = byPair.get(key);
    if (earlier) return earlier;
    const candidates = byField.get(first)!;
    const other = byField.get(second)!;
    const matches = (candidates.length <= other.length ? candidates : other).filter(group => group.fields.has(first) && group.fields.has(second));
    const novel = matches.filter(group => !seen(group.fields.get(first)!) || !seen(group.fields.get(second)!));
    const best = twoDistinct(novel, value => value.scope.key);
    // Two different scopes suffice: at most one is the scope the author is already investigating.
    const alternate = best.length < 2 ? matches.find(value => value.scope !== best[0]?.scope) : undefined;
    if (alternate) best.push(alternate);
    byPair.set(key, best);
    return best;
  }
  for (const group of groups) {
    const fields = [...group.fields.keys()].filter(field => byField.get(field)!.length > 1);
    const contexts = new Set<UseCheckProbeSite>();
    for (const field of fields) {
      const start = group.fields.get(field)!;
      if (!seen(start) || contexts.has(start)) continue;
      const peer = fields.find(other => other !== field && paired(field, other).some(candidate => candidate.scope !== group.scope));
      if (!peer) continue;
      contexts.add(start);
      const offer = (alternative: Group) => {
        if (alternative.scope === group.scope) return false;
        const other = group.fields.get(peer)!;
        const witness = other === start ? [] : [other];
        const opposite = groupMaterial(alternative, field, peer, site, 3 - witness.length);
        const slots = 3 - opposite.length;
        const local = group.writes && slots >= 2 ? groupMaterial(group, field, peer, site, slots)
          .filter(at => at.lines !== start.lines) : witness;
        return add('alternative', start, [...local, ...opposite], 59, [group.scope.key, alternative.scope.key, [field, peer].sort()],
          '另一处共同产出同组字段', '并读同次参数或同一对象上的写入，核两个产出处各自使用的对象、条件以及结果的去向。',
          ['共同字段组提供取材线索。用途是否相同、是否实际切换到该实现仍需核实。'], { opposite: opposite[0] });
      };
      const representatives = paired(field, peer);
      if (!representatives.map(offer).some(Boolean) && excludeIds?.size) {
        const samePair = byField.get(field)!;
        samePair.some(candidate => candidate.fields.has(peer) && !representatives.includes(candidate) && offer(candidate));
      }
    }
  }

  for (const scope of namedScopes) {
    const start = starts.get(scope.key);
    if (!start) continue;
    const entry = scope.entry!;
    for (const call of callersByName.get(leaf(entry.name!)) ?? []) {
      if (call.scope === scope) continue;
      const strength = bindingStrength(call, entry);
      if (strength < 0 || seen(call.at) && (!call.next || seen(call.next)) && (!call.guard || seen(call.guard))) continue;
      if (strength < 4 && definitionsByName.get(leaf(entry.name!))?.some(candidate =>
        candidate !== scope && bindingStrength(call, candidate.entry!) > strength)) continue;
      const combined = call.check && contiguous(call.at, call.check, '调用及对返回值的检查');
      const targets = [combined ?? call.at, call.next, call.guard ?? call.check].flatMap(at => at ? [at] : []);
      add('caller', start, targets, 60 + strength * 3 + call.consequence, [entry.id, call.row.id], '从实现反查返回值的实际用处',
        '并读候选调用、进入条件及返回值的后续使用，核哪些调用者会继续创建、投递或作出判断。',
        [...limits, '上层调用与同一实现的递归调用未作为新的使用方。'], { opposite: targets[0] });
    }
  }
  // A contrast read in full has nothing left to open. Another cited action still lacks its own implementation, so that one goes first.
  const effects = kept.get('effect');
  const lead = effects?.[0];
  // A telling name is also followed through the originals that share it, so a plain one has more need of this place.
  const turn = lead?.read && unopened.sort((a, b) => Number(followed(a.call.name)) - Number(followed(b.call.name)) || compare(a.row, b.row))
    .find(({ row, call }) => row.scope !== lead.scope && (!call.from || takes?.(call.at, call.name, call.from)))?.row;
  if (turn) kept.set('effect', [turn, { ...lead, yields: true }, ...effects!.filter(row => row !== lead && row !== turn)]);
  const ordered = [...kept.values()].map(rows => rows[0]!).sort(compare);
  return [...ordered, ...[...kept.values()].flatMap(rows => rows.slice(1)).sort(compare)];
}
