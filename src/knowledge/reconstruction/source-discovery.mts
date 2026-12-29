import type { UseCheckPosition, UseCheckProbeSite, UseCheckSourceProbe } from '../../ports/use-check.mjs';
import { canonical, canonicalDigest, digest } from '../../shared/values.mjs';
import { exitAlternatives, sourceLines } from './exploration.mjs';
import type { Fact, Row, Scan } from './inventory.mjs';
import type { Expression } from './model.mjs';
import { sourceRelations, type Takes } from './source-relations.mjs';
import { anchorPreference, readPositions, type SourceAnchorHints } from './source-relation-terms.mjs';
import { lineSpan, sourceWindowInput, sourceWindows, type SourceWindow } from './source-windows.mjs';
export { lineSpan } from './source-windows.mjs';
export type { SourceAnchorHints } from './source-relation-terms.mjs';

type Excerpt = { position: UseCheckPosition; content: string; ref?: string };
type Probe = UseCheckSourceProbe;
type Ranked = Probe & { priority: number; joint?: true; yields?: true };
type Ranking = { items: Ranked[]; excludeIds?: ReadonlySet<string> };
type Located = { source?: string; path?: string; evidence: string[] };
type Scope = { start: Row | Fact; rows: Row[]; facts: Fact[]; priority: number };
type Site = (point: Located, role: string) => UseCheckProbeSite | undefined;
const rawLimit = 12;
const scopeLimit = 24;
const staticLimit = 6;
const actions = new Set(['write', 'call']);
const terminals = new Set(['return', 'raise', 'continue', 'break']);
const sameFile = (a: UseCheckPosition, b: UseCheckPosition) => a.source === b.source && a.path === b.path && a.snapshot === b.snapshot;
const fileKey = (value: { source?: string; path?: string }) => canonical([value.source, value.path]);
type ScopePoint = { source?: string; path?: string; entry?: string; origin?: string };
const scopeKey = (value: ScopePoint, origin = value.origin) => canonical([value.source, value.path, value.entry, origin]);
const entryKey = (value: ScopePoint) => canonical([value.source, value.path, value.entry]);

function add(target: Ranking, limit: number, priority: number, key: string,
    reason: string, distinction: string, sites: (UseCheckProbeSite | undefined)[], limitations: string[]) {
  if (sites.some(site => !site)) return;
  const located = sites as UseCheckProbeSite[];
  const id = canonicalDigest(['source-probe/1', key, located.map(({ ref: _, role: _label, ...site }) => site).map(canonical).sort()]);
  if (target.excludeIds?.has(id) || target.items.some(probe => probe.id === id)) return;
  target.items.push({ id, probe: { reason, distinction, sites: located, limitations }, priority });
  target.items.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
  if (target.items.length > limit) target.items.pop();
}

const staticLimits = ['静态局部行为。实际输入、装配和运行结果仍须核实。'];

function rawProbe(result: Ranking, position: UseCheckPosition, window: SourceWindow, bonus = 0, ref?: string) {
  const at = (lines: string, role: string) => ({ source: position.source, path: position.path, snapshot: position.snapshot,
    version: position.version, lines, role, ...(lines === position.lines && position.digest ? { digest: position.digest, ref } : {}) });
  const label = window.kind === 'table' ? '表格及其限定' : window.kind === 'action' ? '动作附近原文' : '实质原文段落';
  add(result, rawLimit, window.relevance + bonus, window.kind, label,
    window.kind === 'table' ? '并读表头与行段，核适用对象、例外和前后步骤。' : '核对这段材料中的动作、条件或适用范围。',
    [at(window.lines, '原文'), ...(window.header ? [at(window.header, '表头')] : [])],
    [window.relevance ? '词面和原文结构用于定位，业务含义、材料效力和执行情况待核。' :
      '与原题的词面关联有限。此处提供可读入口，适用范围待核。']);
}

