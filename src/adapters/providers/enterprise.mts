import { enterpriseIndex } from '../../access/enterprise-index.mjs';
import { readFailure, validRead } from '../../access/reading.mjs';
import { readCursor, sealScope } from '../../access/read-cursor.mjs';
import { ProjectionReadFailure, type EnterpriseBinding, type PublishedView, type QueryProjection, type SearchCandidates } from '../../ports/enterprise-reading.mjs';
import { readOps, type ReadStatus, type SendV2, type Slice } from '../../ports/reading.mjs';
import { compareKnownAt } from '../../shared/reading-time.mjs';
import { diff, history, impact } from './history.mjs';

export function enterpriseReading(options: {
  bind: (target: string) => EnterpriseBinding | undefined;
  query: QueryProjection;
  cursorKey: Uint8Array;
  search?: SearchCandidates;
}): SendV2 {
  if (options.cursorKey.length !== 32) throw new Error('Expected a managed 32-byte reading key');
  return request => {
    const fail = (status: ReadStatus) => readFailure(request, status);
    if (!validRead(request)) return fail('invalid_request');
    try {
      const binding = options.bind(request.target);
      if (!binding || binding.target !== request.target || !binding.audience || !binding.reader || !binding.tenant) return fail('denied');
      const accessFor = (view: PublishedView) => ({ allowed: binding.allowed,
        withdrawn: [...new Set([...binding.withdrawn ?? [], ...view.withdrawn ?? []])] });
      const views = binding.views.filter(view => view.target === binding.target && view.audience === binding.audience);
      if (new Set(views.map(view => view.snapshot)).size !== views.length) return fail('unavailable');
      const eligible = (view: PublishedView) => view.exact === 'verified' &&
        (view.commitment === 'independent' || (!!options.search && view.commitment === 'both' && view.search === 'verified'));
      const at = request.op === 'open' && request.knownAt ? Date.parse(request.knownAt) : undefined;
      const current = at === undefined ? binding.current
        : views.filter(view => Date.parse(view.knownAt) <= at).sort((a, b) => compareKnownAt(b, a))[0]?.snapshot;
      const selected = request.op === 'open' ? request.requestedSnapshot ?? current : request.snapshot;
      const entry = views.find(view => view.snapshot === selected);
      if (!entry || at !== undefined && Date.parse(entry.knownAt) > at) return fail('version_mismatch');
      if (!eligible(entry)) return fail('unavailable');
      const access = accessFor(entry);
      const scope = sealScope(options.cursorKey, [binding.target, binding.audience, binding.tenant, binding.reader,
        access.allowed ? [...new Set(access.allowed)].sort() : null, [...new Set(access.withdrawn)].sort(),
        entry.namespace, entry.lineage, entry.policy, entry.semanticVersion,
        ...entry.projectionDigest === undefined ? [] : [entry.projectionDigest]]);
      const pager = readCursor(options.cursorKey, request, scope);
      const position = pager.read('cursor' in request ? request.cursor : undefined);
      if (!position) return fail('version_mismatch');
      const { after } = position;
      const index = enterpriseIndex(entry, access, options.query, options.search);
      if (!index.available()) return fail('unavailable');
      const finish = (slice: Slice<unknown>) => {
        if (slice.failed) return fail(slice.failed);
        if (slice.stale && !slice.items.length) return fail('version_mismatch');
        const gaps = [...new Set([...position.gaps, ...slice.gaps])];
        return { providerV: 2, requestId: request.requestId, target: request.target, op: request.op, snapshot: entry.snapshot,
          items: slice.items, status: gaps.length ? 'partial' : slice.items.length ? 'ok' : 'no_match',
          coverage: { scope: request.op, state: slice.next ? 'more' : gaps.length ? 'limited' : 'complete', restricted: index.restricted },
          gaps, ...(slice.candidateState ? { candidateState: slice.candidateState } : {}),
          ...(slice.next ? { nextCursor: pager.write(slice.next, gaps) } : {}) };
      };
      const compared = (id: string) => {
        const other = views.find(view => view.snapshot === id && view.namespace === entry.namespace && view.lineage === entry.lineage);
        if (!other || !eligible(other)) return;
        const store = enterpriseIndex(other,accessFor(other),options.query,options.search);
        if (store.available()) return store;
      };
      switch (request.op) {
        case 'open': return finish({ items: [{ semanticVersion: entry.semanticVersion, capabilities: [...readOps],
          readableScope: scope, retained: { from: views.filter(eligible).sort(compareKnownAt)[0]?.knownAt } }], gaps: [] });
        case 'resolve': return finish(index.resolve(request, after));
        case 'search': return finish(index.search(request, after));
        case 'neighbors': return finish(index.neighbors(request, after));
        case 'rulesFor': return finish(index.rulesFor(request, after));
        case 'fetch': return finish(index.fetch(request));
        case 'history': {
          const subject = index.lookup(request.subject)?.id ?? request.subject;
          if (index.hasReadGaps()) return finish({ items: [], gaps: ['当前版本无法核实历史查找标识'] });
          return finish(history({ ...request, subject }, views.filter(eligible), view => compared(view.snapshot), after));
        }
        case 'diff': {
          const left = compared(request.left);
          if (!left || request.right !== selected || request.knownAt &&
              Math.max(Date.parse(left.metadata.knownAt), Date.parse(entry.knownAt)) > Date.parse(request.knownAt)) {
            return fail('version_mismatch');
          }
          return finish(diff(request, left, index));
        }
        case 'impact': {
          const before = compared(request.before);
          if (!before || request.after !== selected) return fail('version_mismatch');
          return finish(impact(request, before, index, after));
        }
      }
    } catch (error) {
      return fail(error instanceof ProjectionReadFailure ? error.status === 'inconsistent' ? 'version_mismatch' : error.status : 'unavailable');
    }
  };
}
