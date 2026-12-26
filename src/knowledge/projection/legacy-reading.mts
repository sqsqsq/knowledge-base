import { canonical, digest } from '../../shared/values.mjs';
import { protocols } from '../../ports/access.mjs';
import type { Manifest, Page, Piece, Request } from '../../ports/legacy-reading.mjs';
import { owners, dependencies, citations } from '../ownership.mjs';
import type { RecordPage } from '../records.mjs';
import { decisionEvidence, semanticClause } from './clauses.mjs';
import { views } from './pages.mjs';

export function restricted(records: RecordPage[], current: RecordPage[], allowed?: string[]) {
  if (!allowed) return records;
  const visible = new Set(allowed);
  const owner = owners([...records, ...current]);
  const references = records.map(row => ({
    row, links: [...dependencies(row), ...citations(row)].map(owner).filter((id): id is string => !!id),
  }));
  let changed = true;
  while (changed) {
    changed = false;
    for (const { row, links } of references) {
      if (visible.has(row.id) && links.some(id => !visible.has(id))) {
        visible.delete(row.id);
        changed = true;
      }
    }
  }
  const hidden = new Set<string>();
  const shared = new Set<string>();
  for (const { row, links } of references) {
    for (const id of links) (visible.has(row.id) ? shared : hidden).add(id);
  }
  return records.filter(row => visible.has(row.id) && (row.type !== 'Evidence' || !hidden.has(row.id) || shared.has(row.id)));
}

