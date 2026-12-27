import { collaborationV } from '../ports/convention-collaboration.mjs';
import type { ConventionCollaborationPort, ConventionMerge, ConventionTrial, ConventionTrialReceipt,
  SharedConventionProposal, TrialBinding } from '../ports/convention-collaboration.mjs';
import { admittedProposal, compareProposal, composition, conventionCombination, reference, same, trialId } from
  '../knowledge/convention-collaboration/compose.mjs';
import { Problem } from '../shared/values.mjs';

export { collaborationV } from '../ports/convention-collaboration.mjs';
export type * from '../ports/convention-collaboration.mjs';
export type { ConventionComparison } from '../knowledge/convention-collaboration/compose.mjs';
export { conventionCombination } from '../knowledge/convention-collaboration/compose.mjs';
export { evaluateConventionTrial } from '../knowledge/convention-collaboration/evaluate.mjs';

const proposalId = ({ workspace, revision }: SharedConventionProposal) => reference([workspace, revision]);

function verifyReceipt(trial: string, result: ConventionTrialReceipt) {
  if (result.trial !== trial || !result.reference ||
      !(['supported', 'counterexample', 'unknown'] as const).includes(result.verdict)) {
    throw new Problem('unavailable', '独立复验回执与本次组合不一致');
  }
  return result;
}

function verifyMerge(proposal: string, trial: string, result: ConventionMerge) {
  if (result.proposal !== proposal || result.trial !== trial || !result.reference || !result.revision || !result.combination) {
    throw new Problem('unavailable', '评审合入回执与本次提议不一致');
  }
  return result;
}

export function assembleConventionCollaboration(port: ConventionCollaborationPort) {
  if (port?.collaborationV !== collaborationV) throw new Problem('invalid_arguments', '技术约定协作版本不兼容');

  async function submit(localRevision: string) {
    const proposal = admittedProposal(await port.localProposal(localRevision));
    if (proposal.revision !== localRevision) throw new Problem('stale_input', '本地提议修订已变化');
    const id = proposalId(proposal);
    const { kind, proposed } = proposal.change;
    const topic = reference([kind, proposed]);
    const receipt = await port.accept({ id, topic, proposal });
    if (receipt.id !== id || receipt.topic !== topic) throw new Problem('unavailable', '提议受理回执不一致');
    return receipt;
  }

  async function plan(proposal: string) {
    const { accepted, current, policy } = await port.read(proposal);
    if (accepted.id !== proposal || proposalId(accepted.proposal) !== proposal || !current.revision ||
        ![policy.target, policy.scope, policy.authorization, policy.evaluator, policy.criteria, policy.samples].every(Boolean)) {
      throw new Problem('stale_input', '缺少精确提议、正式前版或独立评价范围');
    }
    const original = { revision: current.revision, composition: composition(current.composition) };
    const { comparison, candidate } = compareProposal(original.composition, accepted.proposal);
    if (!candidate) return { comparison } as const;
    const binding: TrialBinding = {
      collaborationV, policy, proposal, base: original.revision,
      baseline: conventionCombination(original.composition), candidate: conventionCombination(candidate),
    };
    const trial: ConventionTrial = { id: trialId(binding), binding, current: original, candidate };
    return { comparison, trial } as const;
  }

  async function pinned(proposal: string, trial: string) {
    const prepared = await plan(proposal);
    if (prepared.trial?.id !== trial) throw new Problem('stale_input', '正式前版、候选或评价范围变化，须重新复验');
    return prepared.trial;
  }

  async function trial(proposal: string, expected: string) {
    const request = await pinned(proposal, expected);
    return verifyReceipt(expected, await port.trial(request));
  }

  async function merge(proposal: string, expected: string) {
    const applied = await port.merged(proposal, expected);
    if (applied) return { status: 'merged', receipt: verifyMerge(proposal, expected, applied) } as const;
    const { trial: request } = await plan(proposal);
    if (request?.id !== expected) {
      const completed = await port.merged(proposal, expected);
      if (completed) return { status: 'merged', receipt: verifyMerge(proposal, expected, completed) } as const;
      throw new Problem('stale_input', '正式前版、候选或评价范围变化，须重新复验');
    }
    const reviewed = await port.reviewed(expected);
    if (!reviewed || verifyReceipt(expected, reviewed).verdict !== 'supported') {
      return { status: 'needs_review' } as const;
    }
    const receipt = verifyMerge(proposal, expected, await port.merge(request, reviewed));
    if (receipt.combination !== request.binding.candidate) throw new Problem('unavailable', '合入的实际组合不一致');
    return { status: 'merged', receipt } as const;
  }

  async function qualify(revision: string) {
    const record = await port.qualification(revision);
    if (!record) return { status: 'unavailable' } as const;
    const { formal, merge, binding, evaluation, policy } = record;
    if (formal.revision !== revision || merge.revision !== revision || binding.collaborationV !== collaborationV ||
        merge.trial !== trialId(binding) || merge.proposal !== binding.proposal ||
        !same(binding.policy, policy) || merge.combination !== binding.candidate ||
        conventionCombination(formal.composition) !== binding.candidate ||
        verifyReceipt(merge.trial, evaluation).verdict !== 'supported') {
      return { status: 'unavailable' } as const;
    }
    return { status: 'eligible', record } as const;
  }

  return { submit, plan, trial, merge, qualify };
}
