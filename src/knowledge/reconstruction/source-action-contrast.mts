import { canonical } from '../../shared/values.mjs';
import type { Fact, Row } from './inventory.mjs';
import { argumentValues, conditionSite, factSite, fieldWrite, sameSourceValue, statementBefore, valueOperands } from './source-relation-terms.mjs';

type Binding = { name: string; fact: Fact; value: string; receiverDeclaration?: Fact };
type Path = { action: Fact; values: Map<string, Binding>; key: string };
type Contrast = { action: Fact; guard: Fact; names: string[]; yes: Fact[]; no: Fact[] };

export function* actionContrasts(facts: readonly Fact[], rows: readonly Row[], seen: (fact: Fact) => boolean,
    reaching: (reference: string, action: Fact) => Binding | undefined): Generator<Contrast> {
  const guards = new Map(facts.filter(fact => fact.op === 'guard').map(fact => [fact.id, fact]));
  const returns = Map.groupBy(rows.filter(row => row.kind === 'exit' && row.output), row => row.evidence[0]);
  const assignments = Map.groupBy(facts.filter(fact => fact.op === 'assign' || fact.op === 'write'), factSite);
  const actions = Map.groupBy(facts.filter(fact => fact.when.length &&
    (fact.op === 'call' || fact.op === 'write' || fact.op === 'return' && fact.text !== '隐式结束')), factSite);
  const controls = new Map<string, boolean>();
  function controlled(binding: Fact, guard: Fact, holds: boolean) {
    const place = factSite(binding);
    const predicate = conditionSite(guard);
    const key = canonical([place, predicate, holds]);
    const known = controls.get(key);
    if (known !== undefined) return known;
    const result = (assignments.get(place) ?? [binding]).every(fact => fact.when.some(([id, yes]) => {
      const condition = guards.get(id);
      return yes === holds && condition && conditionSite(condition) === predicate;
    }));
    controls.set(key, result);
    return result;
  }
  function comparable(left: Fact, right: Fact, split: Fact) {
    const known = new Map(left.when.flatMap(([id, holds]) => {
      const guard = guards.get(id);
      return id !== split.id && guard ? [[conditionSite(guard), holds] as const] : [];
    }));
    return right.when.every(([id, holds]) => {
      const guard = guards.get(id);
      const before = guard && known.get(conditionSite(guard));
      return id === split.id || before === undefined || before === holds;
    });
  }

  for (const alternatives of actions.values()) {
    if (alternatives.length < 2) continue;
    const action = alternatives[0]!;
    const active = seen(action);
    const branches = new Map<string, number>();
    for (const variant of alternatives) for (const [id, yes] of variant.when) {
      branches.set(id, (branches.get(id) ?? 0) | (yes ? 2 : 1));
    }
    const splits = new Map([...branches].flatMap(([id, sides]) => {
      const guard = guards.get(id);
      return sides === 3 && guard && (active || seen(guard)) ? [[id, { guard, yes: [] as Path[], no: [] as Path[] }]] : [];
    }));
    if (!splits.size) continue;
    const output = action.op === 'write' ? fieldWrite(action)?.value :
      returns.get(action.evidence[0])?.find(row => row.line === action.line && row.column === action.column)?.output?.text;
    const values = action.op === 'call' ? argumentValues(action.text) ?? [] : output ? [output] : [];
    const references = [...new Set(values.flatMap(valueOperands))];
    if (references.length < 2) continue;

    for (const variant of alternatives) {
      const sides = variant.when.flatMap(([id, holds]) => {
        const split = splits.get(id);
        return split && (holds ? split.yes : split.no).length < 3 ? [{ split, holds }] : [];
      });
      if (!sides.length) continue;
      const reached = references.flatMap(reference => reaching(reference, variant) ?? []);
      if (reached.length < 2) continue;
      for (const { split, holds } of sides) {
        const values = new Map(reached.filter(binding => controlled(binding.fact, split.guard, holds))
          .map(binding => [binding.name, binding]));
        if (values.size < 2) continue;
        const key = canonical([...values].map(([name, binding]) => [name, factSite(binding.fact)]));
        const paths = holds ? split.yes : split.no;
        if (!paths.some(path => path.key === key)) paths.push({ action: variant, values, key });
      }
    }
    for (const { guard, yes, no } of splits.values()) {
      for (const left of yes) for (const right of no) {
        if (!comparable(left.action, right.action, guard)) continue;
        const names = [...left.values.keys()].filter(name => {
          const a = left.values.get(name)!;
          const b = right.values.get(name);
          const declared = a.receiverDeclaration;
          return b && declared?.id === b.receiverDeclaration?.id && (!declared || statementBefore(declared, guard)) &&
            !sameSourceValue(a.value, b.value) && factSite(a.fact) !== factSite(b.fact);
        }).slice(0, 2);
        if (names.length < 2) continue;
        yield { action: left.action, guard, names, yes: names.map(name => left.values.get(name)!.fact),
          no: names.map(name => right.values.get(name)!.fact) };
      }
    }
  }
}
