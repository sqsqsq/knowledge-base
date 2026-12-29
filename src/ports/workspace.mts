import type { EvidenceLocation, Program } from '../knowledge/reconstruction/model.mjs';
import type { Send } from './legacy-reading.mjs';
import type { SendV2 } from './reading.mjs';
import type { OpenDomain } from './domain.mjs';
import type { Fact, Row } from '../knowledge/inventory.mjs';
import type { Claim } from '../knowledge/revisions.mjs';
import type { Publication } from '../publication/contracts.mjs';
import type { Vocabulary } from '../knowledge/model/vocabulary.mjs';
import type { FieldRoute } from '../knowledge/reconstruction/transfer.mjs';
import type { LocalObservationBatch } from '../knowledge/reconstruction/local-observations.mjs';
import type { SourceCoverageHost } from './source-coverage.mjs';
import type { AuthoringIdentity } from './authoring.mjs';
import type { UseFeedbackPort } from './use-check.mjs';

import type { LegacySource, SourceProvider } from './source.mjs';
export type { SourceSelection, SourceProvider } from './source.mjs';
export type { LocalFact, LocalObservationBatch, LocalObservationInput, Position } from '../knowledge/reconstruction/local-observations.mjs';

export type Input = { source: string; snapshot: string; path: string; text: string; processing: string };
export type Investigation = {
  goal: string; item: string; facts: Fact[]; inventory: Row[]; evidence: EvidenceLocation[]; processing: string;
};
export type Advice = { text: string; evidence: string[] };
export type Ports = {
  version: string;
  source?: LegacySource;
  sourceProvider?: SourceProvider;
  facts?: (input: Input) => Program | undefined;
  localObservations?: {
    observationV: 1;
    version: string;
    observe(input: Input): LocalObservationBatch | undefined;
  };
  sourceCoverage?: SourceCoverageHost;
  useFeedback?: UseFeedbackPort;
  authoring?: { identity: AuthoringIdentity; /** Whose review decides on judgements about objects, and for which scopes. */ domain?: { review: string; spaces: readonly string[] } };
  mapping?: (input: Investigation) => Claim[];
  guidance?: (input: Investigation) => Advice[];
  semantics?: Vocabulary;
  fieldRoutes?: FieldRoute[];
  provider?: Send;
  providerV2?: SendV2;
  providerDomain?: OpenDomain;
  queryTarget?: string;
  publication?: Publication;
};
