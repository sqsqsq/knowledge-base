import { userInfo } from 'node:os';
import { conventionMembership } from '../adapters/sources/convention-membership.mjs';
import { directory } from '../adapters/workspace/registration.mjs';
import { readConventionRecord, saveConventionRecord } from '../adapters/workspace/convention-store.mjs';
import { parseSaved } from '../app/configuration.mjs';
import { projectConventionFrame } from '../app/production/convention-frame.mjs';
import { conventionMaterial } from '../app/production/convention-material.mjs';
import { advance } from '../app/production/item.mjs';
import { admittedProposal } from '../knowledge/convention-collaboration/compose.mjs';
import { parseProposal } from '../knowledge/conventions/format.mjs';
import { conventionWorkspaceV } from '../ports/convention-workspace.mjs';
import type { ConventionTaskExpectation, ConventionTaskPin, ConventionTaskSelection, ConventionTrialPoint, ConventionWorkspaceHost,
  WorkspaceConventionFrame, WorkspaceProposalInput } from '../ports/convention-workspace.mjs';
import type { ConventionGuidance, SharedConventionProposal } from '../ports/convention-collaboration.mjs';
import type { ConventionFrame, ConventionResult, ManagedConventions, ProposalInput } from '../ports/conventions.mjs';
import type { Ports } from '../ports/workspace.mjs';
import { canonical, digest, Problem } from '../shared/values.mjs';
import { conventionRevision, conventionsV, prepareConventionProposal, recognizeConventions, summarizeConventionEvidence } from './conventions.mjs';
import { productionRuntime } from './production-runtime.mjs';

export { conventionWorkspaceV } from '../ports/convention-workspace.mjs';
export type * from '../ports/convention-workspace.mjs';

type Purpose = Parameters<ConventionWorkspaceHost['grant']>[1];
type ReadExpectation = ConventionTaskExpectation | string;
type SavedProposal = {
  conventionWorkspaceV: 1; kind: 'proposal'; revision: string; pin: ConventionTaskPin; site?: string;
  actor: string; scope: string; draft: WorkspaceProposalInput; shared: SharedConventionProposal;
};
export type WorkspaceConventionReceipt = {
  conventionWorkspaceV: 1; kind: 'trial' | 'use'; revision: string; pin: ConventionTaskPin;
  material: string; site: string; actor: string; scope: string;
  proposal?: string; baseline: ConventionResult; candidate?: ConventionResult;
};

const id = (input: unknown) => digest(canonical(input));
const nonempty = (input: unknown): input is string => typeof input === 'string' && !!input.trim();
const invalid = () => new Problem('invalid_arguments', '技术约定工作区请求不支持');
const changed = () => new Problem('stale_input', '技术约定依赖的任务、处理或材料已变化，请重查');
const denied = () => new Problem('out_of_scope', '当前范围未授权相应技术约定材料或提议');
function expectTask(expected: ConventionTaskExpectation | undefined): asserts expected is ConventionTaskExpectation {
  if (!nonempty(expected?.input) || !Number.isSafeInteger(expected.revision) || expected.revision < 0) throw invalid();
}
function expectRead(expected: ReadExpectation) {
  if (typeof expected !== 'string') expectTask(expected);
  else if (!nonempty(expected)) throw invalid();
}
function missing(limits: ReadonlySet<string>) {
  if (limits.has('source_restricted')) return denied();
  if (limits.has('source_changed')) return changed();
  if (limits.has('material_unavailable')) return new Problem('unavailable', '当前无法读回固定约定材料');
  return denied();
}
function shape(input: unknown, fields: string[]): input is Record<string, unknown> {
  return !!input && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).every(key => fields.includes(key));
}
function references(input: unknown): ProposalInput['evidence'] {
  if (!Array.isArray(input) || input.some(row => !shape(row, ['purpose', 'reference']) || !nonempty(row.reference) ||
      typeof row.purpose !== 'string' || !['support', 'counterexample', 'prior_path'].includes(row.purpose))) throw invalid();
  return input;
}
function draft(input: unknown): WorkspaceProposalInput {
  if (shape(input, ['kind', 'input']) && input.kind === 'rule') return { kind: 'rule', input: parseProposal(input.input) };
  if (shape(input, ['kind', 'proposed', 'evidence']) && input.kind === 'guidance' &&
      shape(input.proposed, ['question', 'scope', 'materials', 'counterexamples'])) {
    const evidence = references(input.evidence);
    const { change } = admittedProposal({ workspace: 'local', revision: 'draft', evidence, change: {
      kind: 'guidance', proposed: input.proposed as ConventionGuidance,
    } });
    if (change.kind === 'guidance') return { kind: 'guidance', proposed: change.proposed, evidence };
  }
  throw invalid();
}

