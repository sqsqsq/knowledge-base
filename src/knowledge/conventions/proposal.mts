import { conventionsV } from '../../ports/conventions.mjs';
import type { ConventionProposal, ProposalContext, ProposalInput } from '../../ports/conventions.mjs';
import { canonical, digest, Problem } from '../../shared/values.mjs';
import { conventionEvidence } from './evidence.mjs';
import { conventionRevision, parseProposal } from './format.mjs';

export function prepareConventionProposal(context: ProposalContext, raw: unknown): ConventionProposal {
  const input = parseProposal(raw);
  const { workspace, task, actor, scope, processing, before } = context;
  if (!workspace || !task || !actor || !scope || !processing) {
    throw new Problem('out_of_scope', '缺少有权工作区、任务或取材范围');
  }
  if (input.before !== before) throw new Problem('stale_input', '提议前版与任务核定的前版不同');
  const basis = conventionEvidence(context.evidence);
  const summary = (purpose: ProposalInput['evidence'][number]['purpose']) =>
    basis.summary(input.evidence.filter(item => item.purpose === purpose).map(item => item.reference));
  return {
    conventionV: conventionsV, status: 'local', workspace, task, actor, scope, processing, input,
    revision: digest(canonical([workspace, task, actor, scope, processing, input])),
    ruleRevision: conventionRevision(input.rule),
    evidence: { support: summary('support'), counterexample: summary('counterexample'), prior_path: summary('prior_path') },
  };
}
