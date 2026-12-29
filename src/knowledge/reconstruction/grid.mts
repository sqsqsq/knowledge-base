import { calculations } from './calculations.mjs';
import type { Condition, Row } from './inventory.mjs';
import type { Answer, Branch, Cell, Frame, Point, RangeCell, Rule, Values } from './rules.mjs';
import { canonical } from '../../shared/values.mjs';
import { all, sortScalars } from '../model/semantics.mjs';
import { intersect } from '../judgment/conditions.mjs';
import { cellPredicate, splitConditions, validRange, type NumericCondition } from '../model/numeric-conditions.mjs';

export type Action = { name: string; on: string; axes: Record<string, Condition>; evidence: string[]; differences: string[] };
export type BranchRef = { rule: Rule; branch: Branch; issue?: string };
export const asList = <T,>(value: T | T[]): T[] => Array.isArray(value) ? value : [value];
export const domain = (definition: Condition) => [...new Set([...definition.named, ...(definition.rest ? [definition.rest] : [])])];

export function actions(inventory: Row[]): Action[] {
  const declared = inventory.filter(row => row.kind === 'event' && row.conditions && !Array.isArray(row.conditions));
  const stored = new Map<string, Record<string, Condition>>();
  const groups = new Map<string, Action>();
  function include(axes: Record<string, Condition>, name: string, definition: Condition, group: Action) {
    const old = axes[name];
    if (!old) {
      axes[name] = definition;
      return;
    }
    const values = sortScalars([...new Set([...domain(old), ...domain(definition)])]);
    const same = JSON.stringify(sortScalars(domain(old))) === JSON.stringify(sortScalars(domain(definition))) &&
      old.of === definition.of && old.rest === definition.rest && canonical(old.range) === canonical(definition.range);
    if (!same) group.differences.push(name + ' 值域不一致，按并集列格');
    axes[name] = {
      named: values, of: old.of ?? definition.of, range: old.range ?? definition.range,
      unseen: [...new Set([...old.unseen ?? [], ...definition.unseen ?? []])].filter(value => !values.includes(value)),
    };
  }
  for (const row of declared) {
    const key = JSON.stringify([row.on, row.name]);
    const group: Action = groups.get(key) ?? {
      name: row.name!, on: row.on!, evidence: [], axes: Object.create(null), differences: [],
    };
    groups.set(key, group);
    group.evidence.push(...row.evidence);
    const axes = stored.get(row.on!) ?? Object.create(null);
    for (const [name, definition] of Object.entries(row.conditions! as Record<string, Condition>)) {
      if (definition.of) include(axes, name, definition, group);
      else include(group.axes, name, definition, group);
    }
    stored.set(row.on!, axes);
  }
  return [...groups.values()].map(group => ({ ...group, axes: { ...stored.get(group.on), ...group.axes } }));
}

export function states(inventory: Row[], owner: string, event?: string) {
  const definitions = inventory.filter(row => row.kind === 'state' && row.owner === owner &&
    (!event || !row.forEvent || row.forEvent === event));
  const values = definitions.flatMap(row => row.values ?? []);
  const legacy = definitions.some(row => row.scope === undefined && row.values?.length);
  return [...new Set([...legacy ? ['NONE'] : [], ...values])];
}

function inCell(numeric: NumericCondition, cell: RangeCell | undefined) {
  return cell?.field === numeric.field && cell.unit === numeric.bounds[0]!.unit &&
    intersect(all(cellPredicate(cell), ...numeric.bounds.map(bound => ({ [numeric.field]: bound })))).state === 'yes';
}

export function matches(when: Values, point: Point) {
  const parts = splitConditions(when);
  return !!parts && Object.entries(parts.enums).every(([key, value]) => asList(value).includes(point.when[key]!)) &&
    (!parts.numeric || inCell(parts.numeric, point.range));
}