function localGrant(pin: ConventionTaskPin, purpose: Purpose) {
  if (purpose === 'export') return;
  const user = userInfo();
  return { actor: id([user.username, user.uid]), scope: pin.workspace };
}

export function assembleWorkspaceConventions(root: string, ports?: Ports, host?: ConventionWorkspaceHost) {
  if (host && host.conventionWorkspaceV !== conventionWorkspaceV) throw invalid();
  const base = directory(root);
  const runtime = productionRuntime(base, ports);
  const io = runtime.production;
  function registration() {
    if (runtime.retired()) throw changed();
    const raw = runtime.load();
    if (!raw) throw new Problem('unavailable', '请先登记正式工作区');
    return parseSaved(raw);
  }
  async function study(selection: ConventionTaskSelection, purpose: Purpose, expected?: ReadExpectation) {
    if (!nonempty(selection?.task) || selection.item !== undefined && !nonempty(selection.item) ||
        selection.site !== undefined && !nonempty(selection.site)) throw invalid();
    const saved = registration();
    const history = io.state.histories(saved.workspace, selection.task, selection.item)[0];
    if (!history?.task.scan) throw new Problem('unavailable', '请先完成任务的固定来源清点');
    if (history.task.guide !== io.state.fingerprint() || history.task.version !== runtime.version) throw changed();
    const { next } = advance(history);
    if (typeof expected === 'string' ? next.input !== expected :
        expected && (next.input !== expected.input || next.revision !== expected.revision)) throw changed();
    const pin = { workspace: saved.workspace, task: history.task.task, item: history.task.item, input: next.input,
      revision: next.revision, processing: history.task.guide, question: next.question };
    const grant = await (host ? host.grant(pin, purpose) : localGrant(pin, purpose));
    if (!grant || !nonempty(grant.actor) || !nonempty(grant.scope)) throw denied();
    const check = runtime.inspect(saved);
    const data = conventionMaterial(io, check, history, pin, conventionMembership(runtime.ports?.sourceProvider));
    const work = history.task.scan.items.find(row => row.item === pin.item)?.investigation;
    if (work && !data.anchor(work.source, work.path)) throw missing(data.limits);
    const site = selection.site && data.site(selection.site);
    if (selection.site && !site) throw missing(data.limits);
    return { history, pin, grant, data, work, site: site || undefined };
  }
  type Study = Awaited<ReturnType<typeof study>>;

  function frame(study: Study): WorkspaceConventionFrame {
    const { site, data } = study;
    if (!site) throw new Problem('invalid_arguments', '请从当前工作项清单选择原位观察');
    const related = host?.projection ? data.all() : [site];
    return projectConventionFrame(data.material(site, related), host?.projection, data.complete, data.snapshotSet());
  }

  function basis(study: Study, refs: ProposalInput['evidence']) {
    const ids = refs.map(row => row.reference);
    const catalog = study.data.basis(ids);
    if (summarizeConventionEvidence(catalog, ids).unresolved) throw missing(study.data.limits);
    return catalog;
  }

  async function catalog(selection: ConventionTaskSelection, after?: string, limit = 64) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 128 || after !== undefined && !nonempty(after)) throw invalid();
    const current = await study(selection, 'investigate');
    const page = current.data.catalog(after, limit);
    if (current.work && !page.sites.length && page.limits.includes('source_restricted')) throw denied();
    return { conventionWorkspaceV, pin: current.pin, work: current.work, ...page };
  }

  async function prepare(selection: ConventionTaskSelection, expected: ConventionTaskExpectation, input: unknown) {
    expectTask(expected);
    const current = await study(selection, 'investigate', expected);
    const parsed = draft(input);
    const { pin, grant } = current;
    const refs = parsed.kind === 'rule' ? parsed.input.evidence : parsed.evidence;
    const evidence = basis(current, refs);
    let change: SharedConventionProposal['change'];
    let proposal;
    if (parsed.kind === 'rule') {
      const previous = await host?.previous?.(pin, parsed.input.rule.identity) ?? null;
      const before = previous ? conventionRevision(previous) : null;
      proposal = prepareConventionProposal({ workspace: pin.workspace, task: pin.task, processing: pin.processing,
        ...grant, before, evidence }, parsed.input);
      change = { kind: 'rule', before, previous, proposed: proposal.input.rule };
    } else {
      change = { kind: 'guidance', proposed: parsed.proposed };
    }
    const revision = id([pin, current.site?.id, grant, parsed, change, proposal?.revision]);
    const shared = admittedProposal({ workspace: pin.workspace, revision, evidence: refs, change });
    const record: SavedProposal = { conventionWorkspaceV, kind: 'proposal', revision, pin, site: current.site?.id,
      ...grant, draft: parsed, shared };
    saveConventionRecord(base, current.history, record);
    return { status: 'local' as const, revision, pin, site: current.site?.id, kind: parsed.kind };
  }

  async function saved(revision: string, purpose: Purpose) {
    if (!nonempty(revision)) throw invalid();
    const record = readConventionRecord<SavedProposal>(base, registration().workspace, 'proposal', revision);
    if (!record) throw denied();
    const current = await study({ task: record.pin.task, item: record.pin.item, site: record.site }, purpose, record.pin);
    if (current.grant.scope !== record.scope) throw denied();
    if (current.pin.processing !== record.pin.processing) throw changed();
    const evidence = basis(current, record.shared.evidence);
    return { record, current, evidence };
  }

  async function review(revision: string) {
    const { record, evidence } = await saved(revision, 'review');
    return { status: 'local' as const, revision, pin: record.pin, site: record.site, draft: record.draft,
      basis: summarizeConventionEvidence(evidence, record.shared.evidence.map(row => row.reference)) };
  }

  async function localProposal(revision: string): Promise<SharedConventionProposal> {
    if (!host?.disclose) throw denied();
    const { record, current } = await saved(revision, 'export');
    const { shared } = record;
    if (!shared.evidence.some(ref => ref.purpose === 'support')) throw denied();
    if (shared.change.kind === 'rule') {
      const now = await host.previous?.(current.pin, shared.change.proposed.identity) ?? null;
      if ((now ? conventionRevision(now) : null) !== shared.change.before) throw changed();
    }
    const grant = await host.disclose({ task: current.pin, ...current.grant, proposal: structuredClone(shared) });
    if (!grant) throw denied();
    const evidence = shared.evidence.map(({ purpose, reference }) => {
      const disclosed = Object.hasOwn(grant, reference) ? grant[reference] : undefined;
      if (!nonempty(disclosed) || disclosed === reference) throw denied();
      return { purpose, reference: disclosed };
    });
    const checked = await saved(revision, 'export');
    if (canonical(checked.current.grant) !== canonical(current.grant)) throw denied();
    return admittedProposal({ ...shared, evidence });
  }

  async function installed(pin: ConventionTaskPin, frame: ConventionFrame): Promise<ManagedConventions | undefined> {
    const use = await host?.use?.(pin, structuredClone(frame));
    if (!use || use.status === 'raw') return;
    if (use.binding.installation !== use.pin || use.binding.processing !== pin.processing ||
        use.binding.conventionV !== conventionsV) throw changed();
    return use.binding;
  }

  function saveResult(current: Study, data: Omit<WorkspaceConventionReceipt, 'conventionWorkspaceV' | 'revision' | 'actor' | 'scope'>) {
    const record: WorkspaceConventionReceipt = { conventionWorkspaceV, ...data, ...current.grant,
      revision: id([data, current.grant]) };
    return saveConventionRecord(base, current.history, record);
  }

  async function trial(revision: string, point?: ConventionTrialPoint) {
    const prepared = await saved(revision, 'investigate');
    const { record, evidence } = prepared;
    if (point) {
      if (!nonempty(point.site)) throw invalid();
      expectTask(point.expected);
    }
    const current = point ? await study({ task: record.pin.task, item: point.item, site: point.site },
      'investigate', point.expected) : prepared.current;
    if (current.grant.scope !== record.scope) throw denied();
    if (record.shared.change.kind !== 'rule') throw new Problem('invalid_arguments', '调查指引通过独立复读验证');
    const { frame: observations, material, pin } = frame(current);
    const active = await installed(pin, observations);
    const baseline = recognizeConventions(active, observations);
    const { proposed, before } = record.shared.change;
    const prior = active?.rules ?? [];
    const replacing = prior.filter(row => conventionRevision(row.rule) === before);
    if (before !== null && !replacing.length) throw changed();
    const support = record.shared.evidence.filter(row => row.purpose === 'support').map(row => row.reference);
    // A provisional method may replay with its checked source basis. Its output is
    // stored exclusively in a shadow receipt and never added to production observations.
    const hypothetical = id(['shadow-method', record.revision, support]);
    const candidate = recognizeConventions({
      conventionV: conventionsV, processing: pin.processing, installation: 'shadow:' + record.revision,
      rules: [...prior.filter(row => !replacing.includes(row)), { rule: proposed, reference: hypothetical, evidence: [hypothetical] }],
    }, { ...observations, evidence: [...new Map([...observations.evidence, ...evidence].map(row => [row.id, row])).values(),
      { id: hypothetical, route: 'managed', parents: support }] });
    return saveResult(current, { kind: 'trial', pin, site: observations.site, proposal: revision, material, baseline, candidate });
  }

  async function observe(selection: ConventionTaskSelection, expected: ReadExpectation) {
    expectRead(expected);
    const current = await study(selection, 'investigate', expected);
    const observed = frame(current);
    const baseline = recognizeConventions(await installed(observed.pin, observed.frame), observed.frame);
    return saveResult(current, { kind: 'use', pin: observed.pin, site: observed.frame.site, material: observed.material, baseline });
  }

  async function receipt(kind: WorkspaceConventionReceipt['kind'], revision: string) {
    if (!nonempty(revision) || kind !== 'use' && kind !== 'trial') throw invalid();
    const result = readConventionRecord<WorkspaceConventionReceipt>(base, registration().workspace, kind, revision);
    if (!result) throw denied();
    const current = await study({ task: result.pin.task, item: result.pin.item, site: result.site }, 'review', result.pin);
    if (current.grant.scope !== result.scope) throw denied();
    const observed = frame(current);
    if (observed.material !== result.material) throw changed();
    const baseline = recognizeConventions(await installed(observed.pin, observed.frame), observed.frame);
    if (canonical(baseline) !== canonical(result.baseline)) throw changed();
    if (result.proposal) await saved(result.proposal, 'review');
    return result;
  }
  return { catalog, prepare, review, trial, observe, receipt, localProposal,
    frame: async (selection: ConventionTaskSelection, expected: ReadExpectation) => {
      expectRead(expected);
      return frame(await study(selection, 'investigate', expected));
    } };
}