function originalBranches(result: Ranking, excerpt: Excerpt, firstLine: number) {
  const lines = sourceLines(excerpt.content).slice(0, 96);
  const guard = /^(\s*)if(?:\s*\(.+\)\s*\{|\s+.+:)\s*$/u;
  const otherArm = /^(\s*)(?:\}\s*)?else\s*[:{]\s*$/u;
  const effect = /^\s*[$\p{L}_][$\p{L}\p{N}_]*(?:(?:\.[\w$]+|\[[^\]\r\n]+\])+\s*=(?!=)|(?:\.[\w$]+|\[[^\]\r\n]+\])*\s*\()/u;
  for (const [index, text] of lines.entries()) {
    const indent = guard.exec(text)?.[1];
    if (indent === undefined || text.length > 560) continue;
    let left = -1;
    let alternative = -1;
    let right = -1;
    let returned = -1;
    for (let next = index + 1; next < Math.min(index + 13, lines.length); next++) {
      const line = lines[next]!;
      if (!line.trim()) continue;
      if (otherArm.exec(line)?.[1] === indent && alternative < 0 && left >= 0) {
        alternative = next;
        continue;
      }
      const depth = /^\s*/.exec(line)![0];
      if (depth.length <= indent.length) {
        if (line.trim() === '}' && right >= 0) continue;
        if (right >= 0 && /^\s*return\b/u.test(line)) returned = next;
        break;
      }
      if (line.length <= 560 && effect.test(line)) {
        if (alternative >= 0 && right < 0) right = next;
        else if (alternative < 0 && left < 0) left = next;
      }
    }
    if (left < 0 || right < 0 || lines[left]!.trim() === lines[right]!.trim()) continue;
    const point = (line: number, role: string) => ({ ...excerpt.position, role,
      lines: `${firstLine + line}-${firstLine + line}`, digest: digest(lines[line]!) });
    add(result, rawLimit, 1000, 'original-branches', '实际所读行段含两侧动作',
      '把条件、两处动作原文及后续结果并读，核对哪一项会改变动作。',
      [point(index, '条件原文'), point(left, '一侧动作原文'), point(alternative, '另一侧原文'), point(right, '另一侧动作原文'),
        ...returned >= 0 ? [point(returned, '后续返回原文')] : []],
      ['依据本次片段的文字和排布定位。作用域、执行条件和实际去向待核。']);
    return;
  }
}

function pureBoolean(expression: Expression | undefined, names: Set<string>): ((inputs: Record<string, boolean>) => boolean) | undefined {
  if (!expression) return;
  const { kind, op, parts = [], scalar, text } = expression;
  if (kind === 'name' && /^[$\p{L}_][$\p{L}\p{N}_]*$/u.test(text)) {
    names.add(text);
    return inputs => inputs[text]!;
  }
  if (kind === 'literal' && typeof scalar === 'boolean') return () => scalar;
  const and = op === 'and' || op === '&&';
  const or = op === 'or' || op === '||';
  const not = op === 'not';
  if (!(and || or || not) || (not ? parts.length !== 1 : parts.length < 2)) return;
  const members = parts.map(part => pureBoolean(part, names));
  if (members.some(part => !part)) return;
  return inputs => not ? !members[0]!(inputs) : and ? members.every(part => part!(inputs)) : members.some(part => part!(inputs));
}

function localInputs(guard: Fact, guards: ReadonlyMap<string, Fact>) {
  const names = new Set<string>();
  const evaluate = pureBoolean(guard.predicate, names);
  const keys = [...names];
  if (!evaluate || keys.length < 2 || keys.length > 4 || keys.some(key => key.length > 48)) return '';
  const premises = guardPremises(guard, guards).flatMap(([id, expected]) => {
    const outerNames = new Set<string>();
    const test = pureBoolean(guards.get(id)?.predicate, outerNames);
    return test && [...outerNames].every(name => names.has(name)) ? [{ test, expected }] : [];
  });
  const permitted = (values: Record<string, boolean>) => premises.every(({ test, expected }) => test(values) === expected);
  let strongest: { values: Record<string, boolean>; changes: { name: string; value: boolean }[] } | undefined;
  for (let bits = 0; bits < 2 ** keys.length; bits++) {
    const values = Object.fromEntries(keys.map((key, index) => [key, !!(bits & (1 << index))]));
    if (!permitted(values) || !evaluate(values)) continue;
    const changes = keys.flatMap(name => {
      const value = !values[name];
      const peer = { ...values, [name]: value };
      return permitted(peer) && !evaluate(peer) ? [{ name, value }] : [];
    });
    if (changes.length > (strongest?.changes.length ?? 0)) strongest = { values, changes };
  }
  if (!strongest) return '';
  const show = ([name, value]: [string, boolean]) => `${name}=${value ? '真' : '假'}`;
  return ` 局部布尔对照：${Object.entries(strongest.values).map(show).join('、')} 时条件成立；分别改动 ${strongest.changes.map(({ name, value }) => show([name, value])).join('、')} 时条件不成立。`;
}

function controls(fact: Fact, row: Pick<Fact, 'when'> | Pick<Row, 'when'>) {
  return fact.when.every(([id, polarity]) => row.when?.some(([other, value]) => id === other && polarity === value));
}

const physicalSite = (fact: Fact) => `${fact.line}:${fact.column}:${fact.end}:${fact.op}`;
const guardSite = (guard: Fact) => `${physicalSite(guard)}:${guard.test ?? guard.text}`;

function pathConditions(facts: Fact[], guards: ReadonlyMap<string, Fact>) {
  const occurrences = Map.groupBy(facts.filter(fact => actions.has(fact.op) || terminals.has(fact.op)), physicalSite);
  const required = (fact: Fact, guard: string, polarity: boolean) => (occurrences.get(physicalSite(fact)) ?? [fact])
    .every(variant => variant.when.some(([id, holds]) => {
      const condition = guards.get(id);
      return holds === polarity && condition && guardSite(condition) === guard;
    }));
  // The same guard can be visited under different earlier branches and have different IDs.
  // A polarity must control the physical action over all its observed path variants.
  return (left: Fact, right: Fact) => {
    for (const [id, polarity] of [...left.when].reverse()) {
      const guard = guards.get(id);
      if (!guard) continue;
      const key = guardSite(guard);
      if (required(left, key, polarity) && required(right, key, !polarity)) return { guard, polarity };
    }
  };
}

