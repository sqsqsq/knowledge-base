import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { productionRuntime } from '../../api/production-runtime.mjs';
import { parseCommand, workspace } from '../../api/workspace.mjs';
import { workspaceContext } from '../../app/production/workspace.mjs';
import { contains } from '../../adapters/workspace/inspection.mjs';
import { canonical, digest, Problem } from '../../shared/values.mjs';
import type { ReadingCheck } from '../../ports/layout.mjs';
import type { Ports } from '../../ports/workspace.mjs';

export type GitReviewHandoff = {
  key: string;
  workspace: string;
  task: string;
  preparation: string;
  target: string;
  ref: string;
  base: string | null;
  patch: string;
  patchSha256: string;
};

export type GitReviewReceipt = {
  key: string;
  id: string;
  state: 'pending' | 'approved' | 'rejected';
};

export type GitReviewPort = {
  lookup(change: GitReviewHandoff): GitReviewReceipt | undefined;
  /** The existing review system upserts by change.key, including when a response was lost. */
  submit(change: GitReviewHandoff, patch: Uint8Array): GitReviewReceipt;
};

export type FormalGitAdoption = Omit<GitReviewHandoff, 'key' | 'patch' | 'patchSha256'> & {
  key: string;
  reviewKey: string;
  revision: string;
};

export type GitReviewRequest = {
  format: 'kb.git-review/1';
  action: 'handoff' | 'submit' | 'reconcile';
  preparation: string;
  revision?: string;
};

function requestOf(value: unknown): GitReviewRequest {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Problem('invalid_arguments', '请输入有效的 Git 送审请求');
  }
  const request = value as GitReviewRequest;
  if (request.format !== 'kb.git-review/1' || !['handoff', 'submit', 'reconcile'].includes(request.action) ||
      typeof request.preparation !== 'string' || !/^[a-f0-9]{64}$/.test(request.preparation) ||
      request.revision !== undefined && (request.action !== 'reconcile' || typeof request.revision !== 'string' ||
        !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(request.revision)) ||
      Object.keys(request).some(key => !['format', 'action', 'preparation', 'revision'].includes(key))) {
    throw new Problem('invalid_arguments', '请提供工作区准备回执中的补丁标识及有效的送审操作');
  }
  return request;
}

function validateReceipt(receipt: GitReviewReceipt | undefined, handoff: GitReviewHandoff) {
  if (receipt && (receipt.key !== handoff.key || typeof receipt.id !== 'string' || !receipt.id.trim() ||
      !['pending', 'approved', 'rejected'].includes(receipt.state))) {
    throw new Problem('unavailable', '受信评审系统返回了不同变更的回执');
  }
  return receipt;
}

export function assembleGitReview(root: string, options: { ports?: Ports; review?: GitReviewPort } = {}) {
  const work = realpathSync(root);
  return (task: string, input: unknown) => {
    const request = requestOf(input);
    if (typeof task !== 'string' || !/^[a-zA-Z0-9_.-]+$/.test(task)) {
      throw new Problem('invalid_arguments', '请指定工作区原任务');
    }
    const runtime = productionRuntime(work, options.ports);
    const context = workspaceContext(runtime);
    const lastPreparation = () => runtime.production.state.histories(context.current.workspace, task)[0]?.prepared;
    const prepared = lastPreparation();
    if (prepared?.key !== request.preparation) throw new Problem('stale_input', '任务中找不到这份准备回执');
    const knowledge = context.check.knowledge;
    const formalRoot = context.check.knowledgeRoot;
    if (!formalRoot || prepared.target !== knowledge.id || prepared.ref !== knowledge.ref ||
        !['resolved', 'empty'].includes(knowledge.status)) {
      throw new Problem('out_of_scope', '当前正式知识目标不属于这份准备回执');
    }
    const { target, ref, base, patch, key: preparation } = prepared;
    const workspaceId = context.current.workspace;
    const patchSha256 = /^\.kb\/changes\/([a-f0-9]{64})\.patch$/.exec(patch)?.[1];
    if (!patchSha256) throw new Problem('out_of_scope', '补丁路径不属于工作区准备结果');
    const key = digest(canonical([workspaceId, task, preparation, target, ref, base]));
    const handoff: GitReviewHandoff = { key, workspace: workspaceId, task, preparation, target, ref, base, patch, patchSha256 };
    const head = knowledge.commit ?? null;
    const observed = { workspace: workspaceId, task, handoff, head };
    const review = validateReceipt(options.review?.lookup(handoff), handoff);
    if (review?.state === 'rejected') return { ...observed, result: 'rejected', review };

    if (request.action === 'reconcile') {
      if (request.revision !== undefined && request.revision !== head) {
        return { ...observed, result: 'stale_input', gaps: ['通知所指修订不是现行正式引用'] };
      }
      if (head === base) return { ...observed, result: 'not_seen', review };
      if (!head || base && !runtime.production.knowledge.historical(formalRoot, base, head)) {
        return { ...observed, result: 'stale_input', gaps: ['正式引用已经离开准备时的基线'] };
      }
      const readback = workspace(work, parseCommand(['status', task]), undefined, options.ports) as
        { adoption?: { result: string; commit?: string; base?: string | null; reading?: ReadingCheck } };
      // The ordinary status also rechecks any adoption conditions recorded with the preparation.
      const adoption = readback.adoption;
      const adoptedFiles = new Set(adoption?.reading?.files?.filter(file => file.state === 'aligned').map(file => file.path));
      if (lastPreparation()?.key !== preparation ||
          adoption?.commit !== head || adoption.base !== base || adoption.result !== 'visible' ||
          prepared.reading?.files.some(file => !adoptedFiles.has(file.path))) {
        return { ...observed, result: 'stale_input', adoption, gaps: ['当前正式修订未完整采用这份准备补丁'] };
      }
      const notes = adoption.reading?.result === 'differs' ? ['其他阅读页仍有待核项，见 adoption.reading'] : [];
      if (options.review && review?.state !== 'approved') {
        return { ...observed, result: 'awaiting_approval', review, adoption,
          gaps: ['正式引用已采用，本次尚未取得受信批准', ...notes] };
      }
      const { patch: _patch, patchSha256: _patchSha256, key: reviewKey, ...identity } = handoff;
      const publication: FormalGitAdoption = { ...identity, reviewKey, revision: head,
        key: digest(canonical([reviewKey, head])) };
      return { ...observed, result: 'adopted', review, adoption, publishable: publication, ...(notes.length && { gaps: notes }) };
    }

    if (head !== base) return { ...observed, result: 'stale_input', gaps: ['正式引用已变更，须基于当前修订重新准备'] };
    const path = realpathSync(join(work, patch));
    if (!contains(work, path)) throw new Problem('out_of_scope', '补丁不在工作区');
    const bytes = readFileSync(path);
    if (digest(bytes) !== patchSha256) throw new Problem('stale_input', '保存的补丁已变化');
    if (request.action === 'handoff') return { ...observed, result: 'ready', review };
    if (!options.review) throw new Problem('unavailable', '未接入受信 Git 送审系统。可以按原流程人工送审');
    const receipt = review ?? validateReceipt(options.review.submit(handoff, bytes), handoff);
    return { ...observed, result: receipt?.state === 'rejected' ? 'rejected' : 'submitted', review: receipt };
  };
}
