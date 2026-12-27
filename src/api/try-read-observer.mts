import { randomUUID } from 'node:crypto';
import { trialStore } from '../adapters/workspace/try-read-store.mjs';
import type { WorkspaceRuntime } from '../app/production/workspace.mjs';
import type { ConventionTaskPin } from '../ports/convention-workspace.mjs';
import { relativePath, sourceSnapshot } from '../ports/source.mjs';
import type { TrialObserverGrant, TrialOriginal, TrialSession } from '../ports/try-read.mjs';
import { canonical, canonicalDigest, Problem } from '../shared/values.mjs';
import { loadTrialContext } from './try-read-workspace.mjs';

const denied = () => new Problem('out_of_scope', '当前未获准取得该题的原始观察');
const invalid = () => new Problem('invalid_arguments', '独立观察请求格式无效');
const address = ({ source, path, lines }: TrialOriginal) => canonical([source, path, lines]);

export function bindTrialObserver(root: string, runtime: WorkspaceRuntime, selection: TrialSession,
    originals: readonly TrialOriginal[], authorize: () => Promise<{ pin: ConventionTaskPin; grant?: TrialObserverGrant }>) {
  const allowed = new Map(originals.map(location => {
    if (!location.source?.trim() || !relativePath(location.path) ||
        location.lines !== undefined && !/^\d+(?:-\d+)?$/.test(location.lines)) throw invalid();
    return [address(location), structuredClone(location)];
  }));
  const db = trialStore(root);
  async function context(questionId: string) {
    const question = selection.questions.find(row => row.id === questionId);
    if (!question) throw denied();
    const { pin, grant } = await authorize();
    if (!grant?.actor || !grant.scope || typeof grant.disclose !== 'function') throw denied();
    const { first, context } = loadTrialContext(runtime, selection.task);
    const { workspace, task, sources, guide, version } = first.task;
    if (pin.workspace !== workspace || pin.task !== task || pin.processing !== guide) throw denied();
    const scope = canonicalDigest(['trial-original', selection.session, grant.actor, grant.scope]);
    const revision = canonicalDigest([workspace, task, version, guide, question, sources.map(source => [
      source.id, sourceSnapshot(source), source.selection, source.managed?.scope,
    ])]);
    const permitted = (at: TrialOriginal) => allowed.has(address(at)) && grant.disclose(structuredClone(at)) === true;
    return { workspace, task, sources, scope, revision, permitted, io: context.io };
  }
  return {
    async read(questionId: string, location: TrialOriginal) {
      const at = allowed.get(address(location));
      if (!at) throw denied();
      const current = await context(questionId);
      if (!current.permitted(at)) throw denied();
      const { workspace, task, sources, scope, revision, io } = current;
      const source = sources.find(row => row.id === at.source);
      if (!source) throw denied();
      const { content, observation, coverage } = io.sources.read(task, source, at.path, at.lines);
      if (content === undefined || !observation.digest || !observation.version) throw denied();
      const ref = canonicalDigest([scope, revision, observation.id]);
      db.transaction(workspace, task, store => {
        store.save({ scope, revision, kind: 'original', key: ref }, { at, observation });
      });
      return { ref, revision, at: structuredClone(at), content, coverage };
    },
    async retain(questionId: string, request: { requestId: string; observation: string; refs: string[] }) {
      if (!request?.requestId?.trim() || request.requestId.length > 128 || !request.observation?.trim() ||
          request.observation.length > 32 * 1024 || !Array.isArray(request.refs) || !request.refs.length ||
          request.refs.length > 64 || request.refs.some(ref => typeof ref !== 'string')) throw invalid();
      const { workspace, task, scope, revision, permitted } = await context(questionId);
      return db.transaction(workspace, task, store => {
        const key = { scope, revision, kind: 'original' as const, key: 'answer:' + questionId };
        const signature = canonicalDigest(request);
        const previous = store.get<{ signature: string; receipt: string }>(key);
        if (previous && previous.signature !== signature) throw invalid();
        for (const ref of request.refs) {
          const seen = store.get<{ at: TrialOriginal } | undefined>({ ...key, key: ref });
          if (!seen || !permitted(seen.at)) throw denied();
        }
        const receipt = previous?.receipt ?? randomUUID();
        if (!previous) store.save(key, { receipt, signature, observation: request.observation, refs: request.refs });
        return { receipt, revision, result: 'saved' };
      });
    },
    async first(questionId: string) {
      const { workspace, task, scope, revision, permitted } = await context(questionId);
      return db.transaction(workspace, task, store => {
        const key = { scope, revision, kind: 'original' as const, key: 'answer:' + questionId };
        const first = store.get<{ receipt: string; observation: string; refs: string[] }>(key);
        if (!first) return;
        const locations = first.refs.map(ref => store.get<{ at: TrialOriginal; observation: { id: string; digest: string; version: string } }>(
          { ...key, key: ref }));
        if (locations.some(location => !location || !permitted(location.at))) throw denied();
        return { receipt: first.receipt, observation: first.observation, locations, revision };
      });
    },
  };
}
