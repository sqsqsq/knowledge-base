import { parentPort, workerData } from 'node:worker_threads';
import type { GraphSettings } from './connection.mjs';
import type { WorkerReply, WorkerRequest } from './transport.mjs';

type Route = { method: 'GET' | 'POST'; path: string };

export function serveGraph(routes: Readonly<Record<string, Route>>) {
  const settings = workerData as GraphSettings;
  async function dispatch(request: WorkerRequest): Promise<WorkerReply> {
    const route = Object.hasOwn(routes, request.operation) ? routes[request.operation] : undefined;
    if (!route) return { reason: 'transport' };
    const ttl = request.deadline - Date.now();
    if (ttl <= 0) return { reason: 'timeout' };
    const signal = AbortSignal.timeout(ttl);
    let httpStatus: number | undefined;
    try {
      const headers = { accept: 'application/json', 'x-kb-request-id': request.requestId,
        ...(route.method === 'POST' ? { 'content-type': 'application/json' } : {}),
        ...(settings.authorization ? { authorization: settings.authorization } : {}) };
      const response = await fetch(new URL(route.path, settings.baseUrl), {
        method: route.method, headers, redirect: 'error', signal,
        body: route.method === 'POST' ? JSON.stringify(request.body) : undefined,
      });
      httpStatus = response.status;
      const stream = response.body?.getReader();
      if (!stream) return { reason: 'invalid_reply', httpStatus };
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const next = await stream.read();
        if (next.done) break;
        size += next.value.length;
        if (size > settings.maxResponseBytes) {
          void stream.cancel().catch(() => {});
          return { reason: 'oversize', httpStatus };
        }
        chunks.push(next.value);
      }
      try {
        const decoded = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size));
        return { httpStatus, body: JSON.parse(decoded) };
      } catch { return { reason: 'invalid_reply', httpStatus }; }
    } catch {
      return { reason: signal.aborted ? 'timeout' : 'transport', httpStatus };
    }
  }
  parentPort!.on('message', (request: WorkerRequest) => {
    void dispatch(request).then(reply => {
      try { request.port.postMessage(reply); }
      catch { /* The caller may already have closed this request's channel. */ }
      finally {
        const ready = new Int32Array(request.signal);
        Atomics.store(ready, 0, 1);
        Atomics.notify(ready, 0);
        request.port.close();
      }
    });
  });
}
