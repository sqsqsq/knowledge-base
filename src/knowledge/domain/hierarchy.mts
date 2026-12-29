import { ends, starts, type IsA, type Span } from './statement.mjs';

export type Edge = { id: string; child: string; parent: string; valid: Span };
export type Step = { id: string; child: string; parent: string };
export type Reached = { id: string; direct: boolean; /** Statements that lead straight into this member from another one in the result. */ through: Step[]; path: Step[] };
/** `path` shows one way round. `ids` are all the edges among members that lead back to each other, each of which lies on some way round. */
export type Cycle = { path: Step[]; ids: string[]; from: string | null; until: string | null };

export const edgesOf = (rows: Iterable<IsA>, space: string, axis: string): Edge[] => [...rows].filter(row => row.space === space && row.axis === axis)
  .map(row => ({ id: row.id, child: row.subject.id, parent: row.target.id, valid: row.valid }));
export const holds = (span: Span, at: number) => starts(span) <= at && at < ends(span);
const order = (a: { id: string }, b: { id: string }) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** Members that take part in a loop among these edges, as groups that all lead back to each other. */
function loops(edges: Edge[]) {
  const next = Map.groupBy(edges, edge => edge.child);
  const index = new Map<string, number>(), low = new Map<string, number>();
  const stack: string[] = [], open = new Set<string>(), found: Set<string>[] = [];
  for (const root of next.keys()) {
    if (index.has(root)) continue;
    const work = [{ id: root, at: 0 }];
    while (work.length) {
      const top = work.at(-1)!;
      if (!top.at) { index.set(top.id, index.size); low.set(top.id, index.get(top.id)!); stack.push(top.id); open.add(top.id); }
      const edge = next.get(top.id)?.[top.at++];
      if (edge) {
        if (!index.has(edge.parent)) work.push({ id: edge.parent, at: 0 });
        else if (open.has(edge.parent)) low.set(top.id, Math.min(low.get(top.id)!, index.get(edge.parent)!));
        continue;
      }
      work.pop();
      const from = work.at(-1);
      if (from) low.set(from.id, Math.min(low.get(from.id)!, low.get(top.id)!));
      if (low.get(top.id) !== index.get(top.id)) continue;
      const group = new Set<string>();
      for (let id; id !== top.id;) { id = stack.pop()!; open.delete(id); group.add(id); }
      if (group.size > 1) found.push(group);
    }
  }
  return found;
}

function cycle(edges: Edge[], group: ReadonlySet<string>): Cycle {
  const inner = edges.filter(edge => group.has(edge.child) && group.has(edge.parent)), next = Map.groupBy(inner, edge => edge.child);
  const path: Edge[] = [], seen = new Map<string, number>();
  let id = [...group].sort()[0]!;
  while (!seen.has(id)) { seen.set(id, path.length); const edge = next.get(id)![0]!; path.push(edge); id = edge.parent; }
  const round = path.slice(seen.get(id)), spans = round.map(edge => edge.valid);
  return { path: round.map(({ id, child, parent }) => ({ id, child, parent })), ids: inner.map(edge => edge.id).sort(),
    from: spans.toSorted((a, b) => starts(b) - starts(a))[0]!.from, until: spans.toSorted((a, b) => ends(a) - ends(b))[0]!.until };
}

/**
 * Loops that exist at some moment. Every edge of one has started by the latest of their starts, so looking at each start is enough:
 * a loop whose edges never hold together is never seen.
 */
export function cycles(edges: Edge[]): Cycle[] {
  const found = new Map<string, Cycle>();
  // ponytail: one pass over all edges per distinct start. Partition by component if a K ever holds many thousands of both.
  for (const at of new Set(edges.map(edge => starts(edge.valid)))) {
    const active = edges.filter(edge => holds(edge.valid, at));
    for (const group of loops(active)) {
      const row = cycle(active, group), key = row.ids.join(' ');
      if (!found.has(key)) found.set(key, row);
    }
  }
  return [...found.values()];
}

/** What was ever said directly about one member. Each edge is a fact of its own time, so nothing follows from two of them, not even a loop. */
export function beside(edges: Edge[], start: string, up: boolean): Reached[] {
  const next = edges.filter(edge => (up ? edge.child : edge.parent) === start).sort(order).map(({ id, child, parent }) => ({ id, child, parent }));
  return [...Map.groupBy(next, edge => up ? edge.parent : edge.child)].map(([id, through]) => ({ id, direct: true, through, path: through.slice(0, 1) })).sort(order);
}

/** Everything above or below one member at one moment. Members inside a loop at that moment are left out and reported. */
export function reach(edges: Edge[], start: string, up: boolean, all: boolean, at: number): { items: Reached[]; looped: Cycle[] } {
  const active = edges.filter(edge => holds(edge.valid, at)).sort(order);
  const inside = loops(active);
  const looped = inside.map(group => cycle(active, group));
  const sound = active.filter(edge => !inside.some(group => group.has(edge.child) && group.has(edge.parent)));
  const next = Map.groupBy(sound, edge => up ? edge.child : edge.parent);
  const items = new Map<string, Reached>();
  let front = [{ id: start, path: [] as Step[] }];
  for (let depth = 0; front.length && (all || !depth); depth++) {
    const later: typeof front = [];
    for (const { id, path } of front) for (const edge of next.get(id) ?? []) {
      const other = up ? edge.parent : edge.child;
      const step = { id: edge.id, child: edge.child, parent: edge.parent };
      const known = items.get(other);
      if (known) { known.through.push(step); continue; }
      items.set(other, { id: other, direct: !depth, through: [step], path: [...path, step] });
      later.push({ id: other, path: [...path, step] });
    }
    front = later;
  }
  return { items: [...items.values()].sort(order), looped: looped.filter(row => row.path.some(step => [step.child, step.parent].some(id => id === start || items.has(id)))) };
}
