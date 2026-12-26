import { assemble } from '../../access/fragments.mjs';
import { digest } from '../../shared/values.mjs';
import type { Request, Send } from '../../ports/legacy-reading.mjs';
import { protocols } from '../../ports/access.mjs';
import type { Platform } from '../../ports/legacy-reading.mjs';

export function connector(platform: Platform): Send {
  const audience = platform.audience;
  const send: Send = (request: Request) => {
    const base = { providerV: protocols.providerV, requestId: request.requestId, target: request.target, op: request.op };
    const view = platform.manifest(request.target, request.snapshot);
    if (view === 'unpublished') return { ...base, status: 'partial', snapshot: null, items: [], gaps: ['尚无已启用清单'] };
    if (!view || typeof view === 'string') return { ...base, status: view ?? 'unavailable' };
    if (audience && view.audience !== audience) return { ...base, status: 'denied' };
    if (view.target !== request.target || request.snapshot && view.snapshot !== request.snapshot) {
      return { ...base, status: 'version_mismatch' };
    }
    const catalog = new Map(view.pages.map(page => [page.object, page]));
    if (!view.audience || !view.snapshot || catalog.size !== view.pages.length ||
        view.pages.some(page => !Number.isSafeInteger(page.count) || page.count < 1 || !page.version ||
          !/^[a-f0-9]{64}$/.test(page.digest))) return { ...base, status: 'unavailable' };
    const gaps = new Set<string>();
    if (view.limited) gaps.add('结果受查看范围限制');
    const result = (items: object[]) => ({
      ...base, snapshot: view.snapshot, items, gaps: [...gaps], status: gaps.size ? 'partial' : items.length ? 'ok' : 'no_match',
    });
    if (request.op === 'list') return result(view.pages.filter(page => page.name).map(page => ({
      object: page.object, name: page.name, aliases: page.aliases ?? [], about: page.about ?? page.name,
    })));
    const paths: string[][] = [];
    if (request.op === 'search') {
      const ids = platform.search(request.question!, view);
      if (ids === 'denied') return { ...base, status: 'denied' };
      for (const id of new Set(ids)) if (catalog.get(id)?.name) paths.push([id]);
    } else if (request.op === 'related') {
      for (const path of view.paths) {
        if (request.objects?.includes(path[0]!) && path.every(id => catalog.has(id))) paths.push(path);
      }
    } else if (request.op === 'read') {
      const page = view.pages.find(page => page.refs.includes(request.ref!));
      if (page) paths.push([page.object]);
      if (!paths.length && !gaps.size) return { ...base, status: 'version_mismatch' };
    } else if (catalog.has(request.object!)) paths.push([request.object!]);
    else if (request.object?.startsWith('depends/') && !view.empty?.includes(request.object) && !gaps.size) {
      gaps.add('没有登记过这个编号或缺少依赖索引');
    }
    const items = [];
    const fetched = new Map<string, ReturnType<typeof assemble>>();
    for (const path of paths) {
      const page = catalog.get(path.at(-1)!)!;
      if (page.limited) gaps.add('结果受查看范围限制');
      if (!fetched.has(page.object)) {
        const parts = platform.fetch(page, view);
        if (parts === 'denied') return { ...base, status: 'denied' };
        fetched.set(page.object, assemble(page, parts));
      }
      const checked = fetched.get(page.object)!;
      if (checked.mismatch) {
        if (request.op === 'search' || request.op === 'related') {
          gaps.add('有页面未通过版本核对');
          continue;
        }
        return { ...base, status: 'version_mismatch' };
      }
      if (checked.missing?.length) gaps.add(page.object + '，版本 ' + page.version + '，共 ' + page.count +
        ' 片，缺第 ' + checked.missing.join('、') + ' 片');
      if (checked.content) items.push({ object: page.object, via: path, content: checked.content,
        evidence: request.op === 'read' ? page.evidence.filter(entry => entry.ref === request.ref) : page.evidence });
    }
    return result(items);
  };
  send.binding = platform.binding;
  send.visiblePage = (target, snapshot, object, content) => {
    const view = platform.manifest(target, snapshot);
    if (!view || typeof view === 'string' || view.target !== target || view.snapshot !== snapshot ||
        audience && view.audience !== audience) return false;
    const row = view.pages.find(page => page.object === object);
    return !!row && !row.limited && row.digest === digest(content);
  };
  send.reference = (target, snapshot, ref) => {
    const view = platform.manifest(target, snapshot);
    if (!view || typeof view === 'string' || view.target !== target || view.snapshot !== snapshot ||
        audience && view.audience !== audience) return undefined;
    const refs = new Set(view.pages.flatMap(page => page.refs));
    if (refs.has(ref)) return ref;
    const matches = [...refs].filter(candidate => candidate.slice(candidate.indexOf('/') + 1) === ref.slice(ref.indexOf('/') + 1));
    return matches.length === 1 ? matches[0] : undefined;
  };
  return send;
}
