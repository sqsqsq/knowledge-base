import { canonical } from '../../shared/values.mjs';
import type { Clause, RecordPage } from '../records.mjs';
import { cycles, edgesOf } from './hierarchy.mjs';
import { ends, exactRef, memberDigest, memberOf, endpointOf, starts, type Endpoint, type Evolution, type IsA, type Member, type MemberPin, type Source, type Span, type Statement } from './statement.mjs';

export type Problem = { id: string; kind: 'duplicate' | 'endpoint' | 'member' | 'basis' | 'history' | 'conflict' | 'cycle'; reason: string; with?: string[] };
export type Library = {
  pages: ReadonlyMap<string, RecordPage>;
  /** Opens a formal member as it stood at an earlier revision. Undefined means it could not be read, not that it never was. */
  history?: (ref: string) => Member | undefined;
  /** Confirms a receipt a managed installation keeps. Without one, a basis has to be a formal member. */
  receipt?: (receipt: string, digest: string) => boolean;
};

const overlap = (a: Span, b: Span) => Math.max(starts(a), starts(b)) < Math.min(ends(a), ends(b));

/** Finds a member by its stable name in whichever record holds it. */
export function findMember(pages: ReadonlyMap<string, RecordPage>, id: string): Member | undefined {
  // Record names hold no slash, and a scenario or key name starts with its record's own name.
  const direct = pages.get(id.split('/')[0]!);
  const found = direct && memberOf(direct, id);
  if (found) return found;
  for (const page of pages.values()) {
    const member = page.scenarios?.some(row => row.id === id) || id === page.id + '.key' ? memberOf(page, id) : undefined;
    if (member) return member;
  }
}

/** What the chosen word promises about the two sides. Equal wording proves nothing, but these differences rule sameness out. */
function changed(change: Evolution['change'], before: readonly Member[], after: Member) {
  if (change === 'replace' || change === 'split') return;
  if (before.some(old => old.kind !== after.kind)) return '去向与来源不是同一种成员，请改用 replace 或 split ' + after.id;
  if (change !== 'move' || after.kind !== 'clause') return;
  const terms = ({ content }: Member) => {
    const { scope, state, stage, when, text } = content as Clause;
    return canonical([scope ?? null, state ?? null, stage ?? null, when ?? null, text.match(/\d+(?:\.\d+)?/gu) ?? []]);
  };
  if (before.some(old => terms(old) !== terms(after))) return '范围、条件或数量与原句不同，不是只换维护处，请改用 replace ' + after.id;
}

/** Every reason a formal set of statements may not take effect with these records. A withdrawn statement asserts nothing. */
export function checkStatements(statements: readonly Statement[], { pages, history, receipt }: Library): Problem[] {
  const problems: Problem[] = [];
  const report = (id: string, kind: Problem['kind'], reason: string, others?: string[]) =>
    problems.push({ id, kind, reason, ...(others?.length ? { with: [...new Set(others)].filter(other => other !== id).sort() } : {}) });
  for (const [id, rows] of Map.groupBy(statements, row => row.id)) if (rows.length > 1) report(id, 'duplicate', '同一声明编号有多份内容');

  const active = statements.filter(row => row.state !== 'withdrawn');
  const pinned = ({ member, digest }: MemberPin) => {
    const found = findMember(pages, member);
    return !found ? '找不到正式成员 ' + member : memberDigest(found) !== digest ? '成员内容已变，请重新核对 ' + member : undefined;
  };
  const standing = (row: Statement, end: Endpoint) => {
    const page = pages.get(end.id);
    const now = page && endpointOf(page, end.definition);
    if (!now) report(row.id, 'endpoint', '找不到对象或它的定义 ' + end.definition);
    else if (now.digest !== end.digest) report(row.id, 'endpoint', '对象的定义已变，请重新核对 ' + end.definition);
    return now && page;
  };
  for (const row of active) {
    for (const entry of row.basis) {
      const problem = 'member' in entry ? pinned(entry) : receipt?.(entry.receipt, entry.digest) ? undefined : '受管依据无法核实';
      if (problem) report(row.id, 'basis', problem);
    }
    if (row.kind !== 'evolution') {
      const subject = standing(row, row.subject);
      if (row.kind === 'is_a') {
        const target = standing(row, row.target);
        if (subject && target && subject.type !== target.type) report(row.id, 'endpoint', '两端的基础类型不同');
      }
      if (row.kind === 'facet') standing(row, row.group);
      continue;
    }
    const from = new Set(row.sources.map(source => exactRef.exec(source.ref)![2]!));
    const before: Member[] = [];
    for (const { ref, digest } of row.sources) {
      const old = history?.(ref);
      if (!old) report(row.id, 'history', '旧引用当前无法核实 ' + ref);
      else if (memberDigest(old) !== digest) report(row.id, 'history', '旧引用的内容与核对值不符 ' + ref);
      else before.push(old);
    }
    for (const entry of row.destinations.flatMap(group => group.members)) {
      const problem = from.has(entry.member) ? '去向就是来源本身，请用原有的修订' : pinned(entry);
      const reason = problem ?? changed(row.change, before, findMember(pages, entry.member)!);
      if (reason) report(row.id, 'member', reason);
    }
  }

  /** Two decisions about one thing may stand side by side only when their times never meet. */
  const exclusive = <T extends Statement>(rows: T[], agree: (a: T, b: T) => boolean, reason: string) => {
    for (const row of rows) {
      const others = rows.filter(other => other !== row && !agree(row, other) && overlap(row.valid, other.valid)).map(other => other.id);
      if (others.length) report(row.id, 'conflict', reason, others);
    }
  };
  const key = (...parts: string[]) => JSON.stringify(parts);
  const sources = active.filter((row): row is Source => row.kind === 'source');
  for (const rows of Map.groupBy(sources, ({ space, external }) => key(space, external.namespace, external.key, external.period)).values()) {
    exclusive(rows, (a, b) => a.subject.id === b.subject.id, '同一外部登记在同一时间对应了不同对象');
  }
  const moved = active.filter((row): row is Evolution => row.kind === 'evolution');
  // One member read at two revisions where it said the same is one member.
  for (const rows of Map.groupBy(moved.flatMap(row => row.sources.map(({ digest }) => ({ row, digest }))), ({ row, digest }) => key(row.space, digest)).values()) {
    exclusive(rows.map(({ row }) => row), () => false, '同一旧引用在同一时间有多项处理决定');
  }

  const kinds = active.filter((row): row is IsA => row.kind === 'is_a');
  const loop = (rows: ReturnType<typeof cycles>, reason: string) => {
    for (const { path, ids } of rows) for (const id of ids) report(id, 'cycle', reason + path.map(step => step.child).concat(path[0]!.child).join(' → '), ids);
  };
  for (const [first] of Map.groupBy(kinds, row => key(row.space, row.axis)).values()) {
    loop(cycles(edgesOf(kinds, first!.space, first!.axis)), '上下位形成环：');
  }
  for (const rows of Map.groupBy(moved, row => row.space).values()) {
    loop(cycles(rows.flatMap(row => row.sources.flatMap(({ ref }) => row.destinations.flatMap(group => group.members.map(({ member }) =>
      ({ id: row.id, child: exactRef.exec(ref)![2]!, parent: member, valid: row.valid })))))), '去向互相接替：');
  }
  return problems;
}
