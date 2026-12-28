import { evidence, evidenceIdentity, excerpt } from '../../knowledge/reconstruction/evidence.mjs';
import type { Span } from '../../knowledge/reconstruction/model.mjs';
import { oversizedMember, unverifiableMember, type Member } from '../../ports/source.mjs';
import { code } from '../../knowledge/flow.mjs';
import { markdown } from '../../knowledge/markdown.mjs';
import type { Document, Scan, Row, Fact } from '../../knowledge/inventory.mjs';
import type { Chunk, Links, Production } from './io.mjs';
import { advance, canonical, digest, validate, type SourceVersion, type Task, type Observation } from './item.mjs';
import type { Ports } from '../../ports/workspace.mjs';
import { fieldRoutes, traceFields } from '../../knowledge/reconstruction/transfer.mjs';
import { attachFieldEvidence } from './source-impact.mjs';
import { installedObservations } from '../../knowledge/reconstruction/local-observations.mjs';
import { sourceRequirements } from '../../knowledge/reconstruction/source-survey.mjs';
import { sourceSurvey } from './survey.mjs';
import { sourceWindowInput, sourceWindows } from '../../knowledge/reconstruction/source-windows.mjs';

type LocalScan = Pick<Scan['ranges'][number], 'status' | 'raw' | 'discovery'> & { rows: Row[]; facts: Fact[]; refs: Observation[] };
const memberKey = (source: string, path: string) => canonical([source, path]);
const maxMemberOutput = 4 * 1024 * 1024;
class MemberBudget extends Error {}

function localScans(prior?: Scan) {
  const members = new Map<string, LocalScan>();
  if (prior) {
    for (const range of prior.ranges) members.set(memberKey(range.source, range.path),
      { status: range.status, raw: range.raw, discovery: range.discovery, rows: [], facts: [], refs: [] });
    for (const row of prior.inventory) if (row.source && row.path) members.get(memberKey(row.source, row.path))?.rows.push(row);
    for (const fact of prior.facts) members.get(memberKey(fact.source, fact.path))?.facts.push(fact);
    for (const ref of prior.locations) members.get(memberKey(ref.source, ref.path))?.refs.push(ref);
  }
  return members;
}

export function reuseFrom(task: Task, previous?: Task, load?: (source: string, paths: string[]) => Scan) {
  const available = previous?.version === task.version && previous?.guide === task.guide;
  const sources = new Map(available ? previous?.sources.map(source => [source.id, source]) : []);
  const legacy = !load && available ? localScans(previous?.scan) : undefined;
  return (source: SourceVersion, batch: Member[]) => {
    const reused = new Map<string, ReturnType<typeof replaceOriginal>>();
    const original = sources.get(source.id);
    if (!original || source.kind !== original.kind || source.root !== original.root ||
        canonical(source.selection) !== canonical(original.selection) ||
        source.managed?.scope !== original.managed?.scope) return reused;
    const eligible = batch.filter(member => member.key && member.key === original.files?.[member.path]);
    if (!eligible.length) return reused;
    const members = load ? localScans(load(source.id, eligible.map(member => member.path))) : legacy!;
    for (const member of eligible) {
      const saved = members.get(memberKey(source.id, member.path));
      if (saved?.status === 'scanned') reused.set(member.path, replaceOriginal(task, source, member, saved));
    }
    return reused;
  };
}

function replaceOriginal(task: Task, source: SourceVersion, member: Member, saved: LocalScan) {
  const refs = saved.refs.map(ref => evidenceIdentity(task.task, source.id, member.path,
    ref.lines, source.managed?.revision ?? source.commit ?? member.key!, ref.digest));
  const byOld = new Map(saved.refs.map((ref, index) => [ref.id, refs[index]!.id]));
  if ([...saved.rows, ...saved.facts].some(row => row.evidence.some(id => !byOld.has(id)))) return;
  return { refs, raw: saved.raw, discovery: saved.discovery, rows: saved.rows.map(({ matches: _, ...row }) =>
    ({ ...row, evidence: row.evidence.map(id => byOld.get(id)!) })),
    facts: saved.facts.map(row => ({ ...row, evidence: row.evidence.map(id => byOld.get(id)!) })) };
}

