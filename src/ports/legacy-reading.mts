import type { protocols } from './access.mjs';
import type { Binding } from './legacy-consumption.mjs';

type Evidence = { ref: string; locator: string; supports: string };
export type Usage = { use: string; name: string; capability: string; evidence: string[]; scope?: string };
export type Item = {
  object: string; content?: string; via?: string[]; evidence?: Evidence[];
  name?: string; aliases?: string[]; about?: string; clauses?: unknown[]; used_by?: unknown[]; usage?: Usage[];
};
type Failure = 'invalid_request' | 'denied' | 'version_mismatch' | 'unavailable' | 'unsupported';
export type Status = Failure | 'ok' | 'partial' | 'no_match';
export type QueryRequest = {
  v: typeof protocols.v; requestId: string; target: string; snapshot?: string;
  op: typeof protocols.ops[number]; question?: string; ref?: string; object?: string;
};
export type Request = {
  providerV: typeof protocols.providerV; requestId: string; target: string; snapshot: string | null;
  op: typeof protocols.providerOps[number];
  question?: string; objects?: string[]; ref?: string; object?: string;
};
export type Send = ((request: Request) => unknown) & { binding?: (target: string, task: string) => Binding | undefined;
  reference?: (target: string, snapshot: string, ref: string) => string | undefined;
  visiblePage?: (target: string, snapshot: string, object: string, content: string) => boolean };

export type Page = {
  object: string; version: string; digest: string; count: number; refs: string[];
  evidence: { ref: string; supports: string; locator: string }[];
  name?: string; aliases?: string[]; about?: string; limited?: boolean;
  links?: string[]; keys?: string[]; used?: { key: string; clause: string; label: string }[];
  includes?: string[]; semantic?: string; group?: string;
  clauses?: { id: string; digest: string }[];
};
export type Piece = {
  object: string; version: string; digest: string; count: number; index: number; content: string;
};
export type Manifest = {
  target: string; audience: string; snapshot: string; pages: Page[]; limited?: boolean;
  paths: string[][]; empty?: string[];
};
export type Platform = {
  audience?: string;
  manifest: (target: string, snapshot: string | null) => Manifest | 'denied' | 'version_mismatch' | 'unpublished' | undefined;
  search: (question: string, view: Manifest) => string[] | 'denied';
  fetch: (page: Page, view: Manifest) => Piece[] | 'denied';
  binding?: Send['binding'];
};
