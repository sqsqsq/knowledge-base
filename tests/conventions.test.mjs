import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { buildWorkspace } from '../scripts/build.mjs';

const temp = mkdtempSync(join(tmpdir(), 'kb-conventions-'));
after(() => rmSync(temp, { recursive: true, force: true }));
buildWorkspace(temp);
const {
  conventionRevision, parseConventionRule, compareConventionScopes, compareConventions, compareConventionChange,
  prepareConventionProposal, recognizeConventions, summarizeConventionEvidence,
} = await import(pathToFileURL(join(temp, 'kit/api/conventions.mjs')));

const members = (...values) => ({ kind: 'members', values });
const irrelevant = { kind: 'irrelevant' };
const scope = [{ framework: irrelevant, channel: irrelevant, rewrite: irrelevant }];
const family = 'demo-framework';
const rule = (output, operation, conditions = scope, role = 'request-dispatch') =>
  ({ conventionV: 1, identity: { family, role, output }, scope: conditions, operation });
const literal = value => ({ from: 'literal', value });
const copy = value => ({ op: 'copy', input: literal(value) });
const field = name => ({ from: 'field', name });
const contextField = name => ({ from: 'context', name });
const ref = rule => ({ from: 'rule', identity: rule.identity, revision: conventionRevision(rule) });
const claimed = (value, ...evidence) => ({ state: 'known', value, evidence });
const seen = value => claimed(value, 'native');
const position = (source, path) => ({ source, snapshot: 'sealed', path, version: 'exact', digest: source + '-digest' });
const evidence = [
  { id: 'native', route: 'native', origin: 'implementation', at: position('source', 'wrapper.mjs') },
  { id: 'managed', route: 'managed', parents: ['native'] },
  { id: 'read', route: 'read', parents: ['native'] },
  { id: 'discovery', route: 'discovery', parents: ['read'], at: position('source', 'wrapper.mjs') },
  { id: 'registry', route: 'native', origin: 'assembled-registry', at: position('assembly', 'table.json') },
];
const frame = (framework = 'F1', channel = 'gray', rewrite = seen(false)) => ({
  task: 'task-1', site: 'call-1', processing: 'processing-1', unit: 'unit-1',
  context: { framework: seen(framework), channel: seen(channel), rewrite },
  fields: { service: seen('pay'), operation: seen('enroll'), message: seen('grant.decided.v1') },
  tables: {
    requests: {
      rows: [
        { id: 'one', key: ['cards', 'bind'], value: 'bind', evidence: ['registry'] },
        { id: 'two', key: ['pay', 'enroll'], value: 'local-enroll', evidence: ['registry'] },
        { id: 'three', key: ['cards', 'restore'], value: 'restore', evidence: ['registry'] },
        { id: 'four', key: ['partner', 'enroll'], value: 'partner-enroll', evidence: ['registry'] },
      ],
      coverage: claimed('complete', 'registry'),
    },
    messages: { rows: [{ id: 'five', key: ['grant.decided.v1'], value: 'decision-handler', evidence: ['registry'] }],
      coverage: claimed('complete', 'registry') },
  },
  evidence,
});
const installed = (...rules) => ({
  conventionV: 1, installation: 'r1', processing: 'processing-1',
  rules: rules.map((rule, index) => ({ rule, reference: 'config-ref-' + index, evidence: ['managed'] })),
});
const group = (result, output) => result.groups.find(item => item.identity.output === output);
const matrixRow = (version, channel) => ({ framework: members(version), channel: members(channel), rewrite: irrelevant });