function guardPremises(guard: Fact, guards: ReadonlyMap<string, Fact>) {
  const variants = [...guards.values()].filter(other => guardSite(other) === guardSite(guard));
  return guard.when.filter(([id, polarity]) => {
    const parent = guards.get(id);
    return parent && variants.every(other => other.when.some(([candidate, holds]) => {
      const condition = guards.get(candidate);
      return holds === polarity && condition && guardSite(condition) === guardSite(parent);
    }));
  });
}

function guardSites(guard: Fact, guards: ReadonlyMap<string, Fact>, site: Site) {
  return guardPremises(guard, guards).slice(-2).flatMap(([id, yes]) => {
    const outer = guards.get(id);
    const at = outer && site(outer, yes ? '外层条件为真' : '外层条件为假');
    return at ? [at] : [];
  });
}

function callActions(outcome: Row, facts: Fact[]) {
  return facts.filter(fact => actions.has(fact.op) && fact.line <= outcome.line! && controls(fact, outcome));
}

function distinguishingAction(before: Fact[], after: Fact[]) {
  const choices = before.filter(action => !after.some(other =>
    other.line === action.line && other.column === action.column && other.op === action.op));
  return choices.find(fact => fact.op === 'write') ?? choices.find(fact => fact.op === 'call');
}

function equalReturns(result: Ranking, scope: Scope, site: Site, guards: ReadonlyMap<string, Fact>,
    comparePaths: ReturnType<typeof pathConditions>) {
  for (const group of exitAlternatives(scope.rows)) {
    const weight = (row: Row) => row.effects?.writes.length || row.effects?.sends.length ? 2 : row.effects?.calls?.length ? 1 : 0;
    const variants = group.alternatives.map(({ representative }) => representative).filter(row => weight(row))
      .sort((a, b) => weight(b) - weight(a)).slice(0, 12);
    const paths = variants.map(row => ({ row, steps: callActions(row, scope.facts) }));
    for (const [index, { row: first, steps: leftActions }] of paths.entries()) {
      for (const { row: second, steps: rightActions } of paths.slice(index + 1)) {
        const left = distinguishingAction(leftActions, rightActions);
        const right = distinguishingAction(rightActions, leftActions);
        if (!left || !right) continue;
        const difference = comparePaths(left, right);
        if (!difference) continue;
        const { guard, polarity } = difference;
        const places = [site(guard, '区分条件'), site(left, polarity ? '条件为真时的动作' : '条件为假时的动作'),
          site(right, polarity ? '条件为假时的动作' : '条件为真时的动作'), site(first, '返回位置')];
        const otherReturn = site(second, '另一返回位置');
        if (otherReturn?.lines !== places.at(-1)?.lines) places.push(otherReturn);
        add(result, staticLimit, scope.priority + 65, canonical(['equal-return', guard.id, [first.id, second.id].sort(), [left.id, right.id].sort()]),
          '同一活动返回相同而动作不同', '核对两条路径的条件极性、实际写入或调用，以及共同结果。' + localInputs(guard, guards),
          [...places, ...guardSites(guard, guards, site)], staticLimits);
        return;
      }
    }
  }
}

function branches(result: Ranking, scope: Scope, site: Site, guards: ReadonlyMap<string, Fact>,
    comparePaths: ReturnType<typeof pathConditions>) {
  for (const stop of scope.facts.filter(fact => terminals.has(fact.op))) {
    const opposite = scope.facts.find(other => actions.has(other.op) && other.line > stop.line && comparePaths(stop, other));
    const caught = stop.op === 'raise' ? scope.facts.find(fact => fact.op === 'catch' && fact.line > stop.line) : undefined;
    const later = opposite ?? (stop.op === 'raise' ? scope.facts.find(other => actions.has(other.op) &&
      other.line > (caught?.regionEnd ?? stop.line)) : undefined);
    if (!later) continue;
    const controlling = opposite && comparePaths(stop, opposite);
    const label = stop.op === 'raise' ? '抛出点与后续动作' : stop.op === 'continue' ? '跳过当前迭代与后续动作' :
      stop.op === 'break' ? '离开当前循环与后续动作' : '提前返回与另一条路径';
    const places = [site(stop, '控制转移'), site(later, '之后的动作')];
    if (controlling) places.unshift(site(controlling.guard, controlling.polarity ? '转移路径条件为真' : '转移路径条件为假'));
    if (caught && caught.line < later.line) places.push(site(caught, '可能捕获位置'));
    add(result, staticLimit, scope.priority + (controlling ? 48 : 30), canonical([stop.op, stop.id, later.id]), label,
      stop.op === 'raise' ? '核对异常捕获与后续动作的到达条件。' : '核对控制转移的范围，以及另一条路径继续到哪里。',
      [...places, ...controlling ? guardSites(controlling.guard, guards, site) : []], stop.op === 'raise' ?
        ['静态顺序与局部条件可复核。传播、清理和运行结果待核。'] : staticLimits);
  }
}

