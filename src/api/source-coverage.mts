import { productionRuntime } from './production-runtime.mjs';
import { conventionMembership } from '../adapters/sources/convention-membership.mjs';
import { parseSaved } from '../app/configuration.mjs';
import { reviewSourceCoverage } from '../app/production/coverage.mjs';
import { Problem } from '../shared/values.mjs';
import type { SourceCoverageHost } from '../ports/source-coverage.mjs';
import type { Ports } from '../ports/workspace.mjs';

export { sourceCoverageV } from '../ports/source-coverage.mjs';
export type { CoveredMeaning, CoverageAnchor, CoveragePartition, CoveragePin, CoverageQuestion,
  KnowledgeRevision, RetainedCoverageCheck, SourceAssertion, SourceCoverageHost, SourceFrame } from '../ports/source-coverage.mjs';
export * from '../app/production/coverage-impact.mjs';
export { coverageGaps, type CoveragePreparation } from '../app/production/coverage-delivery.mjs';

export function sourceCoverage(root: string, task: string, host: SourceCoverageHost, ports?: Ports) {
  const runtime = productionRuntime(root, ports);
  const contents = runtime.load();
  if (contents === undefined || runtime.retired()) throw new Problem('out_of_scope', '工作区当前不可用');
  const current = parseSaved(contents);
  const check = runtime.inspect(current);
  const histories = runtime.production.state.histories(current.workspace, task, undefined, true);
  return reviewSourceCoverage(runtime, check, histories, host, conventionMembership(runtime.ports?.sourceProvider));
}
