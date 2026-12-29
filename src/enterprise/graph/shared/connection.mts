export type GraphConnection = {
  baseUrl: string;
  mode: 'loopback-trial' | 'isolated-trial' | 'managed-gateway';
  trial?: { target: string; audience: string; approval: string };
  authorization?: string;
  timeoutMs?: number;
  maxResponseBytes?: number;
};

export type GraphDiagnostic = {
  requestId: string;
  kbRequestDigest?: string;
  operation: string;
  elapsedMs: number;
  status: 'ok' | 'partial' | 'denied' | 'unavailable' | 'version_mismatch' | 'inconsistent' | 'rejected' | 'unknown';
  reason?: 'http' | 'timeout' | 'transport' | 'oversize' | 'invalid_reply' | 'service' | 'scope' | 'truncated' | 'snapshot_missing';
  httpStatus?: number;
  serviceStatus?: string | number;
};

export type GraphReporter = (result: GraphDiagnostic) => void;
export type GraphSettings = Required<Omit<GraphConnection, 'authorization' | 'trial'>> & Pick<GraphConnection, 'authorization' | 'trial'>;

export function graphSettings(connection: GraphConnection): GraphSettings {
  const { mode, authorization, trial: isolated, timeoutMs = 5_000, maxResponseBytes = 16 * 1024 * 1024 } = connection;
  let endpoint: URL;
  try { endpoint = new URL(connection.baseUrl); }
  catch { throw new Error('Invalid graph connection'); }
  const loopback = ['127.0.0.1', '[::1]'].includes(endpoint.hostname);
  const originOnly = endpoint.pathname === '/' && !endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash;
  const hasCredential = typeof authorization === 'string' && !!authorization.trim() &&
    authorization.length <= 8192 && /^[\x20-\x7e]+$/.test(authorization);
  const managed = mode === 'managed-gateway' && endpoint.protocol === 'https:' && hasCredential;
  const trial = mode === 'loopback-trial' && loopback && ['http:', 'https:'].includes(endpoint.protocol);
  const isolation = mode === 'isolated-trial' && authorization === undefined &&
    ['http:', 'https:'].includes(endpoint.protocol) && !!isolated &&
    [isolated.target, isolated.audience, isolated.approval].every(value => typeof value === 'string' && !!value.trim());
  if (!originOnly || (!managed && !trial && !isolation) || mode !== 'isolated-trial' && isolated !== undefined ||
      authorization !== undefined && !hasCredential ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000 ||
      !Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1 || maxResponseBytes > 256 * 1024 * 1024) {
    throw new Error('Invalid graph connection');
  }
  return { baseUrl: endpoint.origin, mode, trial: isolated, authorization, timeoutMs, maxResponseBytes };
}

export function notifyGraph(reporter: GraphReporter | undefined, diagnostic: GraphDiagnostic) {
  try { reporter?.(diagnostic); } catch { /* A diagnostic sink cannot change the operation result. */ }
}
