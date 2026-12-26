import { createRequire } from 'node:module';
import { object, list, text } from './consume-contract.mjs';
import { canonical, Problem } from './values.mjs';

const load = createRequire(import.meta.url);
type Card = { id: string; reasons: string[]; title: string };
type Step = { id: string; reasons: string[]; finding: { question: string; state: string; signal: string;
  scope: string; snapshot: string; subject: string; basis: { ref: string; locator: string }[] }; follow: object };
const planner = load('../rules/plan.mjs') as {
  goals: object; events: object; guide(id: string): { check: { op: string; args?: string[]; observe?: { kind: string; field: string } } };
  plan(request: object): Card[];
  runPlan(frame: object, inputs: object, task: object): { steps: Step[]; requirements: unknown; referrals: unknown };
};
const { attachNote } = load('../rules/index.mjs') as {
  attachNote(finding: object, note: object): { annotation: unknown };
};
const { active } = load('../rules/shared.mjs') as { active: (interval: object, day: string) => boolean | null };
type Request = { goals?: string[]; events?: string[]; suggestions?: string[]; subject: string;
  inputs?: Record<string, { refs: string[]; context?: object; note?: { text: string; refs: string[] } }> };
type Frame = { scope: string; snapshot: string };
type Definition = { metric: string; unit: string; from: string; until?: string | null; status?: string };
type RecordSource = { locator: string; rows: object[]; subject: string; definition?: Definition;
  obligations?: { decision: string; outcomes?: string[] }[] };
type TaskContext = { sources: string[]; known: Set<string>; records: { source: string; ref?: string; subject: string;
  operations: string[]; kind: 'observation' | 'decision' | 'metric' }[] };

export function choices() {
  return { goals: Object.keys(planner.goals), events: Object.keys(planner.events) };
}

function metric(defined: Definition[], context: { metric?: unknown; unit?: unknown; cutoff?: unknown }) {
  const matches = defined.filter(row => object(row) && text(row.metric) && text(row.unit) &&
    row.metric === context.metric && row.unit === context.unit);
  if (!matches.length || !text(context.cutoff)) return false;
  try {
    return new Set(matches.filter(row => active(row, context.cutoff as string)).map(canonical)).size === 1;
  } catch {
    return false;
  }
}

