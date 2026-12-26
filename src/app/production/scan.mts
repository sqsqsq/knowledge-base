import { evidence, evidenceIdentity, excerpt } from '../../knowledge/reconstruction/evidence.mjs';
import type { Span } from '../../knowledge/reconstruction/model.mjs';
import type { Member } from '../../ports/source.mjs';
import { code } from '../../knowledge/flow.mjs';
import { markdown } from '../../knowledge/markdown.mjs';
import type { Document, Scan, Row, Fact } from '../../knowledge/inventory.mjs';
import type { Chunk, Links, Production } from './io.mjs';
import { advance, canonical, digest, validate, type SourceVersion, type Task, type Observation } from './item.mjs';
import type { Ports } from '../../ports/workspace.mjs';
import { fieldRoutes, traceFields } from '../../knowledge/reconstruction/transfer.mjs';
import { attachFieldEvidence } from './source-impact.mjs';

type LocalScan = { status?: string; rows: Row[]; facts: Fact[]; refs: Observation[] };
const memberKey = (source: string, path: string) => canonical([source, path]);

export function reuseFrom(task: Task, previous?: Task) {
  const prior = previous?.version === task.version && previous?.guide === task.guide ? previous.scan : undefined;
  const members = new Map<string, LocalScan>();
  const sources = new Map(previous?.sources.map(source => [source.id, source]));
  if (prior) {
    for (const range of prior.ranges) members.set(memberKey(range.source, range.path),
      { status: range.status, rows: [], facts: [], refs: [] });
    for (const row of prior.inventory) if (row.source && row.path) members.get(memberKey(row.source, row.path))?.rows.push(row);
    for (const fact of prior.facts) members.get(memberKey(fact.source, fact.path))?.facts.push(fact);
    for (const ref of prior.locations) members.get(memberKey(ref.source, ref.path))?.refs.push(ref);
  }
  return (source: SourceVersion, member: Member) => {
    const original = sources.get(source.id);
    const saved = members.get(memberKey(source.id, member.path));
    if (!member.key || saved?.status !== 'scanned' || member.key !== original?.files?.[member.path] ||
        source.kind !== original.kind || source.root !== original.root ||
        canonical(source.selection) !== canonical(original.selection) ||
        source.managed?.scope !== original.managed?.scope) return;
    const refs = saved.refs.map(ref => evidenceIdentity(task.task, source.id, member.path,
      ref.lines, source.managed?.revision ?? source.commit ?? member.key!, ref.digest));
    const byOld = new Map(saved.refs.map((ref, index) => [ref.id, refs[index]!.id]));
    if ([...saved.rows, ...saved.facts].some(row => row.evidence.some(id => !byOld.has(id)))) return;
    return { refs, rows: saved.rows.map(({ matches: _, ...row }) =>
      ({ ...row, evidence: row.evidence.map(id => byOld.get(id)!) })),
    facts: saved.facts.map(row => ({ ...row, evidence: row.evidence.map(id => byOld.get(id)!) })) };
  };
}