function rangeCells(action: Action, predicates: Values[]) {
  const definitions = Object.entries(action.axes).filter(([, axis]) => axis.range !== undefined);
  if (!definitions.length) return [];
  const [field, axis] = definitions[0]!;
  const range = axis.range;
  if (definitions.length !== 1 || !validRange(range)) return;
  const { unit, min, max } = range;
  const candidates = [min, max, ...predicates.flatMap(when => {
    const numeric = splitConditions(when)?.numeric;
    return numeric?.field === field && numeric.bounds[0]!.unit === unit ? numeric.bounds.map(bound => bound.value) : [];
  })];
  const cut = [...new Set(candidates.filter((value): value is number => value !== undefined &&
    (min === undefined || value >= min) && (max === undefined || value <= max)))].sort((a, b) => a - b);
  const cells: RangeCell[] = [];
  let lower = min;
  for (const upper of cut) {
    if (lower !== upper) cells.push({ field, unit, lower, upper });
    cells.push({ field, unit, lower: upper, upper });
    lower = upper;
  }
  if (!cut.length || max === undefined) cells.push({ field, unit, lower });
  return cells;
}

function enumerate(action: Action, controls: string, values: string[], ranges: RangeCell[]) {
  const axes = Object.entries(action.axes).filter(([, axis]) => !axis.range);
  const count = axes.reduce((size, [, axis]) => size * domain(axis).length,
    Math.max(values.length, 1) * Math.max(ranges.length, 1));
  if (!count || count > 4096) return undefined;
  let points: Point[] = (values.length ? values : [undefined]).map(state => ({
    controls, event: action.name, state, when: {},
  }));
  for (const [key, axis] of axes) {
    points = points.flatMap(point => domain(axis).map(value => ({
      ...point, when: { ...point.when, [key]: value },
    })));
  }
  return ranges.length ? points.flatMap(point => ranges.map(range => ({ ...point, range }))) : points;
}

