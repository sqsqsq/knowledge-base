import type { ConventionEvidence, ConventionFrame, Observed, RegistrationTable, Scalar, Value } from '../../ports/conventions.mjs';
import type { ConventionMaterial, ConventionProjection, ConventionSite, ConventionWorkspaceHost,
  WorkspaceConventionFrame } from '../../ports/convention-workspace.mjs';
import { canonical, digest, Problem } from '../../shared/values.mjs';

const id = (value: unknown) => digest(canonical(value));
const known = <T,>(value: T, evidence: string[]): Observed<T> => ({ state: 'known', value, evidence });
const scalar = (value: unknown): value is Scalar => value === null || typeof value === 'boolean' ||
  typeof value === 'string' || typeof value === 'number' && Number.isFinite(value);
const value = (item: unknown): item is Value => Array.isArray(item) ? item.every(scalar) : scalar(item);

function observedFields(site: ConventionSite): Record<string, Observed<Value>> {
  if (site.route === 'native') {
    const row = site.native;
    const entries = 'kind' in row ? { name: row.name, entry: row.entry, uses: row.uses, parameters: row.parameters,
      keys: row.keys, result: row.result } : { operation: row.op, entry: row.entry };
    return Object.fromEntries(Object.entries(entries).flatMap(([field, item]) =>
      item !== undefined ? [[field, known(item, [site.evidence])]] : []));
  }
  if (site.route !== 'managed' || site.local.material && site.local.material !== 'production') return {};
  const fact = site.local.fact;
  const entries = fact.kind === 'registration' ? {
    observedKey: fact.key, declarationKey: fact.role === 'declare' ? fact.key : undefined,
    registrationRole: fact.role, observedTarget: fact.target,
  } : { ...fact };
  return Object.fromEntries(Object.entries(entries).flatMap(([field, item]) =>
    value(item) ? [[field, known(item, [site.evidence])]] : []));
}

export function projectConventionFrame(material: ConventionMaterial, adapter: ConventionWorkspaceHost['projection'],
    complete: (sources: readonly string[]) => boolean, snapshots: unknown): WorkspaceConventionFrame {
  const { site, pin } = material;
  const evidence = new Map(material.evidence.map(row => [row.id, row]));
  const fields = { ...observedFields(site) };
  let unit = id(['local-observation', pin.workspace, pin.task, site.id]);
  let context: Record<string, Observed<Scalar>> = {};
  let tables: Record<string, RegistrationTable> = {};
  let projected: ConventionProjection | undefined;
  if (adapter) {
    if (!adapter.version) throw new Problem('invalid_arguments', '受管运行单元解释器缺少版本');
    projected = adapter.observe(structuredCloneMaterial(material));
  }
  if (adapter && projected) {
    if (!projected.unit || !Array.isArray(projected.dimensions) ||
        !projected.dimensions.every(name => typeof name === 'string' && name)) {
      throw new Problem('unavailable', '受管解释器未固定运行单元或条件维度');
    }
    unit = projected.unit;
    const permissible = new Set(material.evidence.map(row => row.id));
    function proof(refs: readonly string[], detail: unknown) {
      if (!Array.isArray(refs) || !refs.length || refs.some(ref => !permissible.has(ref))) return;
      const parents = [...new Set(refs)].sort();
      const reference = id(['managed-projection', pin.processing, adapter!.version, unit, detail, parents]);
      evidence.set(reference, { id: reference, route: 'managed', parents });
      return reference;
    }
    function projectedValue<T extends Value>(input: Observed<T> | undefined, label: unknown, accepts: (item: unknown) => boolean):
        Observed<T> {
      if (!input) return { state: 'unchecked' };
      if (input.state !== 'known') return ['unknown', 'unchecked', 'restricted'].includes(input.state) ? input : { state: 'unknown' };
      const ref = accepts(input.value) && proof(input.evidence, [label, input.value]);
      return ref ? known(input.value, [ref]) : { state: 'unknown' };
    }
    const names = [...new Set([...projected.dimensions, ...Object.keys(projected.context)])].sort();
    context = Object.fromEntries(names.map(name => [name, projectedValue(
      Object.hasOwn(projected.context, name) ? projected.context[name] : undefined, ['context', name], scalar)]));
    for (const [name, input] of Object.entries(projected.fields ?? {})) {
      Object.defineProperty(fields, name, { value: projectedValue(input, ['field', name], value), enumerable: true });
    }
    const checkedScopes = new Map<string, boolean>();
    function checked(sources: readonly string[]) {
      const key = canonical([...new Set(sources)].sort());
      if (!checkedScopes.has(key)) checkedScopes.set(key, complete(sources));
      return checkedScopes.get(key)!;
    }
    function inScope(reference: string, sources: readonly string[]): boolean {
      const item = evidence.get(reference);
      return !!item && ('origin' in item ? sources.includes(item.at.source) : item.parents.every(parent => inScope(parent, sources)));
    }
    tables = Object.fromEntries(Object.entries(projected.tables ?? {}).map(([name, table]) => {
      const { closure } = table;
      const rows = table.rows.flatMap(row => {
        if (!row.id || !Array.isArray(row.key) || !row.key.length || !row.key.every(scalar) || !value(row.value)) return [];
        const ref = proof(row.evidence, ['table', name, row.id, row.key, row.value]);
        return ref ? [{ ...row, evidence: [ref] }] : [];
      });
      const closureRefs = closure && [...closure.enumeration, ...closure.selection, ...closure.exceptions];
      const covers = closure && closureRefs && closure.enumeration.length && closure.selection.length &&
        closure.exceptions.length && rows.length === table.rows.length &&
        [...closureRefs, ...rows.flatMap(row => row.evidence)].every(ref => inScope(ref, closure.sources)) &&
        checked(closure.sources);
      const receipt = covers && proof(closureRefs, ['closure', name, closure.sources, rows, snapshots]);
      const coverage: RegistrationTable['coverage'] = receipt ? known('complete', [receipt]) : { state: 'unknown' };
      return [name, { rows, coverage }];
    }));
  }
  const frame: ConventionFrame = {
    task: pin.task, site: site.id, processing: pin.processing, unit, context, fields, tables,
    evidence: [...evidence.values()].sort((a, b) => a.id < b.id ? -1 : 1),
  };
  return { pin, frame, material: id([pin, adapter?.version, snapshots, frame]) };
}

function structuredCloneMaterial(material: ConventionMaterial): ConventionMaterial {
  const { read, ...data } = material;
  return { ...structuredClone(data), read };
}
