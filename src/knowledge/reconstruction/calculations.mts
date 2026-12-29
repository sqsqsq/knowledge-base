import { createRequire } from 'node:module';
import type { Frame } from './rules.mjs';
import type { Row, Fact } from './inventory.mjs';
import type { Scalar } from '../model/semantics.mjs';

const load = createRequire(import.meta.url);
type Card = { id: string; title: string; reasons: string[] };
type Finding = {
  state: string; signal: string; detail: {
    absent?: string[]; tests?: { state: string; signal: string; detail: {
      choices?: { id: string }[]; effect?: string;
    } }[];
  };
  question: string; subject: string; scope: string; snapshot: string;
  basis: { ref: string; locator: string }[];
};
const engine = load('../../rules/index.mjs') as {
  evaluate(id: string, packet: object): Finding;
  next(result: Finding, task?: object): unknown;
  attachNote(result: Finding, note: object): { annotation: unknown };
};
const planner = load('../../rules/plan.mjs') as {
  plan(frame: object): Card[];
  guide(id: string): { check: { op: string }; [key: string]: unknown };
};
const modeling = load('../../rules/modeling.mjs') as {
  requirements(ids: string[]): unknown;
  fromDraft(draft: object): unknown;
};

export function investigationPlan(incomplete: boolean, rows: Row[], facts: Fact[], frame: Frame) {
  const events = ['new_investigation'];
  if (incomplete) events.push('incomplete');
  const goals = ['audit', 'evidence'];
  if (rows.some(row => row.kind === 'event')) goals.push('lifecycle');
  const selected = planner.plan({ events, goals });
  const guides = selected.map(item => planner.guide(item.id));
  const requirements = modeling.requirements(selected.map(item => item.id));
  const locations: Record<string, object> = Object.create(null);
  for (const fact of facts) {
    for (const ref of fact.evidence) {
      if (frame.verified.has(ref)) locations[ref] = {
        origin: fact.source + '/' + fact.path, line: fact.line, excerpt: fact.text,
      };
    }
  }
  const slots = rows.filter(row => row.kind === 'use' || row.kind === 'event' && row.effect === 'read')
    .map(row => ({ slot: row.id, carrier: row.kind === 'use' ? 'references' : 'reads', evidence: row.evidence }));
  const draft = modeling.fromDraft({ status: 'structural_draft', snapshot: frame.snapshot, locations, slots });
  return { selected: selected.map(item => ({ ...item, state: 'unchecked' })), guides, requirements, draft };
}

type Observation = { ref: string; locator: string; data: object };
type MatrixRow = { id: string; when: Record<string, Scalar | Scalar[]>; effect: string };

export function calculations(frame: Frame) {
  const selected = planner.plan({ goals: ['audit'] });
  function check(op: string, observations: Observation[], context: object, subject: string) {
    const card = selected.find(item => planner.guide(item.id).check.op === op);
    if (!card) throw new Error('Missing judgment registration');
    const { scope, snapshot } = frame;
    return engine.evaluate(card.id, {
      scope, snapshot, subject, context,
      observations: observations.map(row => ({ ...row, status: 'available', scope, snapshot })),
    });
  }
  function coverage(rows: Row[], written: string[]) {
    const observations: Observation[] = rows.map(row => ({
      ref: 'list:' + row.id, locator: row.evidence.join(',') || row.id,
      data: { kind: 'expect', item: row.id, inventory: row.by },
    }));
    for (const item of new Set(written)) observations.push({
      ref: 'branch:' + item, locator: item, data: { kind: 'found', item, inventory: '' },
    });
    return check('coverage', observations, {}, frame.subject);
  }
  function matrix(subject: string, points: Record<string, Scalar>[], rows: MatrixRow[]) {
    return check('matrix', rows.map(row => ({ ref: row.id, locator: row.id, data: row })), { points }, subject);
  }
  function follow(finding: Finding, note?: { text: string; refs: string[] }) {
    const { scope, subject, snapshot, question } = finding;
    const annotation = note && engine.attachNote(finding, { ...note, scope, subject, snapshot, question }).annotation;
    return { question, subject, state: finding.state, signal: finding.signal, follow: engine.next(finding), annotation };
  }
  return { coverage, matrix, follow };
}