function valueFlow(result: Ranking, scope: Scope, site: Site) {
  for (const use of scope.rows) {
    if (use.kind !== 'use' || !use.result?.includes(' → ')) continue;
    const label = use.keys?.length ? '参数、选值及结果流向' : '取值的调用和后续用值';
    const [first, ...follow] = use.evidence;
    if (!first || !follow[0]) continue;
    add(result, staticLimit, scope.priority + 37, canonical([use.id, first, follow[0]]), label,
      '从调用结果回查选择、空集和对象来源，再核写入或读取是否使用同一取值。',
      [site({ ...use, evidence: [first] }, '产生取值'), site({ ...use, evidence: [follow[0]] }, '使用取值')], staticLimits);
  }
  const writes = new Map<string, Fact>();
  for (const fact of scope.facts) {
    if (fact.op !== 'write' || !fact.member || !fact.fromMember) continue;
    const key = canonical([fact.member.object, fact.fromMember.object, fact.when]);
    const previous = writes.get(key);
    writes.set(key, fact);
    if (!previous || !previous.member || previous.member.field === fact.member.field ||
        Math.abs(previous.line - fact.line) > 8) continue;
    add(result, staticLimit, scope.priority + 42, canonical(['writes', previous.id, fact.id]),
      '同一写入对象的共同字段', '两处赋值使用同一个读值表达式作为对象。反查取得该对象的选择条件，并核实中间是否换过对象。',
      [site(previous, '一个字段的读写'), site(fact, '另一字段的读写')], staticLimits);
  }
}

function containsCallback(fact: Fact, row: Row) {
  const { line, column } = row;
  if (!line || !column || line < fact.line || line > fact.end || line === fact.line && column <= fact.column) return false;
  const last = sourceLines(fact.text).at(-1);
  return line < fact.end || !!last && column <= last.length + (fact.line === fact.end ? fact.column - 1 : 0);
}