export function extractBatch(io: Production, task: Task, fixed: SourceVersion, snapshot: string, members: Member[],
    reuse: ReturnType<typeof reuseFrom>, ports?: Ports): Chunk {
  const result: Chunk = { inventory: [], facts: [], locations: [], ranges: [], reused: [] };
  const documents: Document[] = [];
  const stored = new Set<string>();
  const rows = new Map<string, Row>();
  const saved = new Map(members.map(member => [member.path, reuse(fixed, member)]));
  const cached = members.filter(member => saved.get(member.path));
  const missing = io.sources.missingCached(fixed, cached);
  for (const member of cached) if (missing.has(member.key!)) saved.delete(member.path);
  const contents = io.sources.readBatch(fixed, members.filter(member => !saved.get(member.path)));
  for (const member of members) {
    const { path, key: version } = member;
    const bytes = contents.get(path);
    const range = { source: fixed.id, path, snapshot, status: 'listed', processing: ports?.version };
    result.ranges.push(range);
    const prior = saved.get(path);
    if (prior) {
      range.status = 'scanned';
      result.locations.push(...prior.refs);
      result.inventory.push(...prior.rows);
      result.facts.push(...prior.facts);
      result.reused.push(fixed.id + '/' + path);
      continue;
    }
    let text = '';
    if (bytes) {
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        range.status = 'invalid_utf8';
      }
    }
    const base = { source: fixed.id, path };
    function location(at: Span) {
      if (!text || !version) return [];
      const lines = at.line + '-' + at.end;
      const part = excerpt(text, lines);
      const proof = evidence(task.task, fixed.id, path, lines, fixed.managed?.revision ?? fixed.commit ?? version, part);
      if (!stored.has(proof.id)) {
        result.locations.push(proof);
        stored.add(proof.id);
      }
      return [proof.id];
    }
    const doc: Document = {
      ...base, text,
      row(kind, at, data) {
        const row: Row = {
          ...base, kind, by: 'scan', line: at.line, column: at.column, evidence: location(at), origin: doc.origin,
          id: digest(canonical([base, kind, at.line, at.column, data.entry, data.when, data.effect,
            data.on, data.name, data.owner, data.why, data.affects, data.returns])),
          ...data,
        };
        const prior = rows.get(row.id);
        if (prior) return prior;
        result.inventory.push(row);
        rows.set(row.id, row);
        return row;
      },
      fact(at, entry, op, value, when) {
        const fact = {
          ...base, line: at.line, end: at.end, column: at.column, entry, op, text: value, when,
          id: digest(canonical([base, at.line, at.column, op, entry, value, when])), evidence: location(at),
        };
        result.facts.push(fact);
        return fact;
      },
      gap(at, why, affects) {
        range.status = 'partial';
        doc.row('gap', at, { where: fixed.id + '/' + path + ':' + at.line, why, affects: affects ?? path });
      },
    };
    if (!bytes || range.status === 'invalid_utf8') {
      const why = member.skipped ?? (bytes ? 'UTF-8 无法解析' :
        fixed.commit && io.sources.parseable(path) ? 'Git 对象不可读' : '格式未支持，可按路径另查');
      doc.gap({ line: 1, end: 1, column: 1 }, why);
    } else {
      range.status = 'scanned';
      documents.push(doc);
    }
  }
  const parsed = io.syntax.supported(documents.map(doc => ({
    source: doc.source, path: doc.path, text: doc.text, snapshot, processing: ports?.version ?? task.guide,
  })));
  for (const doc of documents) {
    const reading = parsed.get(doc.path);
    if (reading?.invalidAdapter) doc.gap({ line: 1, column: 1, end: 1 }, '私有解析未核实');
    try {
      if (reading?.program) code(doc, reading.program);
      else if (reading?.format === 'markdown') markdown(doc);
      else doc.gap({ line: 1, end: 1, column: 1 }, reading?.gap ?? '未能解析文件，请回查原文');
    } catch {
      doc.gap({ line: 1, end: 1, column: 1 }, '未能解析文件，请回查原文');
    }
  }
  const order = new Map(members.map((member, index) => [member.path, index]));
  const byMember = (a: { path?: string }, b: { path?: string }) =>
    (order.get(a.path!) ?? 0) - (order.get(b.path!) ?? 0);
  result.inventory.sort(byMember);
  result.facts.sort(byMember);
  result.locations.sort(byMember);
  return result;
}

