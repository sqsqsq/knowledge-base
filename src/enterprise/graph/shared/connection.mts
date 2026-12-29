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

export type GraphHealthOptions = Pick<GraphConnection, 'baseUrl' | 'timeoutMs' | 'maxResponseBytes'>;

export function graphHealthSettings({ baseUrl, timeoutMs = 5_000, maxResponseBytes = 16 * 1024 * 1024 }: GraphHealthOptions) {
  let endpoint: URL;
  try { endpoint = new URL(baseUrl); }
  catch { throw new Error('Invalid graph connection'); }
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.pathname !== '/' ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000 ||
      !Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1 || maxResponseBytes > 256 * 1024 * 1024) {
    throw new Error('Invalid graph connection');
  }
  return { baseUrl: endpoint.origin, timeoutMs, maxResponseBytes };
}

export function graphSettings(connection: GraphConnection): GraphSettings {
  const { mode, authorization, trial: isolated } = connection;
  const health = graphHealthSettings(connection);
  const endpoint = new URL(health.baseUrl);
  const loopback = ['127.0.0.1', '[::1]'].includes(endpoint.hostname);
  const hasCredential = typeof authorization === 'string' && !!authorization.trim() &&
    authorization.length <= 8192 && /^[\x20-\x7e]+$/.test(authorization);
  const managed = mode === 'managed-gateway' && endpoint.protocol === 'https:' && hasCredential;
  const trial = mode === 'loopback-trial' && loopback;
  const isolation = mode === 'isolated-trial' && authorization === undefined && !!isolated &&
    [isolated.target, isolated.audience, isolated.approval].every(value => typeof value === 'string' && !!value.trim());
  if ((!managed && !trial && !isolation) || mode !== 'isolated-trial' && isolated !== undefined ||
      authorization !== undefined && !hasCredential) {
    throw new Error('Invalid graph connection');
  }
  return { ...health, mode, trial: isolated, authorization };
}

export function notifyGraph(reporter: GraphReporter | undefined, diagnostic: GraphDiagnostic) {
  try { reporter?.(diagnostic); } catch { /* A diagnostic sink cannot change the operation result. */ }
}
