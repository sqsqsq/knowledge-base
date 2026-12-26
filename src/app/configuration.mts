export type Source = { id: string; kind: 'git' | 'directory' | 'managed'; root: string };
export type Knowledge = { id: string; root: string; ref: string };
export type Configuration = { format: 1; sources: Source[]; knowledge?: Knowledge };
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
  const raw = object(value, ['format', 'sources', 'knowledge']);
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
  if (raw.knowledge === undefined) return { format: 1, sources };
  const { id, root, ref } = object(raw.knowledge, ['id', 'root', 'ref']);
  const reference = text(ref);
  if (!reference.startsWith('refs/')) throw new Error('Expected a full Git ref');
  return { format: 1, sources, knowledge: { id: identifier(id), root: path(root), ref: reference } };
}

export function parseInput(input: string): Configuration {
  return configuration(JSON.parse(input));
}

export function parseSaved(input: string): Registration {
  const { workspace, ...mapping } = object(JSON.parse(input), ['format', 'sources', 'knowledge', 'workspace']);
  if (typeof workspace !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(workspace)) {
    throw new Error('Invalid workspace identity');
  }
  return { ...configuration(mapping), workspace };
}
