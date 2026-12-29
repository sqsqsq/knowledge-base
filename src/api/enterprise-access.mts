import { assemble } from './access.mjs';
import { readFailure } from '../access/reading.mjs';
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
