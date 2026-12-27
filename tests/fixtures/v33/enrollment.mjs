import { readFileSync } from 'node:fs';
import { Portal } from '../v31/raw/portal.mjs';
import { connect } from '../v31/raw/f2.mjs';
import { register } from '../v31/raw/registry.mjs';
import { channels, enrollmentSource, initialStates, replayDecision } from '../v32/enrollment.mjs';

export const sourceFiles = ['portal.mjs', 'f2.mjs', 'registry.mjs', 'standard/settings.json', 'partner/settings.json'];
export { enrollmentSource };
export const enrollmentGoal = '新增一种绑卡方式。';
export const enrollmentQuestion = { id: 'binding-use', question: enrollmentGoal, role: '本次提问者', purpose: 'impact' };

const link = 'linked-card';
const application = 'separate-case';
const neighboringApplication = 'neighbor-case';
const receipt = (caseId, decision) => ({ type: 'grant.decided.v1', caseId, decision });

// The driver is test-owned. It runs the public fixture outside any KB workspace.
function run(installation, state, steps) {
  const settings = JSON.parse(readFileSync(new URL(`${installation}/settings.json`, enrollmentSource), 'utf8'));
  const registered = register(state, settings.extra);
  const calls = [];
  const journal = [];
  const dispatch = connect({ find(key) { calls.push(key); return registered.find(key); } }, settings);
  const portal = new Portal(dispatch, { request: (...args) => journal.push(args) });
  const snapshot = () => ({
    ...structuredClone(state),
    bindingKeys: Object.keys(state.bindings),
    ownBinding: Object.hasOwn(state.bindings, link),
  });
  return steps.map(([action, input]) => {
    const before = snapshot();
    const callStart = calls.length;
    const journalStart = journal.length;
    const result = action === 'open' ? portal.open(input.link, input.caseId, input.channel)
      : action === 'receive' ? registered.receive(input)
        : dispatch('cards', 'restore', input);
    return { action, input: structuredClone(input), before, result, after: snapshot(),
      calls: calls.slice(callStart), journal: journal.slice(journalStart) };
  });
}

function initialState(reusable, cases = {}, bindings = {}) {
  return { bindings, reusable: reusable ? [link] : [], cases, outbox: [], forwarded: [] };
}

const open = (caseId = application, channel = 'ordinary') => ['open', { link, caseId, channel }];
const receive = (caseId, decision) => ['receive', receipt(caseId, decision)];
const restore = (...previous) => ['restore', previous.length ? { link, previous: previous[0] } : { link }];

export function enrollmentObservations() {
  const opens = [];
  for (const installation of ['standard', 'partner']) {
    for (const channel of channels) {
      for (const reusable of [false, true]) {
        for (const state of initialStates) {
          const cases = state === 'NONE' ? {} : { [application]: state };
          const [observed] = run(installation, initialState(reusable, cases), [open(application, channel)]);
          opens.push({ id: `open-${opens.length + 1}`, 安装: installation, 渠道: channel,
            复用资格: reusable, initialState: state, ...observed });
        }
      }
    }
  }
  const decisions = ['approve', 'reject'].flatMap((decision, index) =>
    initialStates.map((state, offset) => ({
      id: `decision-${index * initialStates.length + offset + 1}`, ...replayDecision(state, decision),
    })));
  const sequences = [
    ['reopen', initialState(false), [
      open(), open(neighboringApplication),
      receive(application, 'approve'), receive(application, 'approve'),
      open(), receive(application, 'approve'), receive(neighboringApplication, 'reject'),
    ]],
    ['restore-approve', initialState(false, {}, { [link]: 'INACTIVE' }), [
      open(), restore('INACTIVE'), receive(application, 'approve'),
    ]],
    ['restore-reject', initialState(false, {}, { [link]: 'INACTIVE' }), [
      open(), restore('INACTIVE'), receive(application, 'reject'),
    ]],
    ['no-restore-approve', initialState(false, {}, { [link]: 'INACTIVE' }), [
      open(), receive(application, 'approve'),
    ]],
    ['no-restore-reject', initialState(false, {}, { [link]: 'INACTIVE' }), [
      open(), receive(application, 'reject'),
    ]],
    ['restore-omitted', initialState(false), [open(), restore()]],
    ['restore-undefined', initialState(false), [open(), restore(undefined)]],
    ['restore-null', initialState(false, {}, { [link]: null }), [open(), restore(null)]],
  ];
  const continuity = sequences.flatMap(([sequence, state, steps]) =>
    run('standard', state, steps).map((observed, index) => ({
      id: `${sequence}-${index + 1}`, sequence, step: index + 1, 安装: 'standard',
      ...observed, inputKeys: Object.keys(observed.input),
    })));
  return { opens, decisions, continuity };
}

// Raw observations may be disclosed as a separately authorized test source. It has no candidate IDs or target answers.
export function enrollmentTranscript(observed = enrollmentObservations()) {
  return [...observed.opens, ...observed.decisions, ...observed.continuity].map(row => JSON.stringify(row)).join('\n') + '\n';
}

// The existing test-side map. State comes from the pre-call observation.
export function inputsForObservation(row) {
  return Object.hasOwn(row, '复用资格')
    ? { 安装: row.安装, 渠道: row.渠道, 复用资格: row.复用资格, state: row.initialState }
    : { 决定: row.决定, state: row.initialState };
}

export function openingInputControls(row) {
  const complete = inputsForObservation(row);
  const { 复用资格, 安装, ...common } = complete;
  return {
    complete,
    sameText: { ...complete, 复用资格: String(复用资格) },
    noReuseEligibility: { ...common, 安装 },
    noInstallation: { ...common, 复用资格 },
  };
}
