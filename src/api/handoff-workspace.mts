import { candidateView } from '../adapters/providers/candidate.mjs';
import { candidateContents } from '../app/production/try-read-view.mjs';
import { deliveryLinks, deliveryView } from '../app/production/delivery-view.mjs';
import { compareHandoff, compareLinks, handoffInput, handoffPage } from '../app/production/handoff-comparison.mjs';
import type { WorkspaceAction, WorkspaceRuntime } from '../app/production/workspace.mjs';
import { Problem } from '../shared/values.mjs';
import { loadTrialContext } from './try-read-workspace.mjs';

export function workspaceHandoff(runtime: WorkspaceRuntime, action: WorkspaceAction, input: unknown) {
  const peer = action.handoff === 'compare' ? handoffInput(input) : undefined;
  const { context, rows, first } = loadTrialContext(runtime, action.task!);
  if (first.task.convention?.pin || first.task.sources.some(source => source.kind === 'managed')) {
    throw new Problem('out_of_scope', '跨稿交接须取得双方当前披露授权');
  }
  const { workspace, task } = first.task;
  if (peer?.target && (peer.target.workspace ?? workspace) !== workspace || peer?.target && (peer.target.task ?? task) !== task) {
    throw new Problem('out_of_scope', '指定的接收稿不是当前工作区的这项任务');
  }
  const contents = candidateContents(context, rows);
  const view = candidateView(contents);
  if (peer?.targetRevision && peer.targetRevision !== view.revision) {
    throw new Problem('stale_input', '当前候选修订已变化，请重取评审页');
  }
  const current = deliveryView(contents, view.revision, view.projectedMembers());
  const links = deliveryLinks(contents);
  const identity = { workspace, task, result: 'ok' as const };
  if (!peer) return handoffPage(identity, action.review ?? {}, current, view.target, links);
  return { ...identity, peerComparison: {
    handoffV: 1, direction: 'peer-to-current', peerRevision: peer.revision, currentRevision: current.revision,
    peerComplete: peer.complete, currentComplete: current.complete, more: peer.more, nextCursor: peer.nextCursor,
    peer: { ...peer.from, revision: peer.revision }, current: { workspace, task, revision: current.revision },
    ...(peer.from.workspace === workspace && peer.from.task === task ? { sameTask: true } : {}),
    compared: ['clauses', 'fields', ...peer.links ? ['links'] : []], ...(peer.links ? { peerLinksComplete: peer.linksComplete } : { notCompared: ['links'] }),
    records: compareHandoff(peer, current, view.target),
    links: compareLinks(peer, links, { complete: current.complete,
      names: new Set(contents.pages.flatMap(({ record }) => record.type === 'Evidence' ? [] : [record.name])) }, view.target),
  }, next: '这是只读对照，两份稿都没有改动。要纳入的内容须写进 current 所指的任务，再从那里重新对照。' + (peer.links ? '' :
    '传入页没有带对象之间的关系，不能据此认为对方没有。') };
}
