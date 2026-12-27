import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { installationFixture } from '../../convention-installation.mjs';
import { enrollment } from './cases.mjs';

const known = (value, evidence) => ({ state: 'known', value, evidence });
const members = (...values) => ({ kind: 'members', values });
const irrelevant = { kind: 'irrelevant' };
const context = name => ({ from: 'context', name });
const field = name => ({ from: 'field', name });
const ref = value => createHash('sha256').update(value).digest('hex');
const scope = [{ framework: members('F2'), channel: irrelevant, grayPartner: irrelevant }];
export const routeIdentity = { family: 'ordered-request', role: 'selection', output: 'effective-service' };
export const routeRule = {
  conventionV: 1, identity: routeIdentity, scope,
  operation: { op: 'select', cases: [{ when: [
    { input: field('service'), values: ['pay'] }, { input: field('operation'), values: ['enroll'] },
    { input: context('channel'), values: ['gray'] }, { input: context('grayPartner'), values: [true] },
  ], value: { from: 'literal', value: 'partner' } }], otherwise: field('service') },
};

export const routingPorts = {
  version: 'v31-ordered-request-test-port',
  localObservations: {
    observationV: 1, version: 'v31-ordered-request-observations',
    observe({ source, path, snapshot, text }) {
      const address = (line, fact) => ({ at: { source, path, snapshot, line, end: line, column: 1 }, fact });
      const observations = text.split(/\r?\n/).flatMap((text, index) => {
        const line = index + 1;
        if (path === 'probes.json' && text.trim().startsWith('{')) {
          const { service, operation, channel } = JSON.parse(text.trim().replace(/,$/, ''));
          return [address(line, { kind: 'registration', role: 'lookup', key: [service, operation], target: channel })];
        }
        const setting = path === 'settings.json' && /"grayPartner": (true|false)/.exec(text);
        if (setting) return [address(line, { kind: 'registration', role: 'configure', key: ['grayPartner', setting[1] === 'true'] })];
        if (path === 'f2.mjs' && text.includes('settings.grayPartner')) {
          return [address(line, { kind: 'registration', role: 'configure', key: ['framework', 'F2'] })];
        }
        if (path === 'registry.mjs' && text.includes("type: 'grant.requested.v1'")) {
          return [address(line, { kind: 'message', direction: 'send', name: 'grant.requested',
            version: 'v1', correlation: ['linkId', 'caseId'] })];
        }
        return [];
      });
      if (observations.length) return { observationV: 1, observations };
    },
  },
};

const isObservation = site => site.route === 'managed' && site.local.fact.kind === 'registration';
export const probe = (site, channel) => isObservation(site) && site.local.at.path === 'probes.json' && site.local.fact.target === channel;
const configurationSite = (site, key) => isObservation(site) && site.local.fact.key[0] === key;

export function routingHost(actor, currentInstallation, installation) {
  return {
    conventionWorkspaceV: 1,
    grant: () => ({ actor, scope: 'public-trial' }),
    disclose: ({ proposal }) => Object.fromEntries(proposal.evidence.map(({ reference }) => [reference, 'review:' + ref(reference)])),
    projection: {
      version: 'v31-probe-projection',
      observe({ site, sites }) {
        if (!isObservation(site) || site.local.at.path !== 'probes.json') return;
        const framework = sites.find(row => configurationSite(row, 'framework'));
        const toggle = sites.find(row => configurationSite(row, 'grayPartner'));
        const { key, target } = site.local.fact;
        return { unit: 'request-assembly', dimensions: ['framework', 'channel', 'grayPartner'],
          context: { channel: known(target, [site.evidence]),
            framework: framework ? known(framework.local.fact.key[1], [framework.evidence]) : { state: 'unknown' },
            grayPartner: toggle ? known(toggle.local.fact.key[1], [toggle.evidence]) : { state: 'unknown' } },
          fields: { service: known(key[0], [site.evidence]), operation: known(key[1], [site.evidence]) } };
      },
    },
    async use(_, frame) {
      const pin = currentInstallation();
      if (!pin) return { status: 'raw', reason: 'inactive' };
      const live = await installation.recheck(pin);
      if (live.status === 'raw') return live;
      const evidence = frame.context.framework?.evidence ?? [];
      return { ...live, binding: { ...live.binding, rules: live.binding.rules.map(row => ({ ...row, evidence })) } };
    },
  };
}