function normalized(value: string) {
  return value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

function matches(question: string, record: RecordPage) {
  const query = normalized(question);
  if (!query) return false;
  const names = [record.id, record.name, ...record.aliases ?? []].map(normalized);
  if (names.some(name => name && (query === name || (name.length > 1 && query.includes(name))))) return true;
  const description = normalized([
    ...names, ...record.claims?.flatMap(row => [row.text, row.event, row.label, ...row.depends_on ?? []]) ?? [],
    ...record.fields?.map(field => field.name) ?? [],
  ].join(' '));
  if (query.length < 2) return false;
  for (let index = 0; index < query.length - 1; index++) {
    const part = query.slice(index, index + 2);
    if (/[\p{Script=Han}]{2}/u.test(part) && description.includes(part)) return true;
  }
  return false;
}

export function readRecords(request: Request, snapshot: string | null, all: RecordPage[], current: RecordPage[], allowed?: string[],
    supplied?: ReturnType<typeof views>) {
  const records = restricted(all, current, allowed);
  const registry = new Map(records.map(row => [row.id, row]));
  const owner = owners(records);
  const view = supplied ?? views(records, snapshot);
  const gaps = records.length === all.length ? [] : ['结果受查看范围限制'];
  const base = { providerV: protocols.providerV, requestId: request.requestId, target: request.target, op: request.op, snapshot };
  const missing = new Set<string>();
  const response = (items: object[], extra: string[] = []) => {
    const limitations = [...new Set([...gaps, ...extra, ...missing])];
    return { ...base, status: limitations.length ? 'partial' : items.length ? 'ok' : 'no_match', items, gaps: limitations };
  };
  const ref = (id: string) => snapshot + '/' + id;
  const evidence = (id: string, supports: string) => {
    const record = registry.get(id);
    if (!record && !id.includes('/')) missing.add('缺少可回读的依据');
    return { ref: ref(id), locator: record?.location ?? id, supports };
  };
  function item(object: string, via?: string[]) {
    const page = view.pages.find(page => page.id === object)!;
    const target = registry.get(object)!;
    const citations = new Map<string, { ref: string; locator: string; supports: string }>();
    for (const id of target.evidence ?? []) citations.set(id, evidence(id, target.name));
    for (const use of page.table.usage) for (const ref of use.evidence) {
      const id = ref.slice((snapshot?.length ?? -1) + 1);
      citations.set(id, evidence(id, use.name));
    }
    for (const link of target.links ?? []) for (const id of link.evidence ?? []) {
      citations.set(id, evidence(id, link.text ?? link.rel));
    }
    for (const field of target.fields ?? []) for (const id of field.evidence ?? []) {
      citations.set(id, evidence(id, field.text ?? field.name));
    }
    for (const clause of page.table.clauses) {
      for (const id of clause.evidence) {
        const original = id.slice((snapshot?.length ?? -1) + 1);
        citations.set(original, evidence(original, clause.text || clause.label));
      }
      for (const id of decisionEvidence(clause)) {
        const original = id.slice((snapshot?.length ?? -1) + 1);
        if (registry.has(original) && !citations.has(original)) {
          citations.set(original, evidence(original, '批准与优先依据'));
        }
      }
      citations.set(clause.ref, { ref: clause.ref, locator: clause.ref, supports: clause.text || clause.label });
    }
    return { object, via, content: page.text, evidence: [...citations.values()] };
  }
  if (request.op === 'list') return response(view.catalog.map(row => ({
    object: row.id, name: row.name, aliases: row.aliases,
    about: registry.get(row.id)?.claims?.[0]?.text || registry.get(row.id)?.scope || row.name,
  })));
  if (request.op === 'read') {
    const value = request.ref!;
    if (!snapshot || !value.startsWith(snapshot + '/')) return { ...base, status: 'version_mismatch' };
    const key = value.slice(snapshot.length + 1);
    const target = registry.get(key);
    if (target?.type === 'Evidence') {
      const content = [target.name, target.scope, target.version, target.location].filter(Boolean).join('\n');
      return response([{ object: target.id, evidence: [evidence(key, target.name)], content }]);
    }
    const [object, id] = key.split('/');
    const page = view.pages.find(row => row.id === object);
    const clause = page?.table.clauses.find(row => row.ref === value);
    if (clause) return response([item(object!)]);
    if (page && !id) {
      const result = item(object!);
      result.evidence.push(evidence(key, target!.name));
      return response([result]);
    }
    return response([]);
  }
  if (request.op === 'page') {
    const object = request.object!;
    if (object.startsWith('depends/')) {
      const row = view.index.find(row => row.key === object.slice(8));
      if (!row) return response([], gaps.length ? [] : ['没有登记过这个编号']);
      if (!row.used_by.length) return response([]);
      const content = object + '\n\n' + '\x60\x60\x60kb-used-by\n' + JSON.stringify(row) + '\n\x60\x60\x60\n';
      return response([{ object, content, evidence: row.used_by.map(entry => evidence(entry.clause, entry.label)) }]);
    }
    const page = view.pages.find(page => page.id === object);
    return response(page ? [item(object)] : []);
  }
  if (request.op === 'search') {
    const text = request.question!.trim();
    const exact = view.catalog.filter(row => row.id === text);
    const known = exact.length ? exact : view.catalog.filter(row => matches(text, registry.get(row.id)!));
    return response(known.map(row => item(row.id)));
  }
  const links = relatedLinks(records, registry, owner);
  const found = [];
  const visited = new Set(request.objects);
  const pending = request.objects!.map(object => [object]);
  for (const path of pending) {
    for (const next of links.get(path.at(-1)!) ?? []) {
      if (visited.has(next)) continue;
      if (pending.length >= 2048) return response(found, ['关联对象超过本地展开范围']);
      visited.add(next);
      const via = [...path, next];
      pending.push(via);
      found.push(item(next, via));
    }
  }
  return response(found);
}

function relatedLinks(records: RecordPage[], registry: Map<string, RecordPage>, owner: ReturnType<typeof owners>) {
  const links = new Map<string, Set<string>>();
  for (const record of records) {
    for (const ref of dependencies(record)) {
      const target = owner(ref);
      if (!target || target === record.id || !registry.has(target) || registry.get(target)?.type === 'Evidence') continue;
      for (const [from, to] of [[record.id, target], [target, record.id]] as const) {
        const members = links.get(from) ?? new Set<string>();
        members.add(to);
        links.set(from, members);
      }
    }
  }
  return links;
}

export function project(all: RecordPage[], options: {
  target: string; audience: string; snapshot: string; version: string; allowed?: string[];
  delivery?: { pages?: ReadonlySet<string> };
}) {
  const { target, audience, snapshot, version, allowed, delivery } = options;
  if (![target, audience, snapshot, version].every(value => typeof value === 'string' && !!value.trim()) ||
      allowed !== undefined && (!Array.isArray(allowed) || allowed.some(id => typeof id !== 'string' || !id.trim()))) {
    throw new Error('Invalid projection');
  }
  const records = restricted(all, all, allowed);
  const view = views(records, version, delivery?.pages);
  const links = relatedLinks(records, new Map(records.map(row => [row.id, row])), owners(records));
  const manifest: Manifest = { target, audience, snapshot, limited: records.length !== all.length, pages: [], paths: [], empty: [] };
  const pieces: Piece[] = [];
  const base = { target, requestId: 'projection', snapshot: version, providerV: protocols.providerV };
  function read(request: Request) {
    const result = readRecords(request, version, records, records, undefined, view);
    if (!('items' in result) || !result.items || result.gaps?.length) throw new Error('Incomplete projection');
    return result.items as { object: string; content: string; evidence: Page['evidence']; via?: string[] }[];
  }
  function add(item: ReturnType<typeof read>[number], refs: string[], metadata?: { name: string; aliases: string[] }) {
    const table = item.content.lastIndexOf('\n```kb-clauses\n');
    const parts = table < 0 ? [item.content] : [item.content.slice(0, table), item.content.slice(table)];
    const model = { object: item.object, version, count: parts.length, digest: digest(item.content) };
    manifest.pages.push({ ...model, refs, evidence: item.evidence, ...metadata });
    parts.forEach((content, index) => pieces.push({ ...model, index: index + 1, content }));
  }
  for (const page of view.catalog) {
    const item = read({ ...base, op: 'read', ref: version + '/' + page.id })[0]!;
    add(item, [version + '/' + page.id, ...view.pages.find(row => row.id === page.id)!.table.clauses.map(clause => clause.ref)],
      { name: page.name, aliases: page.aliases });
    if (!delivery) for (const related of read({ ...base, op: 'related', objects: [page.id] })) {
      manifest.paths.push(related.via!);
    }
    const current = manifest.pages.at(-1)!;
    const record = records.find(row => row.id === page.id)!;
    const knownProofs = new Set(current.evidence.map(row => row.ref));
    for (const id of citations(record)) {
      const proof = records.find(row => row.id === id && row.type === 'Evidence');
      const ref = version + '/' + id;
      if (proof && !knownProofs.has(ref)) {
        current.evidence.push({ ref, locator: proof.location ?? id, supports: record.name });
      }
    }
    const table = view.pages.find(row => row.id === page.id)!.table;
    const clauses = table.clauses;
    current.links = [...links.get(page.id) ?? []];
    current.keys = [page.id, ...record.fields?.map(field => page.id + '.' + field.name) ?? [],
      ...(record.key ? [page.id + '.key'] : [])];
    current.used = view.index.flatMap(row => row.used_by.filter(entry => entry.pages.includes(page.id))
      .map(entry => ({ key: row.key, clause: entry.clause, label: entry.label })));
    const stable = (ref: string) => ref.slice(version.length + 1);
    current.includes = [...new Set([page.id, ...clauses.map(clause => stable(clause.ref)),
      ...clauses.map(clause => stable(clause.ref).split('/')[0]!),
      ...clauses.flatMap(clause => [
        ...(clause.effective?.authority ? [clause.effective.authority] : []),
        ...(clause.priorities ?? []).map(priority => priority.id),
      ]),
      ...current.evidence.map(entry => stable(entry.ref)), ...current.links])];
    current.clauses = clauses.map(clause => ({ id: stable(clause.ref), digest: digest(canonical(semanticClause(clause, stable))) }));
    const body = item.content.slice(0, item.content.lastIndexOf('\n```kb-clauses\n'))
      .replace('\n正式版本 ' + version + '\n', '\n');
    const usage = table.usage.map(row => ({ ...row, evidence: row.evidence.map(stable) }));
    current.semantic = digest(canonical([record, body, usage, current.clauses, current.includes]));
  }
  for (const record of records) if (record.type === 'Evidence') {
    const ref = version + '/' + record.id;
    if (!manifest.pages.some(page => page.evidence.some(entry => entry.ref === ref))) continue;
    add(read({ ...base, op: 'read', ref })[0]!, [ref]);
    const page = manifest.pages.at(-1)!;
    page.includes = [record.id];
    page.semantic = digest(canonical(record));
  }
  if (!delivery) for (const row of view.index) {
    const object = 'depends/' + row.key;
    if (!row.used_by.length) manifest.empty!.push(object);
    else add(read({ ...base, op: 'page', object })[0]!, []);
  }
  return { manifest, pieces };
}