export function grid(inventory: Row[], branches: BranchRef[], cells: Cell[], frame: Frame) {
  const counts = { answered: 0, unchecked: 0, unexplained: 0, unreachable: 0, conflict: 0 };
  const holes: Point[] = [];
  const conflicts: (Point & { branches: string[] })[] = [];
  const unexplained: (Point & { why: string })[] = [];
  const unreachable: (Point & { why: string; evidence: string[] })[] = [];
  const limits: { owner: string; event: string; why: string; numeric?: true }[] = [];
  const answers: Answer[] = [];
  const no_state = branches.filter(({ rule, branch }) => !branch.state && !rule.detail.stateless).map(ref => ref.branch.id);
  const groups = new Map<string, { action: Action; controls: string; refs: BranchRef[]; stage?: string }>();
  const declared = actions(inventory);
  for (const action of declared) {
    const owners = new Set(declared.filter(row => row.name === action.name).map(row => row.on));
    const refs = branches.filter(ref => ref.branch.event === action.name &&
      (owners.size === 1 || ref.rule.detail.controls === action.on));
    const controls = new Set(refs.map(ref => ref.rule.detail.controls));
    if (!controls.size || states(inventory, action.on).length) controls.add(action.on);
    for (const target of controls) {
      const selected = refs.filter(ref => ref.rule.detail.controls === target);
      const stages = new Set(selected.length ? selected.map(ref => ref.branch.stage) : [undefined]);
      for (const stage of stages) {
        const key = canonical([action.on, action.name, target, stage]);
        groups.set(key, { action, controls: target, stage, refs: selected.filter(ref => ref.branch.stage === stage) });
      }
    }
  }
  const engine = calculations(frame);
  const findings = [];
  for (const { action, controls, refs, stage } of groups.values()) {
    for (const why of action.differences) limits.push({ owner: action.on, event: action.name, why });
    for (const [key, axis] of Object.entries(action.axes)) {
      if (axis.unseen?.length) limits.push({
        owner: action.on, event: action.name, why: key + ' 未见取值 ' + axis.unseen.join('、'),
      });
    }
    const original = states(inventory, action.on, action.name);
    const noOriginalState = inventory.some(row => row.kind === 'state' && row.owner === action.on &&
      row.stateless && row.forEvent === action.name && row.evidence.length && row.evidence.every(id => frame.verified.has(id)));
    const stateful = !noOriginalState && original.length > 0 && controls === action.on;
    const stateless = noOriginalState || !stateful && (refs.length ? refs.every(ref => !!ref.rule.detail.stateless) :
      inventory.some(row => row.kind === 'state' && row.owner === action.on && row.stateless &&
        (!row.forEvent || row.forEvent === action.name)));
    const values = stateless ? [] : original;
    const relevantCells = cells.filter(cell => cell.event === action.name && (!cell.controls || cell.controls === controls));
    const ranges = rangeCells(action, [...refs.map(ref => ref.branch.when), ...relevantCells.map(cell => cell.when)]);
    const raw = ranges && (values.length || stateless) && (!ranges.length || !action.differences.length)
      ? enumerate(action, controls, values, ranges) : undefined;
    const useDomain = [...new Set(refs.flatMap(ref => ref.branch.checkedUses ?? ref.rule.detail.checkedUses ?? []))].sort();
    let useAxis = '$use';
    while (Object.hasOwn(action.axes, useAxis)) useAxis += '$';
    let rangeAxis = '$range';
    while (Object.hasOwn(action.axes, rangeAxis)) rangeAxis += '$';
    if (!raw || raw.length * Math.max(useDomain.length, 1) * Math.max(1, refs.length) > 500_000) {
      const numeric = Object.values(action.axes).some(axis => axis.range) ? true as const : undefined;
      limits.push({ owner: action.on, event: action.name, why: '缺少可比的状态或数值域，或组合超过本地检查范围。可按已核范围拆开复查',
        ...(numeric ? { numeric } : {}) });
      continue;
    }
    const scoped = stage ? raw.map(point => ({ ...point, stage })) : raw;
    const points = useDomain.length ? scoped.flatMap(point => useDomain.map(use => ({ ...point, use }))) : scoped;
    for (const ref of refs) {
      if (stateful && !ref.branch.state && !no_state.includes(ref.branch.id)) no_state.push(ref.branch.id);
    }
    const bands = new Map(ranges!.map((range, index) => [range, String(index)]));
    const eligible = refs.filter(({ rule, branch }) => branch.state || !stateful && rule.detail.stateless);
    const rows = eligible.flatMap(({ rule, branch }, index) => {
      const uses = branch.checkedUses ?? rule.detail.checkedUses;
      const when = splitConditions(branch.when);
      if (!when) return [];
      const covered = when.numeric && ranges!.filter(cell => inCell(when.numeric!, cell)).map(cell => bands.get(cell)!);
      if (covered && !covered.length) return [];
      return [{
        id: String(index), when: { ...when.enums, ...(branch.state ? { state: branch.state } : {}),
          ...(uses?.length ? { [useAxis]: uses } : {}), ...(covered ? { [rangeAxis]: covered } : {}) },
        effect: canonical(branch.effect),
      }];
    });
    const finding = rows.length ? engine.matrix(controls, points.map(point => ({
      ...point.when, ...(point.state !== undefined ? { state: point.state } : {}), ...(point.use ? { [useAxis]: point.use } : {}),
      ...(point.range ? { [rangeAxis]: bands.get(point.range)! } : {}),
    })), rows) : undefined;
    if (finding) findings.push(engine.follow(finding));
    for (const [index, point] of points.entries()) {
      const test = finding?.detail.tests?.[index];
      const choices = test?.detail.choices?.map(choice => eligible[Number(choice.id)]!.branch) ?? [];
      const declared = relevantCells.filter(cell => (!cell.state || cell.state.includes(point.state!)) && matches(cell.when, point));
      const proof = declared.find(cell => cell.answer === 'unreachable' && cell.evidence.length &&
        !/本期不做|暂不整理|不在本次范围/.test(cell.why) &&
        cell.evidence.every(id => frame.verified.has(id)));
      if (test?.state === 'conflict' || proof && choices.length) {
        counts.conflict++;
        conflicts.push({ ...point, branches: choices.map(branch => branch.id) });
      } else if (proof) {
        counts.unreachable++;
        unreachable.push({ ...point, why: proof.why, evidence: proof.evidence });
      } else if (declared.length || choices.some(branch => !branch.evidence.every(id => frame.verified.has(id)) ||
          eligible.some(ref => ref.branch === branch && ref.issue))) {
        counts.unexplained++;
        unexplained.push({ ...point, why: declared[0]?.why ??
          eligible.find(ref => choices.includes(ref.branch) && ref.issue)?.issue ?? '证据未核实' });
      } else if (test?.state === 'observed' && choices.length) {
        counts.answered++;
        const branch = choices[0]!;
        answers.push({ ...point, effect: branch.effect, branch: branch.id, evidence: branch.evidence,
          rule: eligible.find(ref => ref.branch === branch)!.rule.subject });
      } else {
        counts.unchecked++;
        holes.push(point);
      }
    }
  }
  return { counts, holes, conflicts, unexplained, unreachable, no_state, limits, answers, findings };
}
