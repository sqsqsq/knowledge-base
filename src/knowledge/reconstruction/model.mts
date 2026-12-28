export type Span = { line: number; end: number; column: number };
export type Expression = {
  kind: string; text: string; value?: string; op?: string; scalar?: string | number | boolean | null;
  parts?: Expression[]; fields?: Record<string, Expression>; at?: Span;
};
export type Statement = Span & {
  kind: string; text: string; value?: Expression; target?: Expression;
  yes?: Statement[]; no?: Statement[]; regions?: Statement[][]; catches?: Span[];
};
export type Procedure = Span & { name: string; params: string[]; body: Statement[]; role?: string;
  positional?: string[]; keywords?: string[] };
export type Declaration = Span & { owner: string; name: string; mentions: string[] };
export type Program = { procedures: Procedure[]; gaps: (Span & { why: string; affects?: string })[]; declarations?: Declaration[] };


export type EvidenceLocation = {
  id: string; source: string; path: string; lines?: string; version?: string; digest?: string;
};
