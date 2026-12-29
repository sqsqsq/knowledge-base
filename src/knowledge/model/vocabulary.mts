import { object, scalar } from './semantics.mjs';

const objectTypes = ['BusinessObject', 'Object', 'Capability', 'Scenario', 'Actor', 'Contract', 'Message', 'Event'] as const;
const relations = ['uses', 'references', 'reads', 'writes', 'constrains', 'implements', 'converts', 'observes', 'supersedes'] as const;
type ObjectType = typeof objectTypes[number];
type Relation = typeof relations[number];
export type Vocabulary = { version: string; types?: Record<string, ObjectType>;
  relations?: Record<string, { as: Relation; from: ObjectType[]; to: ObjectType[] }> };

const term = (value: string) => /^[\p{L}\p{N}_-]+:[\p{L}\p{N}_.-]+$/u.test(value);
const registered = <T extends string>(options: readonly T[], value: unknown): value is T => options.includes(value as T);

export function vocabulary(value: unknown): Vocabulary | undefined {
  if (value === undefined) return;
  if (!object(value) || typeof value.version !== 'string' || !scalar(value.version) ||
      Object.keys(value).some(key => !['version', 'types', 'relations'].includes(key)) ||
      value.types !== undefined && (!object(value.types) || Object.entries(value.types)
        .some(([name, type]) => !term(name) || !registered(objectTypes, type))) ||
      value.relations !== undefined && (!object(value.relations) || Object.entries(value.relations).some(([name, mapping]) =>
        !term(name) || !object(mapping) || Object.keys(mapping).some(key => !['as', 'from', 'to'].includes(key)) ||
        !registered(relations, mapping.as) || ![mapping.from, mapping.to].every(types =>
          Array.isArray(types) && types.length && types.every(type => registered(objectTypes, type)))))) {
    throw new Error('Invalid installed semantics vocabulary');
  }
  return value as Vocabulary;
}

export const objectTypeNames = (dictionary?: Vocabulary) => [...objectTypes, ...Object.keys(dictionary?.types ?? {})];

export function objectType(raw: string, dictionary?: Vocabulary) {
  if (registered(objectTypes, raw)) return { value: raw };
  if (dictionary?.types && Object.hasOwn(dictionary.types, raw)) {
    return { value: dictionary.types[raw]!, term: { version: dictionary.version, name: raw } };
  }
}

export function relation(raw: string, from: string, to: string, dictionary?: Vocabulary) {
  if (registered(relations, raw)) return { value: raw };
  if (dictionary?.relations && Object.hasOwn(dictionary.relations, raw)) {
    const entry = dictionary.relations[raw]!;
    if (entry.from.includes(from as ObjectType) && entry.to.includes(to as ObjectType)) {
      return { value: entry.as, term: { version: dictionary.version, name: raw } };
    }
  }
}