test('scope comparison and three-way candidates preserve whole condition groups', () => {
  const f1Gray = rule('service', copy('pay'), [matrixRow('F1', 'gray')]);
  const f2Normal = rule('service', copy('pay'), [matrixRow('F2', 'normal')]);
  const difference = compareConventions(f1Gray, f2Normal);
  assert.equal(difference.disposition, 'parallel');
  const a = compareConventionChange({ previous: null, proposed: f1Gray, current: f2Normal });
  const b = compareConventionChange({ previous: null, proposed: f2Normal, current: f1Gray });
  assert.deepEqual(a.candidates, b.candidates);
  const binding = installed(...a.candidates);
  for (const [version, channel, state] of [
    ['F1', 'gray', 'value'], ['F1', 'normal', 'outside'], ['F2', 'normal', 'value'], ['F2', 'gray', 'outside'],
  ]) {
    assert.equal(group(recognizeConventions(binding, frame(version, channel)), 'service').state, state);
  }
  const f1 = rule('service', copy('pay'), [{ ...scope[0], framework: members('F1') }]);
  assert.equal(compareConventions(f1, f1Gray).disposition, 'combine');
  assert.equal(compareConventions(f1, { ...f1Gray, operation: copy('different') }).disposition, 'conflict');
  assert.equal(compareConventions(f1, { ...f1Gray, identity: { ...f1Gray.identity, role: 'other' } }).disposition, 'parallel');
  assert.equal(compareConventions(f1, { ...f1Gray, scope: [{ framework: members('F1') }] }).disposition, 'needs_more');
  assert.equal(compareConventionScopes([{ version: members('F1', 'F2') }],
    [{ version: members('F1') }, { version: members('F2') }]).relation, 'equal');
  const concurrent = compareConventionChange({ previous: f1, proposed: f1Gray,
    current: { ...f1, operation: copy('changed') } });
  assert.equal(concurrent.disposition, 'needs_more');
  assert.equal(concurrent.reason, 'previous_scope_changed');
});

const declared = rule('declared-key', { op: 'tuple', items: [field('service'), field('operation')] });
const effectiveService = rule('effective-service', {
  op: 'select',
  cases: [{ when: [
    { input: contextField('framework'), values: ['F2'] }, { input: contextField('channel'), values: ['gray'] },
    { input: contextField('rewrite'), values: [true] }, { input: field('service'), values: ['pay'] },
    { input: field('operation'), values: ['enroll'] },
  ], value: literal('partner') }],
  otherwise: field('service'),
});
const effective = rule('effective-key', { op: 'tuple', items: [ref(effectiveService), field('operation')] });
const handler = rule('handler', { op: 'lookup', key: ref(effective), table: 'requests' });
const messageKey = rule('message-key', { op: 'tuple', items: [field('message')] }, scope, 'message-dispatch');
const messageHandler = rule('message-handler', { op: 'lookup', key: ref(messageKey), table: 'messages' }, scope, 'message-dispatch');

test('recognition preserves declaration, lookup, other contributions and genuinely unmatched keys', () => {
  const alias = rule('canonical-service', { op: 'alias', input: field('service'),
    entries: [{ from: 'pay', to: 'payments' }], otherwise: 'unknown' });
  const member = rule('service-recognized', { op: 'member', input: ref(alias), values: ['payments', 'cards'] });
  const binding = installed(declared, declared, effectiveService, effective, handler, messageKey, messageHandler, alias, member);
  const result = recognizeConventions(binding, frame('F2', 'gray', seen(true)));
  assert.equal(result.status, 'ok');
  assert.deepEqual(group(result, 'declared-key').value, ['pay', 'enroll']);
  assert.equal(group(result, 'declared-key').contributions.length, 2);
  assert.deepEqual(group(result, 'effective-key').value, ['partner', 'enroll']);
  assert.equal(group(result, 'handler').value, 'partner-enroll');
  assert.equal(group(result, 'message-handler').value, 'decision-handler');
  assert.equal(group(result, 'service-recognized').value, true);
  for (const [service, operation] of [['cards', 'enroll'], ['pay', 'bind']]) {
    const crossed = frame();
    crossed.fields = { ...crossed.fields, service: seen(service), operation: seen(operation) };
    const output = group(recognizeConventions(binding, crossed), 'handler');
    assert.equal(output.state, 'unmatched');
    assert.deepEqual(output.contributions[0].lookup, { table: 'requests', key: [service, operation], matches: [] });
  }
  for (const [version, channel, rewrite] of [
    ['F2', 'gray', seen(false)], ['F2', 'normal', { state: 'unchecked' }], ['F1', 'gray', { state: 'unknown' }],
  ]) {
    assert.equal(group(recognizeConventions(binding, frame(version, channel, rewrite)), 'handler').value, 'local-enroll');
  }
});