export function linkScan(task: Task, scan: Scan, ports?: Ports): Links {
  const count = scan.inventory.length;
  connect(scan);
  const routes = fieldRoutes(ports?.fieldRoutes);
  if (routes?.length) scan.transfers = routes.map(route => traceFields(scan, task.sources, route));
  attachFieldEvidence(task);
  task.scan = scan;
  if (ports?.mapping || ports?.guidance) {
    for (const work of scan.items) {
      const scoped = { ...task, item: work.item };
      const history = { task: scoped, observations: [], submissions: [] };
      const frame = { goal: task.goal, item: work.item, processing: ports.version,
        inventory: scan.inventory.filter(row => work.rows.includes(row.id)),
        facts: scan.facts.filter(row => row.evidence.some(id => work.evidence.includes(id))),
        evidence: scan.locations.filter(ref => work.evidence.includes(ref.id)) };
      const valid = new Set(frame.evidence.map(row => row.id));
      const advice: NonNullable<typeof work.advice> = { claims: [], guidance: [] };
      try {
        const claims = ports.mapping?.(structuredClone(frame)) ?? [];
        if (claims.some(row => row.kind === 'requirement' || row.form === 'rule' && row.detail &&
            typeof row.detail === 'object' && 'approval' in row.detail)) throw new Error();
        if (claims.length) {
          const step = advance(history).next;
          validate(history, JSON.stringify({ workspace: task.workspace, task: task.task, item: work.item,
            input: step.input, revision: 0, claims }));
        }
        advice.claims = structuredClone(claims);
      } catch {
        advice.limitation = '映射或指引缺少可核依据';
      }
      try {
        const guidance = ports.guidance?.(structuredClone(frame)) ?? [];
        if (guidance.some(row => typeof row.text !== 'string' || !row.text.trim() ||
            !Array.isArray(row.evidence) || !row.evidence.length || !row.evidence.every(id => valid.has(id)))) throw new Error();
        advice.guidance = guidance.map(row => ({ text: row.text, evidence: [...row.evidence] }));
      } catch {
        advice.limitation = '映射或指引缺少可核依据';
      }
      work.advice = advice;
    }
  }
  return {
    matches: scan.inventory.slice(0, count).flatMap(row => row.matches ? [{ id: row.id, matches: row.matches }] : []),
    extra: scan.inventory.slice(count), items: scan.items, transfers: scan.transfers,
  };
}

function connect(scan: Scan) {
  const rows = scan.inventory;
  const entries = rows.filter(row => row.kind === 'entry');
  const messages = rows.filter(row => row.kind === 'message');
  for (const row of rows) {
    if (row.kind !== 'message' && row.kind !== 'use') continue;
    const matches = row.kind === 'use' ? entries.filter(entry => entry.name === row.uses)
      : messages.filter(other => other.way !== row.way && other.name === row.name &&
        other.version === row.version && other.correlation?.some(key => row.correlation?.includes(key)));
    row.matches = matches.map(match => match.id);
    rows.push({
      id: digest(row.id + 'gap'), kind: 'gap', by: 'scan', where: row.source + '/' + row.path + ':' + row.line,
      why: matches.length ? '仅有静态匹配，实际接线未核' : '未匹配到另一端',
      affects: row.entry, evidence: [...row.evidence, ...matches.flatMap(match => match.evidence)],
    });
  }
  const identity = (row: Row) => canonical([row.source, row.path, row.origin, row.entry]);
  const byEntry = new Map<string, Row[]>();
  for (const row of rows) {
    if (!row.entry) continue;
    const key = identity(row);
    const group = byEntry.get(key) ?? [];
    group.push(row);
    byEntry.set(key, group);
  }
  for (const outcome of rows.filter(row => row.kind === 'exit')) {
    const onPath = (when: [string, boolean][] = []) => when.every(([id, yes]) =>
      outcome.when?.some(([guard, branch]) => guard === id && branch === yes));
    const group = byEntry.get(identity(outcome))!.filter(row =>
      row.kind === 'exit' ? row === outcome : onPath(row.when));
    if (outcome.entry?.includes('/')) {
      const parent = outcome.entry.split('/')[0];
      group.push(...rows.filter(row => row.entry === parent && row.kind !== 'exit' && row.source === outcome.source &&
        row.path === outcome.path && row.origin === outcome.origin && row.line! <= outcome.line! && onPath(row.when)));
    }
    const owners = new Set(group.map(row => row.on).filter(Boolean));
    group.push(...rows.filter(row => row.kind === 'state' && row.source === outcome.source &&
      row.path === outcome.path && row.origin === outcome.origin && owners.has(row.owner)));
    const facts = scan.facts.filter(fact => outcome.when?.some(([id]) => id === fact.id) ||
      fact.source === outcome.source && fact.path === outcome.path && fact.entry === outcome.entry &&
      fact.line <= outcome.line! && onPath(fact.when));
    const evidence = [...new Set([...group, ...facts].flatMap(item => item.evidence))];
    const question = '核对 ' + outcome.source + '/' + outcome.path + ':' + outcome.line + ' ' +
      outcome.entry + ' 的结果 ' + outcome.returns +
      '，哪些条件、其他使用者或相反证据会改变解释？';
    scan.items.push({ item: digest(outcome.id + 'item'), question, rows: group.map(row => row.id), evidence });
  }
}