export function judges(request: Request, frame: Frame, resolve: (ref: string) => RecordSource, task?: TaskContext) {
  const invalid = () => { throw new Problem('invalid_arguments', '判定请求、作用点或依据格式无效'); };
  if (!object(request) || !text(request.subject) ||
      Object.keys(request).some(name => !['subject', 'goals', 'events', 'suggestions', 'inputs'].includes(name)) ||
      [request.goals, request.events, request.suggestions].some(value => value !== undefined && !list(value)) ||
      request.inputs !== undefined && !object(request.inputs)) invalid();
  const { goals, events, suggestions, subject } = request;
  const selection = { goals, events, suggestions };
  let selected;
  try {
    selected = planner.plan(selection);
  } catch {
    throw new Problem('invalid_arguments', '未知任务目标或事件');
  }
  const inputs: Record<string, object> = Object.create(null);
  const definitions = new Map<string, (Definition & { ref: string; locator: string })[]>();
  const dependencies: object[] = [];
  const sourcesByQuestion: Record<string, string[]> = Object.create(null);
  for (const card of selected) sourcesByQuestion[card.id] = task?.sources ?? [];
  for (const [id, input] of Object.entries(request.inputs ?? {})) {
    if (!selected.some(row => row.id === id) || !object(input) || !list(input.refs) ||
        Object.keys(input).some(name => !['context', 'refs', 'note'].includes(name)) ||
        input.note && (!text(input.note.text) || !list(input.note.refs) || Object.keys(input.note).some(name => !['refs', 'text'].includes(name))) ||
        input.context !== undefined && !object(input.context)) invalid();
    const { op: operation, observe, args } = planner.guide(id).check;
    const records = task?.records.filter(row => row.subject === subject && row.operations.includes(operation)) ?? [];
    const definitionsForInput: (Definition & { ref: string; locator: string })[] = [];
    const selectedRefs = new Set(input.refs);
    if (operation === 'permit' && input.refs.length) {
      for (const row of records) if (row.ref) selectedRefs.add(row.ref);
    }
    const unavailable = () => [{ status: 'unverified' }];
    const observations = [...selectedRefs].flatMap(ref => {
      const record = records.find(row => row.ref === ref);
      if (!record) {
        if (!task?.known.has(ref)) throw new Problem('out_of_scope', '依据未在本项登记');
        if (!task?.records.some(row => row.ref === ref)) return unavailable();
        throw new Problem('out_of_scope', '记录用途或作用点不符');
      }
      const source = resolve(ref);
      if (source.subject !== subject || !Array.isArray(source.rows) || !source.rows.every(object)) {
        throw new Problem('out_of_scope', '依据作用点或记录范围不符');
      }
      if (operation === 'rate' && (record.kind !== 'metric' || source.definition?.status !== undefined &&
          !['approved', 'active', 'current'].includes(source.definition.status))) return unavailable();
      if (source.definition) definitionsForInput.push({ ...source.definition, ref, locator: source.locator });
      for (const duty of source.obligations ?? []) {
        if (text(duty.decision) && (duty.outcomes === undefined || list(duty.outcomes))) {
          dependencies.push({ ...frame, subject, question: id, decision: duty.decision, outcomes: duty.outcomes });
        }
      }
      return source.rows.flatMap((data, index) => {
        const row = data as Record<string, unknown>;
        const businessStatus = observe?.kind === row.kind && observe?.field === 'status' ||
          record.kind === 'observation' && args?.includes('status');
        if (!businessStatus && row.status !== undefined && !['approved', 'active', 'current'].includes(String(row.status)) ||
            row.kind === 'proposal' && 'over' in row || ('over' in row || operation === 'permit') && record.kind !== 'decision') {
          return unavailable();
        }
        if (operation === 'rate') {
          const context = input.context as Record<string, unknown> | undefined;
          if (row.metric === context?.metric && (!row.unit || !row.cutoff)) return unavailable();
        }
        return [{
          ...frame, data, ref: ref + '#' + (index + 1), status: 'available',
          locator: source.locator + ' 第 ' + (index + 1) + ' 项',
        }];
      });
    });
    sourcesByQuestion[id] = (task?.sources ?? []).filter(source => {
      const expected = records.filter(row => row.source === source);
      return expected.some(row => !row.ref || !selectedRefs.has(row.ref));
    });
    if (operation === 'permit' && records.some(row => !row.ref)) observations.push({ status: 'unverified' });
    if (operation === 'rate') {
      definitions.set(id, definitionsForInput);
      if (!metric(definitionsForInput.map(({ ref: _, locator: __, ...definition }) => definition), input.context ?? {})) {
        inputs[id] = { observations: [{ status: 'unverified' }] };
        continue;
      }
    }
    inputs[id] = { observations, context: input.context };
  }
  const result = planner.runPlan({ ...selection, ...frame, subject }, inputs, {
    dependencies, sourcesByQuestion, intent: dependencies.length ? 'deliver' : 'query',
  });
  const steps = result.steps.map(step => {
    const declared = definitions.get(step.id);
    if (step.finding.state !== 'denied' && declared) {
      step.finding.basis.push(...declared.map(({ ref, locator }) => ({ ref, locator })));
    }
    const note = request.inputs?.[step.id]?.note;
    const annotation = note && attachNote(step.finding, {
      ...frame, subject, question: step.id, ...note,
    }).annotation;
    return { ...step, annotation, guide: planner.guide(step.id), definitions: definitions.get(step.id) };
  });
  return { ...result, steps };
}