export async function atProbe(conventions, task, channel) {
  const selection = { task: task.task };
  let after;
  do {
    const catalog = await conventions.catalog(selection, after, 128);
    const site = catalog.sites.find(row => probe(row, channel));
    if (site) return { selection: { ...selection, item: catalog.pin.item, site: site.id }, catalog, site };
    after = catalog.next;
  } while (after);
  assert.fail(`No pinned ${channel} probe for ${task.task}`);
}

export function routeProposal(evidence) {
  return { kind: 'rule', input: { conventionV: 1, question: 'Which service is selected?', before: null,
    rule: routeRule, premises: ['F2 wrapper and current configuration'], expected: 'effective service only',
    limits: ['static route', 'external delivery unchecked'], preserved: ['non-gray requests'],
    counterexamples: ['change only the gray switch'], evidence, recheck: ['previous empty and excluded results'] } };
}

function evaluatorEvidence(id, origin) {
  return { id, origin, route: 'native', at: { source: origin, snapshot: 'public-fixture', path: origin + '.txt',
    version: 'public-eval-1', digest: ref(origin) } };
}

function cases(processing) {
  return enrollment.filter(row => /^F2/.test(row.id)).map(row => ({ id: row.id,
    frame: { task: 'evaluator', site: row.id, processing, unit: 'request-assembly',
      fields: { service: known('pay', ['source']), operation: known('enroll', ['source']) },
      context: { framework: known('F2', ['source']), channel: known(row.channel, ['source']),
        grayPartner: known(row.setting === 'partner', ['source']) }, tables: {},
      evidence: [evaluatorEvidence('source', 'independent-probe-observations')] },
    checks: [{ id: 'route', identity: routeIdentity, expected: { state: 'value', value: row.expected.key[0] }, evidence: ['criterion'] }],
  }));
}

export function managedRouting(file, api, processing) {
  const environment = { assembly: 'ordered-request-host', processing };
  const host = installationFixture(file, api, environment);
  const probes = cases(processing);
  host.db.put('cases', probes);
  const policy = { ...host.db.get('policy'), evaluator: 'isolated-technical-review', samples: 'v31-public-probes' };
  const privateReceipts = new Map();
  const evaluator = {
    collaborationV: 1,
    frozen: () => ({ policy, cases: probes, criterionEvidence: [evaluatorEvidence('criterion', 'independent-case-table')] }),
    basis: (composition, frame) => ({ evidence: [], references: Object.fromEntries(composition.rules.map(rule =>
      [api.conventionRevision(rule), [frame.evidence[0].id]])) }),
    receipt: id => privateReceipts.get(id)?.receipt,
    record(request, report) {
      const receipt = { trial: request.id, verdict: report.verdict, reference: 'evaluation:' + request.id };
      privateReceipts.set(request.id, { receipt, report });
      return receipt;
    },
  };
  const database = host.db;
  const head = () => database.get('formal-head');
  database.put('formal-head', { revision: 'R0-review', composition: { ...environment, rules: [], guidance: [] } });
  function bind(workspace) {
    return api.assembleConventionCollaboration({
      collaborationV: 1, localProposal: workspace.localProposal,
      accept(entry) { database.put('proposal:' + entry.id, entry); return { id: entry.id, topic: entry.topic }; },
      read: proposal => ({ accepted: database.get('proposal:' + proposal), current: head(), policy }),
      trial: request => api.evaluateConventionTrial(evaluator, request),
      reviewed: evaluator.receipt,
      merged: (proposal, trial) => database.get('merged:' + proposal + ':' + trial),
      merge(request, evaluation) {
        return database.transaction(() => {
          const { id, binding, candidate } = request;
          assert.equal(binding.base, head().revision);
          assert.deepEqual(evaluator.receipt(id), evaluation);
          const formal = { revision: 'review:' + id, composition: candidate };
          const merge = { proposal: binding.proposal, trial: id, reference: 'merge:' + id,
            revision: formal.revision, combination: binding.candidate };
          database.put('qualification:' + formal.revision, { formal, binding, merge, evaluation, policy });
          database.put('merged:' + merge.proposal + ':' + id, merge);
          database.put('formal-head', formal);
          return merge;
        });
      },
      qualification: host.collaboration.qualification,
    });
  }
  return { host, bind, installation: api.assembleConventionInstallation(host.port, host.collaboration, host.evaluator) };
}
