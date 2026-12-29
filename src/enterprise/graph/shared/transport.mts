import { randomUUID } from 'node:crypto';
import { MessageChannel, receiveMessageOnPort, Worker, type MessagePort } from 'node:worker_threads';
import { graphHealthSettings, graphSettings, type GraphConnection, type GraphDiagnostic, type GraphHealthOptions, type GraphSettings } from './connection.mjs';

type TransportReason = Extract<GraphDiagnostic['reason'], 'timeout' | 'transport' | 'oversize' | 'invalid_reply'>;
export type WorkerReply = { httpStatus: number; body: unknown } | { reason: TransportReason; httpStatus?: number };
export type WorkerRequest = {
  operation: string; requestId: string; deadline: number; body?: unknown; signal: SharedArrayBuffer; port: MessagePort;
};

function openTransport(workerURL: URL, settings: Pick<GraphSettings, 'baseUrl' | 'timeoutMs' | 'maxResponseBytes' | 'authorization'>) {
  let worker: Worker | undefined;
  let closed = false;
  function transport() {
    if (closed) return;
    if (!worker) {
      const instance = new Worker(workerURL, { workerData: settings, execArgv: [] });
      const failed = () => { if (worker === instance) worker = undefined; };
      instance.on('error', failed);
      instance.on('exit', failed);
      instance.unref();
      worker = instance;
    }
    return worker;
  }

  function request(operation: string, body?: unknown) {
    const requestId = randomUUID();
    const started = performance.now();
    const deadline = Date.now() + settings.timeoutMs;
    const signal = new SharedArrayBuffer(4);
    const ready = new Int32Array(signal);
    const { port1, port2 } = new MessageChannel();
    let reply: WorkerReply = { reason: 'transport' };
    try {
      const active = transport();
      if (active) {
        active.postMessage({ operation, requestId, deadline, body, signal, port: port2 } satisfies WorkerRequest, [port2]);
        const result = Atomics.wait(ready, 0, 0, Math.max(0, deadline - Date.now()));
        reply = result === 'timed-out' ? { reason: 'timeout' }
          : (receiveMessageOnPort(port1)?.message as WorkerReply | undefined) ?? { reason: 'transport' };
      }
    } catch { /* A worker startup or transfer failure is a transport failure. */ }
    finally {
      // Each call owns its response channel. An expired response cannot satisfy a later call.
      port1.close();
      port2.close();
    }
    return { ...reply, requestId, elapsedMs: performance.now() - started, operation };
  }

  return {
    request,
    close() {
      closed = true;
      if (worker) void worker.terminate();
      worker = undefined;
    },
  };
}

export function graphTransport(workerURL: URL, connection: GraphConnection) {
  return openTransport(workerURL, graphSettings(connection));
}

export function graphHealthTransport(workerURL: URL, options: GraphHealthOptions) {
  const transport = openTransport(workerURL, graphHealthSettings(options));
  return { request: () => transport.request('health'), close: transport.close };
}