test('unknown, restricted, conflicts and unproven inventory stop only dependent conclusions', () => {
  const binding = installed(declared, effectiveService, effective, handler, messageKey, messageHandler);
  for (const rewrite of [
    { state: 'unknown' }, { state: 'restricted' }, claimed(false, 'read'), claimed(false, 'withheld'),
  ]) {
    const output = recognizeConventions(binding, frame('F2', 'gray', rewrite));
    assert.equal(group(output, 'handler').state, 'needs_more');
    assert.ok(group(output, 'effective-service').contributions[0].inputs.some(item =>
      item.from === 'context' && item.name === 'rewrite' && item.state === (rewrite.state === 'known' ? 'unverified' : rewrite.state)));
    assert.deepEqual(group(output, 'declared-key').value, ['pay', 'enroll']);
    assert.equal(group(output, 'message-handler').state, 'value');
    assert.equal(JSON.stringify(output).includes('withheld'), false);
  }
  const limited = frame();
  limited.tables.requests.coverage = { state: 'restricted' };
  limited.tables.requests.rows.push({ id: 'hidden', key: ['pay', 'enroll'], value: 'hidden-handler', evidence: ['withheld'] });
  let result = group(recognizeConventions(binding, limited), 'handler');
  assert.equal(result.state, 'needs_more');
  assert.deepEqual(result.contributions[0].lookup.matches, [{ id: 'two', value: 'local-enroll' }]);
  assert.equal(JSON.stringify(result).includes('hidden'), false);
  const duplicate = frame();
  duplicate.tables.requests.rows.push({ ...duplicate.tables.requests.rows[1], id: 'another-declaration' });
  result = group(recognizeConventions(binding, duplicate), 'handler');
  assert.equal(result.state, 'needs_more');
  assert.equal(result.contributions[0].reason, 'ambiguous_registration');
  const conflict = installed(...binding.rules.map(item => item.rule),
    rule('effective-service', copy('alternate'), [matrixRow('F1', 'gray')]));
  assert.equal(group(recognizeConventions(conflict, frame()), 'effective-service').state, 'conflict');
  assert.equal(group(recognizeConventions(conflict, frame()), 'effective-key').state, 'needs_more');
  assert.equal(group(recognizeConventions(conflict, frame('F1', 'normal')), 'handler').state, 'value');
  assert.equal(recognizeConventions(undefined, frame()).status, 'unsupported');
  assert.equal(recognizeConventions({ ...binding, processing: 'prior' }, frame()).status, 'version_mismatch');
});

test('proposal revisions do not multiply source origins or grant execution authority', () => {
  const context = { workspace: 'w1', task: 't1', actor: 'actor', scope: 'scoped', processing: 'p1', before: null,
    evidence: [...evidence, { id: 'cycle-a', route: 'read', parents: ['cycle-b'] },
      { id: 'cycle-b', route: 'read', parents: ['cycle-a'] }, { id: 'partial', route: 'managed', parents: ['managed', 'withheld'] }] };
  const input = {
    conventionV: 1, question: 'Which handler is eligible?', before: null, rule: declared,
    premises: ['same assembly'], expected: 'retain both key parts', limits: ['static'],
    preserved: ['original lookup'], counterexamples: ['cross the key components'],
    evidence: ['native', 'managed', 'read', 'discovery', 'cycle-a', 'partial'].map(reference => ({ purpose: 'support', reference })),
    recheck: ['unmatched declarations'],
  };
  const proposal = prepareConventionProposal(context, input);
  assert.equal(proposal.status, 'local');
  assert.equal(proposal.evidence.support.origins.length, 1);
  assert.deepEqual(new Set(proposal.evidence.support.trace.map(item => item.route)), new Set(['native', 'managed', 'read', 'discovery']));
  assert.equal(proposal.evidence.support.unresolved, true);
  assert.deepEqual(proposal.evidence.support.references, ['discovery', 'managed', 'native', 'read']);
  assert.equal(summarizeConventionEvidence(evidence, ['discovery', 'registry']).origins.length, 2);
  const second = prepareConventionProposal({ ...context, workspace: 'w2' }, input);
  assert.notEqual(second.revision, proposal.revision);
  assert.equal(second.ruleRevision, proposal.ruleRevision);
  assert.equal(prepareConventionProposal(context, structuredClone(input)).revision, proposal.revision);
  assert.throws(() => prepareConventionProposal(context, { ...input, before: 'forged' }), { result: 'stale_input' });
  assert.throws(() => prepareConventionProposal(context, { ...input, verified: true }), { result: 'invalid_arguments' });
  assert.throws(() => parseConventionRule({ ...declared, operation: { op: 'run', command: 'example' } }), { result: 'invalid_arguments' });
  assert.throws(() => parseConventionRule({ ...declared, operation: { op: 'copy', input: { from: 'file', name: 'example' } } }),
    { result: 'invalid_arguments' });
  assert.equal(recognizeConventions(proposal, frame()).groups.length, 0);
});
