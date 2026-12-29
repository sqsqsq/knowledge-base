import { assemble, enterpriseReading } from './access.mjs';
import { readFailure, validRead } from '../access/reading.mjs';
import { digest } from '../shared/values.mjs';
import { ProjectionReadFailure, type EnterpriseBinding } from '../ports/enterprise-reading.mjs';
import { createGraphReader } from '../enterprise/graph/read/client.mjs';
import type { GraphConnection, GraphReporter } from '../enterprise/graph/shared/connection.mjs';
import { hash } from '../enterprise/graph/shared/encoding.mjs';
import type { OpenDomain } from '../ports/domain.mjs';
import type { Send } from '../ports/legacy-reading.mjs';
import type { SendV2 } from '../ports/reading.mjs';

export type EnterpriseReadingPorts = {
  provider?: Send;
  providerV2?: SendV2;
  providerDomain?: OpenDomain;
  queryTarget?: string;
};

/** Only the trusted host supplies reading and authorization ports. */
export function enterpriseReadingPorts(ports: EnterpriseReadingPorts = {}) {
  const unavailable = !ports.provider && !ports.providerV2 && !ports.providerDomain;
  const status = unavailable ? 'unavailable' : 'unsupported';
  const provider: Send = ports.provider ?? (request => ({ ...request, status, snapshot: null, items: [], gaps: [] }));
  const providerV2: SendV2 = ports.providerV2 ?? (request => {
    const response = readFailure(request, status);
    if (unavailable) response.gaps.push('尚未接入受信企业读取配置');
    return response;
  });
  const providerDomain: OpenDomain = ports.providerDomain ?? (() => status);
  return { provider, providerV2, providerDomain, queryTarget: ports.queryTarget };
}

export function assembleEnterpriseAccess(ports?: EnterpriseReadingPorts) {
  const { provider, providerV2, providerDomain } = enterpriseReadingPorts(ports);
  return assemble(provider, providerV2, providerDomain);
}

export { createGraphReader, GraphReadError, probeGraphHealth, type GraphReadOptions } from '../enterprise/graph/read/client.mjs';
export type { GraphConnection, GraphDiagnostic, GraphReporter } from '../enterprise/graph/shared/connection.mjs';

export type GraphAccessOptions = {
  connection: GraphConnection;
  bind: (target: string) => EnterpriseBinding | undefined;
  cursorKey: Uint8Array;
  report?: GraphReporter;
};

/** The access request never supplies a graph endpoint, credential or audience. */
export function graphReadingPorts({ connection, bind, cursorKey, report }: GraphAccessOptions) {
  let authority: EnterpriseBinding | undefined;
  let kbRequestDigest: string | undefined;
  const graph = createGraphReader({ connection, report: report && (row => report({ ...row, kbRequestDigest })), authorize: key =>
    authority?.target === key.target && authority.audience === key.audience &&
    authority.views.some(view => view.target === key.target && view.audience === key.audience && view.snapshot === key.snapshot &&
      view.exact === 'verified' && view.commitment === 'independent'),
  });
  const managed = connection.mode === 'managed-gateway';
  const read = enterpriseReading({
    bind: () => authority, cursorKey,
    query(request) {
      const slice = graph.query(request);
      if (managed && !slice?.projectionDigest) throw new ProjectionReadFailure('unavailable');
      return slice;
    },
  });
  const providerV2: SendV2 = request => {
    if (!validRead(request)) return readFailure(request, 'invalid_request');
    const previous = authority;
    const previousDigest = kbRequestDigest;
    kbRequestDigest = report && digest(request.requestId);
    try {
      const binding = bind(request.target);
      authority = binding && managed ? { ...binding,
        views: binding.views.map(view => hash(view.projectionDigest) ? view : { ...view, exact: 'pending' }) } : binding;
      return read(request);
    } catch { return readFailure(request, 'unavailable'); }
    finally { authority = previous; kbRequestDigest = previousDigest; }
  };
  return { providerV2, health: graph.health, close: graph.close };
}