function registrationPairs(result: Ranking, scopes: readonly Scope[], site: Site) {
  const callbacks = Map.groupBy(scopes.flatMap(scope => 'kind' in scope.start && scope.start.how === '回调' ?
    [{ scope, row: scope.start }] : []), ({ row }) => scopeKey({ ...row, entry: owner(row.entry!), origin: undefined }));
  for (const parent of scopes) {
    const nested = callbacks.get(scopeKey({ ...parent.start, origin: undefined }));
    if (!nested || nested.length < 2) continue;
    const assignments = Map.groupBy(parent.facts.filter(fact => fact.op === 'assign' && fact.assignedName), fact => fact.assignedName!);
    for (const [name, variants] of assignments) {
      const initial = variants[0]!;
      if (!/^\s*[^=\s]+\s*=\s*\[/u.test(initial.text) || variants.some(fact => physicalSite(fact) !== physicalSite(initial))) continue;
      const earlier = nested.filter(({ row }) => containsCallback(initial, row));
      if (!earlier.length) continue;
      const appends = new Map(parent.facts.filter(fact => fact.op === 'call' && fact.line >= initial.end &&
        fact.text.startsWith(name) && /^\s*\.\s*push\s*\(/u.test(fact.text.slice(name.length)) &&
        controls(initial, fact)).map(fact => [physicalSite(fact), fact]));
      for (const append of appends.values()) {
        const later = nested.filter(({ row }) => containsCallback(append, row));
        if (!later.length) continue;
        const initialSite = site(initial, '初始登记位置');
        const appendSite = site(append, '追加登记位置');
        if (!initialSite || !appendSite || initialSite.version !== appendSite.version) continue;
        const side = new Map(earlier.flatMap(({ scope }) => scope.rows.map(row => [row, scope] as const)));
        const rows = [...side.keys(), ...later.flatMap(({ scope }) => scope.rows)];
        for (const group of exitAlternatives(rows)) {
          const first = group.alternatives.find(({ representative }) => side.has(representative))?.representative;
          const second = group.alternatives.find(({ representative }) => !side.has(representative))?.representative;
          if (!first || !second) continue;
          const left = side.get(first)!;
          const right = later.find(({ scope }) => scope.rows.includes(second))!.scope;
          const firstActions = callActions(first, left.facts);
          const secondActions = callActions(second, right.facts);
          const firstAction = distinguishingAction(firstActions, secondActions);
          const secondAction = distinguishingAction(secondActions, firstActions);
          if (!firstAction || !secondAction) continue;
          const positions = [site(firstAction, '初始回调动作'), site(first, '初始回调返回'),
            site(secondAction, '追加回调动作'), site(second, '追加回调返回')];
          if (positions.some(position => position?.version !== initialSite.version)) continue;
          add(result, staticLimit, Math.max(parent.priority, left.priority, right.priority, (scopes[0]?.priority ?? 0) - 24) + 80,
            canonical(['registration', initial.id, append.id, first.id, second.id, firstAction.id, secondAction.id]),
            '同一登记容器中的回调返回相同而动作不同', '并读同一容器的初始化、追加位置及两条回调，核对相同返回下不同的写入或调用。',
            [...positions, initialSite, appendSite], ['两处原文位于同一作用域的初始化与追加；登记生效、实际选择和运行结果待核。']);
        }
      }
    }
  }
}

function structured(result: Ranking, scan: Scan, anchors: readonly UseCheckPosition[], goal: string, investigate: boolean,
    preference: ReturnType<typeof anchorPreference>, relation?: string, draftUsed?: readonly UseCheckPosition[], takes?: Takes) {
  const ranges = new Map(scan.ranges.map(range => [fileKey(range), range]));
  const original = new Map(scan.locations.map(ref => [ref.id, ref]));
  const site: Site = (point, role) => {
    const range = ranges.get(fileKey(point));
    if (!range) return;
    for (const ref of point.evidence) {
      const value = original.get(ref);
      if (value?.version && value.digest && value.lines && value.source === point.source && value.path === point.path) {
        const { source, path, version, digest, lines } = value;
        return { source, path, version, digest, lines, snapshot: range.snapshot, ref, role };
      }
    }
  };
  const byFile = Map.groupBy(anchors.flatMap(anchor => {
    const range = ranges.get(fileKey(anchor));
    return range?.snapshot === anchor.snapshot ? [anchor] : [];
  }), fileKey);
  const fromRead = readPositions(anchors);
  const tokens = sourceWindowInput(goal).terms;
  const byName = new Map<string, Scope>();
  const choices: Scope[] = [];
  const missingOrigins = new Set<string>();
  for (const fact of scan.facts) if (!fact.origin && fact.entry && !fact.declaration) missingOrigins.add(entryKey(fact));
  const visibleScopes = new Map<string, { origin: string; version: string; start: number; column: number; end: number }[]>();
  const consequential = new Set<string>();
  for (const row of scan.inventory) {
    if (row.by !== 'scan') continue;
    if (row.when?.length && (row.kind === 'event' && row.effect === 'write' ||
        row.kind === 'exit' && row.effects && (row.effects.writes.length > 0 || row.effects.sends.length > 0))) {
      consequential.add(scopeKey(row));
    }
    if (!row.origin || !row.entry) continue;
    const key = entryKey(row);
    if (!missingOrigins.has(key)) continue;
    const location = site(row, '');
    const span = lineSpan(location?.lines);
    const [start, column] = row.origin.split(':').map(Number);
    if (!location?.version || !span || !start || !column || start > span.line) continue;
    const scopes = visibleScopes.get(key) ?? [];
    const known = scopes.find(scope => scope.origin === row.origin && scope.version === location.version);
    if (known) known.end = Math.max(known.end, span.end);
    else scopes.push({ origin: row.origin, version: location.version, start, column, end: span.end });
    visibleScopes.set(key, scopes);
  }
  function factScope(fact: Fact): string | undefined {
    if (fact.origin) return scopeKey(fact);
    if (fact.declaration) return;
    const scopes = visibleScopes.get(entryKey(fact));
    if (!scopes?.length) return;
    const version = site(fact, '')?.version;
    // A fact without discovery metadata can use an existing scope only within its visible, fixed positions.
    const matches = scopes.filter(scope => scope.version === version && fact.end <= scope.end &&
      (fact.line > scope.start || fact.line === scope.start && fact.column >= scope.column));
    if (matches.length === 1) return scopeKey(fact, matches[0]!.origin);
  }
  if (relation !== undefined) return sourceRelations(scan, anchors, site, scopeKey, factScope, fixedGuard, result.excludeIds, preference, relation);
  const intersecting = new Map<string, Fact>();
  if (byFile.size) for (const fact of scan.facts) {
    const anchored = byFile.has(fileKey(fact)) && site(fact, '');
    if (anchored && fromRead(anchored) === 2) {
      const key = factScope(fact);
      if (key) intersecting.set(key, fact);
    }
  }
  function admit(start: Row | Fact, priority: number) {
    if (choices.length === scopeLimit && priority <= choices.at(-1)!.priority) return;
    choices.push({ start, rows: [], facts: [], priority });
    choices.sort((a, b) => b.priority - a.priority);
    if (choices.length > scopeLimit) choices.pop();
  }
  for (const entry of scan.inventory) {
    if (entry.by !== 'scan' || entry.kind !== 'entry' || !entry.entry) continue;
    const at = site(entry, '入口');
    if (!at) continue;
    const nearby = byFile.has(fileKey(entry));
    const name = entry.name?.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase() ?? '';
    const relevance = [...tokens].filter(token => name.includes(token)).length;
    const hit = intersecting.delete(scopeKey(entry)) || fromRead(at) === 2;
    admit(entry, (hit ? 120 : nearby ? 20 : 0) + Math.min(relevance * 5, 25) + (consequential.has(scopeKey(entry)) ? 26 : 0));
  }
  for (const fact of intersecting.values()) if (site(fact, '实读语句')) admit(fact, 120);
  for (const scope of choices) {
    const key = 'kind' in scope.start ? scopeKey(scope.start) : factScope(scope.start);
    if (key) byName.set(key, scope);
  }
  for (const row of scan.inventory) {
    if (row.by === 'scan') byName.get(scopeKey(row))?.rows.push(row);
  }
  for (const fact of scan.facts) {
    const key = factScope(fact);
    if (key) byName.get(key)?.facts.push(fact);
  }
  for (const scope of choices) {
    const guards = new Map(scope.facts.filter(fact => fact.op === 'guard').map(fact => [fact.id, fact]));
    const comparePaths = pathConditions(scope.facts, guards);
    equalReturns(result, scope, site, guards, comparePaths);
    branches(result, scope, site, guards, comparePaths);
    valueFlow(result, scope, site);
  }
  registrationPairs(result, choices, site);
  endpoints(result, scan, choices, site, factScope);
  declarations(result, scan, choices, site);
  return investigate ? sourceRelations(scan, anchors, site, scopeKey, factScope, fixedGuard, result.excludeIds, preference,
    undefined, draftUsed, takes) : [];
}

const suffix = (name: string) => name.split('.').at(-1)!;
const owner = (name: string) => name.split('.').slice(0, -1).join('.');

type Endpoint = { row: Row; location: UseCheckProbeSite; strength: number };

function retainEndpoint(values: Endpoint[], candidate: Endpoint) {
  if (values.some(value => value.row.id === candidate.row.id)) return;
  values.push(candidate);
  values.sort((a, b) => b.strength - a.strength || a.location.path.localeCompare(b.location.path) ||
    (lineSpan(a.location.lines)?.line ?? 0) - (lineSpan(b.location.lines)?.line ?? 0));
  if (values.length > 3) values.pop();
}

function callStrength(call: Row, definition: Row) {
  const target = call.target!;
  const local = definition.source === call.source && definition.path === call.path;
  if (target === definition.name) return local ? 4 : target.includes('.') ? 1 : 0;
  const scope = owner(call.entry ?? '');
  return scope && /^(?:self|this)\./.test(target) && definition.name === scope + '.' + suffix(target) ?
    local ? 2 : 1 : 0;
}

function fixedGuard(definition: Row, call: Fact, facts: Fact[]) {
  const assign = new Map<string, boolean>();
  for (const { name, value } of call.arguments ?? []) {
    const parameter = typeof name === 'number' ? definition.how !== '方法' ? definition.positional?.[name] : undefined :
      definition.keywords?.includes(name) ? name : undefined;
    if (parameter && typeof value === 'boolean') assign.set(parameter, value);
  }
  if (!assign.size) return;
  for (const fact of facts) {
    if (fact.op !== 'guard') continue;
    const names = new Set<string>();
    const evaluate = pureBoolean(fact.predicate, names);
    if (evaluate && names.size && [...names].every(name => assign.has(name) && !facts.some(other =>
      other.line <= fact.line && (other.assignedName === name || other.op === 'unresolved_assignment')))) {
      return { fact, holds: evaluate(Object.fromEntries(assign)) };
    }
  }
}

function endpoints(result: Ranking, scan: Scan, choices: readonly Scope[], site: Site, factScope: (fact: Fact) => string | undefined) {
  const calls = choices.flatMap(scope => scope.rows.flatMap(row => row.kind === 'use' && row.target ? [{ row, scope,
    location: site(row, '调用'), definitions: [] as Endpoint[] }] : []).filter(item => item.location).slice(0, 6)).slice(0, 16);
  const incoming = choices.flatMap(scope => 'kind' in scope.start && scope.start.name ? [{ scope,
    definition: scope.start, callers: [] as Endpoint[] }] : []).slice(0, 16);
  const byCallName = Map.groupBy(calls, ({ row }) => suffix(row.target!));
  const byDefinitionName = Map.groupBy(incoming, ({ definition }) => suffix(definition.name!));
  const localDefinitions = new Set<string>();
  const namedAt = (row: Row, name: string) => canonical([row.source, row.path, name]);
  for (const row of scan.inventory) {
    if (row.by !== 'scan' || row.kind !== 'entry' || !row.name) continue;
    const name = suffix(row.name);
    if (byDefinitionName.has(name)) localDefinitions.add(namedAt(row, row.name));
    for (const call of byCallName.get(name) ?? []) {
      if (row === call.scope.start) continue;
      const location = site(row, '候选定义');
      if (location) retainEndpoint(call.definitions, { row, location, strength: callStrength(call.row, row) });
    }
  }
  for (const row of scan.inventory) {
    if (row.by !== 'scan' || row.kind !== 'use' || !row.target) continue;
    for (const target of byDefinitionName.get(suffix(row.target)) ?? []) {
      const strength = callStrength(row, target.definition);
      if (strength < 2 && localDefinitions.has(namedAt(row, row.target))) continue;
      const location = site(row, '候选调用方');
      if (location) retainEndpoint(target.callers, { row, location, strength });
    }
  }
  const definitions = new Map(calls.flatMap(({ definitions }) => definitions.length ? [[scopeKey(definitions[0]!.row), [] as Fact[]] as const] : []));
  for (const fact of scan.facts) {
    const key = factScope(fact);
    if (key) definitions.get(key)?.push(fact);
  }
  for (const { row, scope, location, definitions: alternatives } of calls) {
    const call = scope.facts.find(fact => fact.op === 'call' && row.evidence.includes(fact.evidence[0]!) &&
      fact.column === row.column && canonical(fact.when) === canonical(row.when));
    const head = alternatives[0];
    if (!head) {
      if (scope.priority >= 120 && call?.arguments?.length) add(result, staticLimit, scope.priority + 19,
        canonical(['pending-target', row.id]), '调用的另一端待查',
        '从本次调用的目标、接收者和实参另查定义或启用配置。', [location], ['当前获准范围没有选出可核定义。']);
      continue;
    }
    const fixed = call?.arguments?.map(({ name, value }) => `${typeof name === 'number' ? `第 ${name + 1} 个实参` : name}=${JSON.stringify(value)}`).join('、');
    const condition = call && head.strength === 4 && alternatives.filter(candidate => candidate.strength === 4).length === 1 ?
      fixedGuard(head.row, call, definitions.get(scopeKey(head.row)) ?? []) : undefined;
    const guard = condition && site(condition.fact, '候选定义中的受控条件');
    add(result, staticLimit, scope.priority + (fixed ? 45 : 25) + head.strength * 3,
      canonical([row.id, call?.arguments, condition?.fact.id, alternatives.map(item => item.row.id).sort()]),
      fixed ? '调用实参与被调定义' : '调用与另一端的定义',
      fixed ? `此处明确传入 ${fixed}。${guard ? `按候选定义的形参代入，所列条件为${condition.holds ? '真' : '假'}。` : ''}核对实际绑定和可达分支。` :
        '核对接收者、实参、候选定义和启用配置，确认这一端是否接到当前调用。',
      [location, ...alternatives.map(({ location: place, strength }) => ({ ...place, role: strength === 4 ? '静态匹配定义' :
        strength ? '受限定名称候选定义' : '同名候选定义' })), ...guard ? [guard] : []],
      ['静态目标、同作用域接收者和同名候选分别列出。实际绑定、覆盖和运行可达性待核。']);
  }
  for (const { definition, scope, callers } of incoming) {
    if (!callers.length) continue;
    const strength = callers[0]!.strength;
    add(result, staticLimit, scope.priority + (strength ? 38 : 22),
      canonical(['callers', definition.id, callers.map(item => item.row.id).sort()]), '从定义反查调用者',
      '并读调用位置和定义，核不同入口传入的值及当前会到达的分支。',
      [site(definition, '被查定义'), ...callers.map(({ location, strength }) => ({ ...location,
        role: strength === 4 ? '静态匹配调用方' : strength ? '受限定名称候选调用方' : '同名候选调用方' }))], staticLimits);
  }
}

function declarations(result: Ranking, scan: Scan, choices: readonly Scope[], site: Site) {
  const lookups = choices.flatMap(scope => scope.facts.flatMap(fact => fact.op === 'read' && fact.member &&
    ['self', 'this'].includes(fact.member.object) ? [{ fact, scope, declarations: [] as { fact: Fact; strength: number }[] }] : [])
    .slice(0, 4)).slice(0, 16);
  const names = Map.groupBy(lookups, ({ fact }) => fact.member!.field);
  for (const fact of scan.facts) {
    if (!fact.declaration || !site(fact, '候选声明')) continue;
    for (const lookup of names.get(fact.declaration.name) ?? []) {
      const qualified = fact.entry === owner(lookup.fact.entry);
      const strength = qualified ? fileKey(fact) === fileKey(lookup.fact) ? 3 : 2 : 0;
      lookup.declarations.push({ fact, strength });
      lookup.declarations.sort((a, b) => b.strength - a.strength || a.fact.id.localeCompare(b.fact.id));
      if (lookup.declarations.length > 2) lookup.declarations.pop();
    }
  }
  const active = lookups.filter(lookup => lookup.declarations.length).map(lookup => ({ ...lookup, providers: [] as Endpoint[] }));
  const symbols = Map.groupBy(active.flatMap(lookup => lookup.declarations[0]!.fact.declaration!.mentions.map(name => ({ lookup, name }))),
    ({ name }) => suffix(name));
  for (const row of scan.inventory) {
    if (row.kind !== 'entry' || !row.name) continue;
    for (const { lookup, name } of symbols.get(suffix(row.name)) ?? []) {
      const location = site(row, '候选提供者');
      if (!location) continue;
      const declaredIn = lookup.declarations[0]!.fact;
      const sameOwner = row.name === declaredIn.entry + '.' + suffix(name);
      const strength = sameOwner && fileKey(row) === fileKey(declaredIn) ? 3 : row.name === name || sameOwner ? 2 : 0;
      retainEndpoint(lookup.providers, { row, location, strength });
    }
  }
  for (const lookup of active) {
    const main = lookup.declarations[0]!;
    const defined = lookup.providers[0];
    add(result, staticLimit, lookup.scope.priority + 37 + (defined ? 5 : 0) + main.strength,
      canonical(['declaration', lookup.fact.id, ...lookup.declarations.map(item => item.fact.id), defined?.row.id]),
      '从读值处反查同名声明和候选提供者',
      '核对读取对象、声明原文提到的符号以及选择逻辑。声明中的字面引用需要相应装配或绑定才能定位实际提供者。',
      [site(lookup.fact, '读值位置'), ...lookup.declarations.map(({ fact, strength }) =>
        site(fact, strength ? '同作用域字段声明' : '同名候选声明')), ...defined ? [{ ...defined.location,
          role: defined.strength ? '候选提供者' : '同名候选提供者' }] : []],
      ['同名、字面引用和运行时绑定分别核实。']);
  }
}

export function sourceProbes({ goal, anchor, anchors = [], anchorHints, excludeIds, relation, scan, excerpts, limit, takes }: { goal: string; anchor?: UseCheckPosition;
    anchors?: readonly UseCheckPosition[]; anchorHints?: SourceAnchorHints; excludeIds?: ReadonlySet<string>; scan?: Scan;
    relation?: string; excerpts: readonly Excerpt[]; limit: number; takes?: Takes }): Probe[] {
  if (limit <= 0) return [];
  const query = sourceWindowInput(goal);
  const raw: Ranking = { items: [], excludeIds };
  const statics: Ranking = { items: [], excludeIds };
  const positions = [...anchor ? [anchor] : [], ...anchors, ...excerpts.map(excerpt => excerpt.position)];
  const preference = anchorPreference(positions, anchorHints);
  if (relation !== undefined) return scan ? structured(statics, scan, positions, goal, true, preference, relation)
    .slice(0, limit).map(({ id, probe, relation }) => ({ id, probe, relation })) : [];
  let related: Ranked[] = [];
  for (const { position, content, ref } of excerpts) {
    const first = lineSpan(position.lines)?.line ?? 1;
    originalBranches(raw, { position, content }, first);
    for (const window of sourceWindows(content, query, first)) rawProbe(raw, position, window, 6, ref);
  }
  if (scan) {
    for (const { source, path, snapshot, discovery } of scan.ranges) {
      if (discovery?.input !== query.input) continue;
      for (const window of discovery.windows) rawProbe(raw, { source, path, snapshot, version: discovery.version }, window);
    }
    related = structured(statics, scan, positions, goal, anchors.length > 0 || excerpts.length > 0, preference, undefined, anchorHints?.draftUsed, takes);
  }
  const first = statics.items[0];
  const other = raw.items.find(item => !first?.probe.sites.some(site => sameFile(site, item.probe.sites[0]!))) ?? raw.items[0];
  const nextRaw = raw.items.filter(item => item !== other).sort((a, b) =>
    Number(!!other && sameFile(a.probe.sites[0]!, other.probe.sites[0]!)) - Number(!!other && sameFile(b.probe.sites[0]!, other.probe.sites[0]!)));
  const previous = [...first ? [first] : [], ...other ? [other] : [], ...statics.items.slice(1), ...nextRaw];
  const primary = related[0];
  const representatives = [...Map.groupBy(related, row => row.yields ? '' : row.probe.direction).values()].map(rows => rows[0]!);
  const ranked = anchors.length && primary ? [...representatives, ...previous,
    ...related.filter(row => !representatives.includes(row))] : primary && excerpts.length &&
    (primary.joint || !(first?.probe.sites.some(site => site.role === '区分条件') || raw.items[0]?.priority === 1000)) ? [primary, ...previous] : previous;
  // A concrete local choice belongs to this registered read, even when another read can show the same operation.
  const receipt = anchor && !anchors.length && excerpts.length === 1 ? excerpts[0]?.ref : undefined;
  return ranked.slice(0, limit).map(({ id, probe, relation }) => ({
    id: receipt && relation ? canonicalDigest(['source-local-probe/1', receipt, id]) : id, probe, ...relation ? { relation } : {},
  }));
}
