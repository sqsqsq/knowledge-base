import { registered } from '../knowledge/domain/statement.mjs';
import type { AuthoringIdentity } from '../ports/authoring.mjs';

export type Source = { id: string; kind: 'git' | 'directory' | 'managed'; root: string };
export type Knowledge = { id: string; root: string; ref: string };
export type Configuration = { format: 1; sources: Source[]; knowledge?: Knowledge;
  authoring?: { identity: AuthoringIdentity } | null; domain?: DomainPolicy | null };
/** Where K's owners decide on judgements about objects, and for which business scopes this workspace may prepare them. */
export type DomainPolicy = { review: string; spaces: string[] };
export type Registration = Configuration & { workspace: string };

function object(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !keys.includes(key))) {
    throw new Error('Invalid configuration shape');
  }
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  if (typeof value !== 'string' || !value || value.trim() !== value || /[\x00-\x1f]/.test(value)) {
    throw new Error('Invalid configuration field');
  }
  return value;
}

function identifier(value: unknown) {
  const id = text(value);
  if (/[?\uFFFD]/.test(id)) throw new Error('Damaged identifier');
  return id;
}

function path(value: unknown) {
  const root = text(value);
  if (/^[A-Za-z]:(?![\\/])/.test(root)) throw new Error('Drive-relative path');
  return root;
}

function configuration(value: unknown): Configuration {
  const raw = object(value, ['format', 'sources', 'knowledge', 'authoring', 'domain']);
  if (raw.format !== 1 || !Array.isArray(raw.sources)) throw new Error('Invalid format or sources');
  const sources: Source[] = raw.sources.map(value => {
    const { id, kind, root } = object(value, ['id', 'kind', 'root']);
    if (kind === 'managed') {
      if (root !== undefined && root !== '') throw new Error('Managed source has no local path');
      return { id: identifier(id), kind, root: '' };
    }
    if (kind !== 'git' && kind !== 'directory') throw new Error('Unknown source kind');
    return { id: identifier(id), kind, root: path(root) };
  });
  if (new Set(sources.map(source => source.id)).size !== sources.length) {
    throw new Error('Duplicate source');
  }
  const result: Configuration = { format: 1, sources };
  if (raw.knowledge !== undefined) {
    const { id, root, ref } = object(raw.knowledge, ['id', 'root', 'ref']);
    const reference = text(ref);
    if (!reference.startsWith('refs/')) throw new Error('Expected a full Git ref');
    result.knowledge = { id: identifier(id), root: path(root), ref: reference };
  }
  if (raw.authoring === null) result.authoring = null;
  else if (raw.authoring !== undefined) {
    const { identity } = object(raw.authoring, ['identity']);
    const { strategy, namespace, period } = object(identity, ['strategy', 'namespace', 'period']);
    if (strategy !== 'anchored-local/1' || !result.knowledge) throw new Error('Invalid authoring identity policy or missing K');
    result.authoring = { identity: { strategy, namespace: identifier(namespace), period: identifier(period) } };
  }
  if (raw.domain === null) result.domain = null;
  else if (raw.domain !== undefined) {
    const { review, spaces } = object(raw.domain, ['review', 'spaces']);
    if (!result.knowledge || !Array.isArray(spaces) || !spaces.length) throw new Error('Invalid domain policy or missing K');
    const unusable = spaces.filter(space => !registered(space));
    if (unusable.length) throw new Error('Invalid domain scope. Use letters, digits and _ . : / - only: ' + unusable.join(', '));
    result.domain = { review: identifier(review), spaces };
  }
  return result;
}

export function parseInput(input: string): Configuration {
  return configuration(JSON.parse(input));
}

export function parseSaved(input: string): Registration {
  const { workspace, ...mapping } = object(JSON.parse(input), ['format', 'sources', 'knowledge', 'authoring', 'domain', 'workspace']);
  if (typeof workspace !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(workspace)) {
    throw new Error('Invalid workspace identity');
  }
  return { ...configuration(mapping), workspace };
}
