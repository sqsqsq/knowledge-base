import { normalized, tokens } from '../../shared/search-terms.mjs';

type Named = { id: string; name: string; aliases?: string[] };
type Candidates = { total: number; items: { id: string; ref?: string; name: string; brought?: number }[]; note: string };

/** Shown beside the starts of a professional task. */
export type Unproven = {
  /** Found by words alone while the task has starts of its own. None of them was taken in as one. */
  candidates?: Candidates;
  /** Nothing named, chosen or changed is known here, so every start came from words alone. */
  unconfirmed?: true;
};

const listed = 20;
const latin = /[a-z0-9]/;
const note = `仅字面与问题相近，没有作为起点。最多列 ${listed} 个，total 是总数。brought 是其中涉及本次对象、已带入的条数，这类排在后面。确属本次的，在 goal 写出全名，或把编号放进 changes[].joins 后重查`;
// Whether a space stands between Chinese and Latin writing is a habit of the writer, not part of a name.
const plain = (value: string) => normalized(value).replace(/(?<=\p{Script=Han})\s+|\s+(?=\p{Script=Han})/gu, '');

/**
 * Rows whose whole name, alias or identity stands in what was written. Sharing a word with the question is not that.
 * A shorter name inside a longer known one was not written on its own.
 */
export function mentioned<Row extends Named>(texts: string[], rows: readonly Row[]): Row[] {
  const found = new Set<Row>();
  for (const text of new Set(texts.map(plain))) {
    const spans: { row: Row; from: number; to: number }[] = [];
    for (const row of rows) for (const name of new Set([row.id, row.name, ...row.aliases ?? []].map(plain))) {
      if (name.length < 2) continue;
      for (let from = text.indexOf(name); from >= 0; from = text.indexOf(name, from + 1)) {
        const to = from + name.length;
        const inside = (at: number) => latin.test(text[at - 1] ?? '') && latin.test(text[at] ?? '');
        if (!inside(from) && !inside(to)) spans.push({ row, from, to });
      }
    }
    for (const { row, from, to } of spans) {
      if (!spans.some(other => other.from <= from && other.to >= to && other.to - other.from > to - from)) found.add(row);
    }
  }
  return [...found];
}

/** A clause is about an object when something registered ties it there, or when its words carry the whole name. */
export function concerns(text: string, ties: readonly string[], rows: readonly Named[], known: readonly Named[]) {
  return rows.some(({ id }) => ties.some(tie => tie === id || tie.startsWith(id + '/') || tie.startsWith(id + '.'))) ||
    mentioned([text], rows).length > 0 && mentioned([text], known).some(({ id }) => rows.some(row => row.id === id));
}

/** What the search found and nothing else supports. Those left out entirely come first, the closest names before others. Only identities: whoever confirms one reads the rest. */
export function candidates(goal: string, rows: readonly (Named & { ref?: string; brought?: number })[]): Candidates {
  const asked = new Set(tokens(goal));
  const near = new Map(rows.map(row => [row, tokens(row.name).filter(term => asked.has(term)).length]));
  return { total: rows.length, items: [...rows].sort((a, b) => Number(!!a.brought) - Number(!!b.brought) || near.get(b)! - near.get(a)! || (a.id < b.id ? -1 : 1))
    .slice(0, listed).map(({ id, ref, name, brought }) => ({ id, ...(ref ? { ref } : {}), name, ...(brought ? { brought } : {}) })), note };
}
