export const accessApiVersion = 1;
const consumeV1 = 'kb.consume/1';
export const consumeV2 = 'kb.consume/2';

export const providerV2Ops = Object.freeze(['open', 'resolve', 'search', 'neighbors', 'rulesFor', 'fetch', 'history', 'diff', 'impact'] as const);

export const domainV = 1;
export const domainOps = Object.freeze(['lookup', 'parents', 'members', 'successors', 'explain'] as const);

export const protocols = Object.freeze({
  v: 1,
  providerV: 1,
  providerVersions: Object.freeze([1, 2] as const),
  providerV2Ops,
  ops: Object.freeze(['context', 'evidence', 'list', 'page'] as const),
  providerOps: Object.freeze(['search', 'related', 'read', 'list', 'page'] as const),
  consume: consumeV1,
  consumeVersions: Object.freeze([consumeV1, consumeV2] as const),
  consumeOps: Object.freeze(['prepare', 'verify', 'receive'] as const),
  domainV,
  domainOps,
  targetFormat: 1,
});

export type AccessVersions = {
  apiVersion?: number;
  v?: number;
  providerV?: number;
  consume?: string;
  domainV?: number;
};
