import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';

const root = process.argv[2];
const sockets = new WeakMap();
let connection = 0;
const fixed = value => JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
const key = value => [value.target, value.audience, value.snapshot];
const projectionPath = value => join(root, createHash('sha256').update(fixed(key(value))).digest('hex') + '.projection.json');
const read = (path, fallback) => {
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
};
const lower = value => value.normalize('NFKC').trim().toLowerCase();
const startedWith = (values, value) => values.some(prefix => value?.startsWith(prefix));
function select(events, query) {
  return events.filter(event => {
    const { value, kind } = event;
    switch (query.kind) {
      case 'inspect': return false;
      case 'member': {
        if (kind !== 'member') return false;
        const { member, payload, aliases } = value;
        const refs = query.refs.map(ref => ref.replace(/^[0-9a-f]{40}\//, '').replace(/@\d+$/, ''));
        const labels = [member.name, ...aliases, ...(payload.field ? [member.page + '.' + payload.field.name] : [])];
        return refs.includes(member.id) || query.names?.some(name => labels.some(label => lower(label).includes(name)));
      }
      case 'edge': {
        if (kind === 'gap') return query.direction === event.direction &&
          (!query.relation || query.relation === event.relation) && startedWith(query.roots, event.root);
        if (kind !== 'edge' || (query.relation && query.relation !== value.edge.relation)) return false;
        return query.direction === 'out' ? startedWith(query.roots, value.edge.from)
          : startedWith(query.roots, value.edge.to) || startedWith(query.roots, value.finishOwner);
      }
      case 'rule':
        return kind === 'rule' && (!query.ids.length || query.ids.includes(value.id)) && (!query.point ||
          (query.point.controls === undefined || value.controls === query.point.controls) &&
          (query.point.event === undefined || value.event === query.point.event) &&
          (query.point.stage === undefined || value.stage === query.point.stage));
      case 'priority': return kind === 'priority' && (!query.rules.length || query.rules.includes(event.rule));
      case 'evidenceUse': return kind === 'evidenceUse' && (!query.proofs.length || query.proofs.includes(event.proof));
      case 'search':
        return kind === 'member' && (!query.types || query.types.includes(value.member.type)) &&
          query.terms.every(word => lower(value.searchText ?? '').includes(word));
      default: return false;
    }
  });
}

function counts(expected, received) {
  const distinct = rows => new Set(rows.map(fixed));
  const left = distinct(expected.events);
  const right = distinct(received.events);
  const missing = [...left].filter(row => !right.has(row));
  const unexpected = [...right].filter(row => !left.has(row));
  const mismatch = expected.digest === received.digest && fixed(expected.view) === fixed(received.view) ? [] : ['view/digest'];
  return { exitCode: missing.length || unexpected.length || mismatch.length ? 5 : 0,
    result: missing.length || unexpected.length || mismatch.length ? 'FAIL' : 'PASS', missing, unexpected, mismatch };
}

const server = createServer(async (req, res) => {
  let socket = sockets.get(req.socket);
  if (!socket) { socket = ++connection; sockets.set(req.socket, socket); }
  const respond = (result, status = 200) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(result));
  };
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const data = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
    appendFileSync(join(root, 'requests.ndjson'), JSON.stringify({ method: req.method, url: req.url,
      requestId: req.headers['x-kb-request-id'], authenticated: !!req.headers.authorization, socket, data: data?.select ? data : data?.view }) + '\n');
    const fault = read(join(root, 'fault.json'), {});
    const snapshot = data?.snapshot ?? data?.view?.snapshot;
    const active = (!fault.path || fault.path === req.url) && (!fault.snapshot || fault.snapshot === snapshot) &&
      (!fault.formalOnly || snapshot && !snapshot.startsWith('candidate-')) &&
      (!fault.kind || fault.kind === data?.select?.kind) ? fault : {};
    if (active.delay) await setTimeout(active.delay);
    if (active.raw !== undefined) {
      res.writeHead(active.httpStatus ?? 200, { 'content-type': 'application/json' });
      res.end(active.raw);
      return;
    }
    if (active.reply) { respond(active.reply, active.httpStatus); return; }
    if (req.method === 'GET' && req.url === '/api/health') {
      respond({ status: 'ok', database: 'SYNTHETIC-NONPUBLIC' });
      return;
    }
    if (req.method !== 'POST') { respond({ status: 'error' }, 405); return; }
    if (req.url === '/api/query') {
      if (data.op !== 'select' || !data.select || !data.target || !data.audience || !data.snapshot || 'query' in data) {
        respond({ status: 'error' });
        return;
      }
      const file = read(projectionPath(data));
      if (!file) { respond({ status: 'version_mismatch', view: null, events: [], complete: false }); return; }
      const all = select(file.events, data.select);
      const limit = fault.limit ?? 1000;
      let events = all.slice(0, limit);
      if (active.duplicate && events.length) events = [events[0], ...events];
      if (active.ownerSuffix) events = events.map(event => event.kind === 'edge' && event.value.finishOwner
        ? { ...event, value: { ...event.value, owner: event.value.owner + '@1' } } : event);
      if (active.dropEdge) events = events.filter(event => event.kind !== 'edge' || !event.value.edge.ref.endsWith(active.dropEdge));
      if (active.edgeScope) events = events.map(event => event.kind === 'edge' ?
        { ...event, value: { ...event.value, edge: { ...event.value.edge, scope: active.edgeScope } } } : event);
      if (active.conflictingOwner && data.select.kind === 'edge' && data.select.roots.length > 1 && data.select.roots.includes(active.conflictingOwner)) {
        events = events.map(event => event.kind === 'edge' ? { ...event, value: { ...event.value, owner: event.value.owner + '@1' } } : event);
      }
      const view = active.wrongView ? { ...file.view, snapshot: 'unrelated' }
        : active.missingView ? { target: data.target, audience: data.audience, snapshot: data.snapshot } : file.view;
      respond({ status: 'ok', view, events, complete: all.length <= limit,
        ...(active.noDigest ? {} : { projectionDigest: file.digest }) });
      return;
    }
    if (!data?.view || !Array.isArray(data.events) || !data.digest) { respond({ exitCode: 2 }); return; }
    if (req.url === '/api/validate') {
      const stats = Object.fromEntries([...Map.groupBy(data.events, event => event.kind)].map(([kind, rows]) => [kind, rows.length]));
      respond({ exitCode: 0, ok: true, stats });
      return;
    }
    const path = projectionPath(data.view);
    if (req.url === '/api/load') {
      writeFileSync(path, JSON.stringify(data), { flag: 'wx' });
      const line = readdirSync(root).filter(name => name.endsWith('.projection.json')).map(name => {
        const entry = join(root, name);
        return { entry, view: read(entry).view, order: statSync(entry).mtimeMs };
      }).filter(({ view }) => view.target === data.view.target && view.audience === data.view.audience &&
        view.lineage === data.view.lineage).sort((a, b) => Number(b.entry === path) - Number(a.entry === path) || b.order - a.order);
      const kept = line.slice(0, 3).map(row => row.view.snapshot);
      const retired = line.slice(3);
      for (const row of retired) unlinkSync(row.entry);
      if (active.lost) { res.destroy(); return; }
      const received = read(path);
      respond({ ...counts(data, received), expectedCount: data.events.length, actualCount: received.events.length,
        retention: { kept: active.emptyKept ? [] : kept, evicted: [...retired.map(row => row.view.snapshot), ...active.evicted ?? []] } });
      return;
    }
    if (req.url === '/api/reconcile') {
      const received = read(path);
      if (!received) { respond({ exitCode: 4 }); return; }
      respond(counts(data, received));
      return;
    }
    respond({ status: 'error' }, 404);
  } catch { if (!res.headersSent) respond({ status: 'error' }, 500); }
});
server.listen(0, '127.0.0.1', () => {
  process.stdout.write(JSON.stringify({ port: server.address().port }) + '\n');
});
