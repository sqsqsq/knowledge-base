import { candidateView } from '../adapters/providers/candidate.mjs';
import { candidateContents } from '../app/production/try-read-view.mjs';
import { deliveryView } from '../app/production/delivery-view.mjs';
import { compareHandoff, handoffInput, handoffPage } from '../app/production/handoff-comparison.mjs';
import type { WorkspaceAction, WorkspaceRuntime } from '../app/production/workspace.mjs';
import { Problem } from '../shared/values.mjs';
import { loadTrialContext } from './try-read-workspace.mjs';

export function workspaceHandoff(runtime: WorkspaceRuntime, action: WorkspaceAction, input: unknown) {
  const peer = action.handoff === 'compare' ? handoffInput(input) : undefined;
  const { context, rows, first } = loadTrialContext(runtime, action.task!);
  if (first.task.convention?.pin || first.task.sources.some(source => source.kind === 'managed')) {
    throw new Problem('out_of_scope', '跨稿交接须取得双方当前披露授权');
  }
  const contents = candidateContents(context, rows);
  const view = candidateView(contents);
  if (peer?.targetRevision && peer.targetRevision !== view.revision) {
    throw new Problem('stale_input', '当前候选修订已变化，请重取评审页');
  }
  const current = deliveryView(contents, view.revision, view.projectedMembers());
  const identity = { workspace: first.task.workspace, task: first.task.task, result: 'ok' as const };
  if (!peer) return handoffPage(identity, action.review ?? {}, current, view.target);
  return { ...identity, peerComparison: {
    handoffV: 1, direction: 'peer-to-current', peerRevision: peer.revision, currentRevision: current.revision,
    peerComplete: peer.complete, currentComplete: current.complete, more: peer.more, nextCursor: peer.nextCursor,
    records: compareHandoff(peer, current, view.target),
  } };
}
