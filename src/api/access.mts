import { dirname } from 'node:path';
import { createRequire } from 'node:module';
import { dispatch } from '../access/dispatch.mjs';
import { domainFailure, domainReader, validDomain } from '../access/domain.mjs';
import { readFailure, readerV2, validRead } from '../access/reading.mjs';
import type { OpenDomain } from '../ports/domain.mjs';
import type { SendV2 } from '../ports/reading.mjs';
import { installation } from '../access/provider.mjs';
import type { Send } from '../ports/legacy-reading.mjs';
import { serveJson } from '../transport/stdio.mjs';
import { accessApiVersion, protocols, type AccessVersions } from '../ports/access.mjs';
import { runtimeKit } from '../shared/resources.mjs';

export { dispatch } from '../access/dispatch.mjs';
export { connector, type Manifest, type Page, type Piece, type Platform } from '../access/connector.mjs';
export { installation, project, provider, type Mapping } from '../access/provider.mjs';
export { query } from '../access/query-v1.mjs';
export { exitCodes } from '../transport/stdio.mjs';
export type { QueryRequest, Send, Status, Request as ProviderRequest } from '../ports/legacy-reading.mjs';
export type { Binding, Request as ConsumeRequest, Response as ConsumeResponse } from '../ports/legacy-consumption.mjs';
export type { ConsumeRegistrationV2, ConsumeRequestV2, ConsumeResponseV2, InquiryPurpose, PointInputs, SuiteBinding } from '../app/consumption/contract.mjs';
export type { Actual, ActualAttachment, AttachmentIdentity, BoundActual, NaturalCorrespondence, NaturalObservation,
  NaturalReview, Stage, Use } from '../app/consumption/contract.mjs';
export { readerV2 } from '../access/reading.mjs';
export { enterpriseReading } from '../adapters/providers/enterprise.mjs';
export { ProjectionReadFailure } from '../ports/enterprise-reading.mjs';
export { eventKey } from '../shared/projection-events.mjs';
export { projectionSelects } from '../shared/projection-query.mjs';
export { openProjectionFiles } from '../adapters/providers/projection-file.mjs';
export type { EnterpriseBinding, ProjectionFile, ProjectionKey, ProjectionQuery, ProjectionSlice, ProjectionView,
  ProjectionFailureStatus, PublishedView, QueryProjection, SearchCandidates } from '../ports/enterprise-reading.mjs';

const loadLocal = createRequire(import.meta.url);
export function installationV2(root: string): SendV2 {
  // The embedded store is loaded only by the standalone local installation.
  const local = loadLocal('../adapters/providers/indexed.mjs') as typeof import('../adapters/providers/indexed.mjs');
  return local.installationV2(root);
}
export function installationDomain(root: string): OpenDomain {
  const local = loadLocal('../adapters/providers/indexed.mjs') as typeof import('../adapters/providers/indexed.mjs');
  return local.installationDomain(root);
}
export type { DomainBinding, DomainItem, DomainRequest, DomainResponse, DomainView, OpenDomain, ReadDomain } from '../ports/domain.mjs';
export type { ReadV2, SendV2, RequestV2, ResponseV2, MemberV2, RuleV2, RuleContextV2, PremiseV2, EdgeV2, FetchedV2, ReadStatus } from '../ports/reading.mjs';
export type { AccessVersions } from '../ports/access.mjs';

export const capabilities = Object.freeze({ role: 'access', apiVersion: accessApiVersion, ...protocols });

export function negotiate(versions: AccessVersions = {}) {
  const { apiVersion, v, providerV, consume, domainV } = versions;
  if (apiVersion !== undefined && apiVersion !== capabilities.apiVersion ||
      v !== undefined && v !== capabilities.v || domainV !== undefined && domainV !== capabilities.domainV ||
      providerV !== undefined && !capabilities.providerVersions.some(version => version === providerV) ||
      consume !== undefined && !capabilities.consumeVersions.some(version => version === consume)) {
    return { status: 'unsupported' as const, capabilities };
  }
  return { status: 'ok' as const, capabilities };
}


export function assemble(send: Send, sendV2?: SendV2, openDomain?: OpenDomain) {
  const read = sendV2 && readerV2(sendV2);
  const domain = read && openDomain && domainReader(openDomain, read);
  return (input: unknown) => {
    if (typeof input === 'object' && input !== null && 'domainV' in input && !('v' in input) && !('providerV' in input)) {
      if (!validDomain(input)) return domainFailure(input, 'invalid_request');
      return domain ? domain(input) : domainFailure(input, 'unsupported');
    }
    if (typeof input === 'object' && input !== null && 'providerV' in input && !('v' in input)) {
      if (!validRead(input)) return readFailure(input, 'invalid_request');
      return read ? read(input) : readFailure(input, 'unsupported');
    }
    return dispatch(input, send, read, domain);
  };
}

export function serve(send: Send, sendV2?: SendV2, openDomain?: OpenDomain) {
  return serveJson(assemble(send, sendV2, openDomain));
}

export function serveInstalled(launcher: string) {
  let send: Send;
  try {
    send = installation(dirname(runtimeKit(launcher)));
  } catch {
    send = () => { throw new Error('Installation unavailable'); };
  }
  const root = dirname(runtimeKit(launcher));
  return serve(send, installationV2(root), installationDomain(root));
}