export function extractBatch(io: Production, task: Task, fixed: SourceVersion, snapshot: string, members: Member[],
    reuse: ReturnType<typeof reuseFrom>, ports?: Ports): Chunk {
  const result: Chunk = { inventory: [], facts: [], locations: [], ranges: [], reused: [] };
  const documents: (Document & { extract(read: () => void): void; appendLocal(): void;
    appendDiscovery(discovery: ReturnType<typeof code>): void })[] = [];
  const saved = ports?.localObservations ? new Map<string, ReturnType<typeof replaceOriginal>>() : reuse(fixed, members);
  const cached = members.filter(member => saved.get(member.path));
  const missing = io.sources.missingCached(fixed, cached);
  for (const member of cached) if (missing.has(member.key!)) saved.delete(member.path);
  const query = sourceWindowInput(task.goal);
  const { contents, gaps } = io.sources.readBatch(fixed, members.filter(member => {
    const prior = saved.get(member.path);
    return !prior || prior.raw === 'readable' && prior.discovery?.input !== query.input;
  }));
  for (const member of members) {
    const { path, key: version } = member;
    const bytes = contents.get(path);
    const range: Scan['ranges'][number] & { processing?: string } = {
      source: fixed.id, path, snapshot, status: 'listed', processing: ports?.version,
    };
    result.ranges.push(range);
    const prior = saved.get(path);
    const fixedVersion = fixed.managed?.revision ?? fixed.commit ?? version;
    let text = '';
    if (bytes) {
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        range.raw = text.trim().length ? 'readable' : 'empty';
        if (/^\s*(?:\/\/|\/\*)[^\r\n]*(?:\bgenerated\s+(?:from|by)\b|\bautomatically generated\b|\bauto-generated\b)/i
          .test(text.slice(0, 1024))) range.raw = 'generated';
      } catch {
        range.status = 'invalid_utf8';
        range.raw = 'encoding';
      }
    }
    if (fixedVersion) {
      const selected = prior?.discovery?.input === query.input ? prior.discovery.windows :
        range.raw === 'readable' ? sourceWindows(text, query) : [];
      if (selected.length) range.discovery = { input: query.input, version: fixedVersion, windows: selected };
    }
    if (prior) {
      range.status = 'scanned';
      range.raw = prior.raw;
      result.locations.push(...prior.refs);
      result.inventory.push(...prior.rows);
      result.facts.push(...prior.facts);
      result.reused.push(fixed.id + '/' + path);
      continue;
    }
    if (!bytes) {
      range.raw = member.skipped === oversizedMember || member.skipped === unverifiableMember ? 'over_budget' :
        gaps.has(path) ? 'unavailable' : 'not_read';
    }
    const base = { source: fixed.id, path };
    const rows = new Map<string, Row>();
    const stored = new Map<string, string[]>();
    let output = 0;
    const bytesOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value)) + 1;
    function account(value: unknown) {
      output += bytesOf(value);
      if (output > maxMemberOutput) throw new MemberBudget();
    }
    function proofAt(lines: string) {
      return evidence(task.task, fixed.id, path, lines, fixedVersion ?? undefined, excerpt(text, lines));
    }
    function addProof(lines: string, proof: Observation) {
      result.locations.push(proof);
      const ids = [proof.id];
      stored.set(lines, ids);
      return ids;
    }
    function location(at: Span) {
      if (!text || !version) return [];
      const lines = at.line + '-' + at.end;
      const existing = stored.get(lines);
      if (existing) return existing;
      const proof = proofAt(lines);
      account(proof);
      return addProof(lines, proof);
    }
    function sourceFact(at: Span, entry: string, op: string, value: string, when: Fact['when'], refs: string[]): Fact {
      return { ...base, line: at.line, end: at.end, column: at.column, entry, op, text: value, when,
        id: digest(canonical([base, at.line, at.column, op, entry, value, when])), evidence: refs };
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
        account(row);
        result.inventory.push(row);
        rows.set(row.id, row);
        return row;
      },
      fact(at, entry, op, value, when) {
        const fact = sourceFact(at, entry, op, value, when, location(at));
        account(fact);
        result.facts.push(fact);
        return fact;
      },
      gap(at, why, affects) {
        range.status = 'partial';
        doc.row('gap', at, { where: fixed.id + '/' + path + ':' + at.line, why, affects: affects ?? path });
      },
    };
    const extract = (read: () => void) => {
      const start = { inventory: result.inventory.length, facts: result.facts.length, locations: result.locations.length };
      try {
        read();
      } catch (error) {
        result.inventory.length = start.inventory;
        result.facts.length = start.facts;
        result.locations.length = start.locations;
        rows.clear();
        stored.clear();
        output = 0;
        doc.gap({ line: 1, end: 1, column: 1 }, error instanceof MemberBudget ?
          '单文件解析结果超过预算，可按位置另读原文' : '未能解析文件，请回查原文');
      }
    };
    const appendLocal = () => {
      if (!ports?.localObservations || !version) return;
      const observed = installedObservations(task.task, { ...base, snapshot, text, processing: task.guide },
        fixed.managed?.revision ?? fixed.commit ?? version, ports.localObservations);
      const additions = observed.locations.filter(ref => !stored.has(ref.lines!));
      try {
        for (const value of [...observed.observations, ...additions]) account(value);
      } catch (error) {
        if (!(error instanceof MemberBudget)) throw error;
        range.localLimits = ['局部观察超过单文件结果预算，可按位置通读'];
        return;
      }
      if (observed.limits.length) range.localLimits = observed.limits;
      if (additions.length) result.locations.push(...additions);
      if (observed.observations.length) (result.localObservations ??= []).push(...observed.observations);
    };
    const appendDiscovery = ({ additions, budget }: ReturnType<typeof code>) => {
      // Discovery enriches the scan after normal extraction and installed observations have used their budgets.
      let remaining = Math.min(budget, maxMemberOutput - output);
      for (const addition of additions) {
        if (remaining <= 0) break;
        if ('target' in addition) {
          const cost = bytesOf(addition.fields);
          if (cost > remaining) continue;
          Object.assign(addition.target, addition.fields);
          remaining -= cost;
        } else if (text && version) {
          const { at, entry, op, text: value, when, fields } = addition;
          const lines = `${at.line}-${at.end}`;
          const prior = stored.get(lines);
          const proof = prior ? undefined : proofAt(lines);
          const fact = { ...sourceFact(at, entry, op, value, when, prior ?? (proof ? [proof.id] : [])), ...fields };
          const cost = bytesOf(fact) + (proof ? bytesOf(proof) : 0);
          if (cost > remaining) continue;
          if (proof) addProof(lines, proof);
          result.facts.push(fact);
          remaining -= cost;
        }
      }
    };
    if (!bytes || range.status === 'invalid_utf8') {
      const why = member.skipped ?? gaps.get(path) ?? (bytes ? 'UTF-8 无法解析' :
        fixed.commit && io.sources.parseable(path) ? 'Git 对象不可读' : '格式未支持，可按路径另查');
      doc.gap({ line: 1, end: 1, column: 1 }, why);
    } else {
      range.status = 'scanned';
      if (range.raw !== 'empty') documents.push(Object.assign(doc, { extract, appendLocal, appendDiscovery }));
    }
  }
  const parsed = io.syntax.supported(documents.map(doc => ({
    source: doc.source, path: doc.path, text: doc.text, snapshot, processing: ports?.version ?? task.guide,
  })));
  for (const doc of documents) {
    const reading = parsed.get(doc.path);
    let discovery: ReturnType<typeof code> | undefined;
    doc.extract(() => {
      if (reading?.invalidAdapter) doc.gap({ line: 1, column: 1, end: 1 }, '私有解析未核实');
      if (reading?.program) discovery = code(doc, reading.program);
      else if (reading?.format === 'markdown') markdown(doc);
      else doc.gap({ line: 1, end: 1, column: 1 }, reading?.gap ?? '未能解析文件，请回查原文');
    });
    doc.appendLocal();
    if (discovery) doc.appendDiscovery(discovery);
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
  const survey = sourceSurvey(task.guide, task.sources, scan.ranges);
  for (const requirement of sourceRequirements(survey, scan, scan.localObservations)) scan.items.push(requirement.work);
  const routes = fieldRoutes(ports?.fieldRoutes);
  if (routes?.length) scan.transfers = routes.map(route => traceFields(scan, task.sources, route));
  task.scan = scan;
  attachFieldEvidence(task);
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
  function groupBy<T>(values: Iterable<T>, key: (item: T) => string) {
    const groups = new Map<string, T[]>();
    for (const value of values) {
      const group = key(value);
      const list = groups.get(group);
      if (list) list.push(value);
      else groups.set(group, [value]);
    }
    return groups;
  }
  const entries = groupBy(rows.filter(row => row.kind === 'entry'), row => row.name ?? '');
  const messages = groupBy(rows.filter(row => row.kind === 'message'), row => row.name ?? '');
  for (const row of rows) {
    if (row.kind !== 'message' && row.kind !== 'use') continue;
    const matches = row.kind === 'use' ? [...new Set([row.uses, row.target])]
      .flatMap(name => name ? entries.get(name) ?? [] : [])
      : (messages.get(row.name ?? '') ?? []).filter(other => other.way !== row.way &&
        other.version === row.version && other.correlation?.some(key => row.correlation?.includes(key)));
    row.matches = matches.map(match => match.id);
    rows.push({
      id: digest(row.id + 'gap'), kind: 'gap', by: 'scan', where: row.source + '/' + row.path + ':' + row.line,
      why: matches.length ? '仅有静态匹配，实际接线未核' : '未匹配到另一端',
      affects: row.entry, evidence: [...row.evidence, ...matches.flatMap(match => match.evidence)],
    });
  }
  const identity = (row: Row) => canonical([row.source, row.path, row.origin, row.entry]);
  const byEntry = groupBy(rows.filter(row => row.entry), identity);
  const states = groupBy(rows.filter(row => row.kind === 'state'), row => canonical([row.source, row.path, row.origin]));
  const localFacts = groupBy(scan.facts, fact => canonical([fact.source, fact.path, fact.entry]));
  const factsById = groupBy(scan.facts.keys(), index => scan.facts[index]!.id);
  const indexOfFact = new Map(scan.facts.map((fact, index) => [fact, index]));
  for (const outcome of rows.filter(row => row.kind === 'exit')) {
    const onPath = (when: [string, boolean][] = []) => when.every(([id, yes]) =>
      outcome.when?.some(([guard, branch]) => guard === id && branch === yes));
    const group = byEntry.get(identity(outcome))!.filter(row =>
      row.kind === 'exit' ? row === outcome : onPath(row.when));
    if (outcome.entry?.includes('/')) {
      const parent = outcome.entry.split('/')[0];
      group.push(...(byEntry.get(identity({ ...outcome, entry: parent })) ?? []).filter(row =>
        row.kind !== 'exit' && row.line! <= outcome.line! && onPath(row.when)));
    }
    const owners = new Set(group.map(row => row.on).filter(Boolean));
    group.push(...(states.get(canonical([outcome.source, outcome.path, outcome.origin])) ?? [])
      .filter(row => owners.has(row.owner)));
    const factIndexes = new Set((outcome.when ?? []).flatMap(([id]) => factsById.get(id) ?? []));
    for (const fact of localFacts.get(canonical([outcome.source, outcome.path, outcome.entry])) ?? []) {
      if (fact.line <= outcome.line! && onPath(fact.when)) factIndexes.add(indexOfFact.get(fact)!);
    }
    const facts = [...factIndexes].sort((a, b) => a - b).map(index => scan.facts[index]!);
    const evidence = [...new Set([...group, ...facts].flatMap(item => item.evidence))];
    const question = '核对 ' + outcome.source + '/' + outcome.path + ':' + outcome.line + ' ' +
      outcome.entry + ' 的结果 ' + outcome.returns +
      '，哪些条件、其他使用者或相反证据会改变解释？';
    scan.items.push({ item: digest(outcome.id + 'item'), question, rows: group.map(row => row.id), evidence });
  }
}
