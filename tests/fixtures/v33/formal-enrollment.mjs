import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { load } from '../v32/workspace.mjs';
import { enrollmentObservations, enrollmentQuestion, enrollmentTranscript, inputsForObservation } from './enrollment.mjs';

const digest = text => createHash('sha256').update(text).digest('hex');
export const binding = 'cap.binding';
export const application = 'cap.application';
export const openUse = 'use.open';
export const decideUse = 'use.verify-decision';
export const openEvent = '组合入口开通';
export const decideEvent = '受理授权决定';
export const transcriptFile = 'observations.jsonl';
export const transcriptSource = 'execution';
export const openRule = 'rule.open';
const decisionRule = 'rule.decision';
export const openScope = '门户组合入口，按安装、渠道、资格和原案态';

// Only a prior, already committed test K is built here. Candidate revisions go through write.
export async function priorEnrollment(sandbox, textConditions) {
  const observed = enrollmentObservations();
  const original = observed.opens[10];
  const { 复用资格: _omitted, ...partial } = original;
  const roleControls = [
    { row: { ...original, id: 'background-copy' }, role: 'background' },
    { row: { ...original, id: 'counterexample-copy' }, role: 'counterexample' },
    { row: { ...partial, id: 'missing-value-copy' }, role: 'positive' },
  ];
  const raw = enrollmentTranscript(observed);
  const text = raw + roleControls.map(({ row }) => JSON.stringify(row)).join('\n') + '\n';
  const path = join(sandbox.root, transcriptFile);
  writeFileSync(path, text);
  const source = sandbox.source(transcriptSource, { [transcriptFile]: path });
  const { renderRecord } = await load(sandbox.w, 'knowledge/format');
  const { storedEvidence } = await load(sandbox.w, 'knowledge/reconstruction/merge');
  const { evidenceIdentity } = await load(sandbox.w, 'knowledge/reconstruction/evidence');
  const { sourceSnapshot } = await load(sandbox.w, 'ports/source');
  const lines = text.trimEnd().split('\n');
  const version = digest(text);
  const snapshot = sourceSnapshot({ files: { [transcriptFile]: version } });
  const positions = lines.map((line, index) => ({ source: transcriptSource, path: transcriptFile,
    lines: `${index + 1}-${index + 1}`, version, digest: digest(line), snapshot }));
  const proofs = positions.map(position => storedEvidence({ id: '', ...position }));
  const links = id => [binding, application].map(to => ({
    id: id + '-' + to, rel: 'uses', to, kind: 'observation', scope: '仅本地合成流程', evidence: [proofs[0].id],
  }));
  const rule = (id, name, event, stage, uses, observations, offset, scope) => ({
    id, name, type: 'BusinessRule', controls: application, event, stage, applies_to: uses,
    ...id === openRule && { conditions: { 安装: { named: ['standard', 'partner'] }, 渠道: { named: ['ordinary', 'gray'] },
      复用资格: { named: textConditions ? ['false', 'true'] : [false, true] } } },
    claims: observations.map((row, index) => {
      const { state, ...when } = inputsForObservation(row);
      if (id === openRule && textConditions) when.复用资格 = String(when.复用资格);
      return { id: row.id, label: row.id, text: `${row.id} ${event}`, kind: 'observation', scope,
        state: [state], when, applies_to: uses, effect: { returns: row.result }, evidence: [proofs[index + offset].id] };
    }),
  });
  const records = [
    { id: binding, name: '绑卡', type: 'Capability', aliases: [enrollmentQuestion.question],
      identity: { namespace: 'public-enrollment', key: 'binding', period: '1' } },
    { id: application, name: '开通申请', type: 'Capability',
      identity: { namespace: 'public-enrollment', key: 'application', period: '1' } },
    { id: openUse, name: '随后开通', type: 'Scenario', links: links('open') },
    { id: decideUse, name: '核验授权决定', type: 'Scenario', links: links('decision') },
    rule(openRule, openEvent, openEvent, 'enroll', [openUse], observed.opens, 0, openScope),
    rule(decisionRule, decideEvent, decideEvent, 'received', [openUse, decideUse], observed.decisions, observed.opens.length, '原案态下受理决定'),
    ...proofs.slice(0, observed.opens.length + observed.decisions.length),
  ];
  const kb = join(sandbox.k, 'kb');
  mkdirSync(kb);
  for (const record of records) writeFileSync(join(kb, record.id + '.md'), renderRecord({ evidence: [], ...record }));
  sandbox.git('add', '--', 'kb');
  sandbox.git('commit', '-qm', textConditions ? 'Retain historical string condition observations' : 'Retain native condition observations');

  const openingFields = { 安装: '安装', 渠道: '渠道', 复用资格: '复用资格', state: 'initialState' };
  const receiptFields = { 决定: '决定', state: 'initialState' };
  const registers = (row, index, { role = 'positive', receipt = false, use = openUse, member = row.id } = {}) => ({
    row,
    position: positions[index],
    evidence: proofs[index].id,
    point: { controls: application, event: receipt ? decideEvent : openEvent, stage: receipt ? 'received' : 'enroll', use },
    memberRef: (receipt ? decisionRule : openRule) + '/' + member,
    role,
    fields: receipt ? receiptFields : openingFields,
  });
  const registrations = [
    ...observed.opens.map((row, index) => registers(row, index)),
    ...observed.decisions.flatMap((row, index) => [openUse, decideUse].map(use =>
      registers(row, observed.opens.length + index, { receipt: true, use }))),
    ...roleControls.map(({ row, role }, index) => registers(row, positions.length - roleControls.length + index,
      { role, member: original.id })),
  ];
  function feedback(task) {
    return registrations.map(({ row, position, ...details }) => ({
      id: `${row.id}:${details.point.use}`,
      origin: { ...details, position,
        sourceRef: evidenceIdentity(task, position.source, position.path, position.lines, position.version, position.digest).id },
    }));
  }
  return { source, observed, proofs, registrations, feedback, snapshot, revision: sandbox.git('rev-parse', 'HEAD') };
}
