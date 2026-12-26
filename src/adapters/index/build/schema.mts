export const createSource = `
  CREATE TABLE build_checkpoint (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  CREATE TABLE tree_delta (
    path TEXT PRIMARY KEY, before_blob TEXT, after_blob TEXT
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE source_dependencies (
    page TEXT NOT NULL, key TEXT NOT NULL, wake INTEGER NOT NULL, PRIMARY KEY(page, key)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX source_dependencies_key ON source_dependencies(key, page);
  CREATE TABLE source (
    id TEXT PRIMARY KEY, path TEXT UNIQUE NOT NULL, origin TEXT NOT NULL, blob TEXT NOT NULL, record TEXT NOT NULL,
    content TEXT NOT NULL, body TEXT NOT NULL, digest TEXT NOT NULL, visible INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE identities (
    id TEXT PRIMARY KEY, page TEXT NOT NULL REFERENCES source (id), kind TEXT NOT NULL, exact TEXT NOT NULL UNIQUE
  ) STRICT;
  CREATE TABLE use_members (
    capability TEXT NOT NULL, member TEXT NOT NULL, witness TEXT NOT NULL, evidence TEXT NOT NULL,
    PRIMARY KEY (capability, member, witness)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE proof_use (
    proof TEXT NOT NULL, visible INTEGER NOT NULL, PRIMARY KEY (proof, visible)
  ) STRICT, WITHOUT ROWID;
`;

export const createIndex = `
  CREATE TABLE metadata (name TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  CREATE TABLE members (
    id TEXT NOT NULL UNIQUE, ref TEXT NOT NULL UNIQUE, page TEXT NOT NULL,
    revision TEXT NOT NULL, digest TEXT NOT NULL, kind TEXT NOT NULL, type TEXT NOT NULL,
    name TEXT NOT NULL, payload TEXT NOT NULL, accesses TEXT NOT NULL, limited INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX members_page ON members (page, id);

  CREATE TABLE names (
    term TEXT NOT NULL, member TEXT NOT NULL REFERENCES members (id), reason TEXT NOT NULL,
    PRIMARY KEY (term, member)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX names_member ON names (member);
  CREATE VIRTUAL TABLE search_content USING fts5 (tokens, content = '', contentless_delete = 1);

  CREATE TABLE edges (
    id TEXT PRIMARY KEY, relation TEXT NOT NULL, start TEXT NOT NULL REFERENCES members (id),
    finish TEXT NOT NULL, finish_owner TEXT, owner TEXT NOT NULL REFERENCES members (id),
    data TEXT NOT NULL, accesses TEXT NOT NULL
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX edges_out ON edges (start, relation, id);
  CREATE INDEX edges_in ON edges (finish, relation, id);
  CREATE INDEX edges_in_owner ON edges (finish_owner, relation, id);
  CREATE INDEX edges_from ON edges (start, id);
  CREATE INDEX edges_to ON edges (finish, id);
  CREATE INDEX edges_owner ON edges (owner);
  CREATE TABLE edge_gaps (
    root TEXT NOT NULL, relation TEXT NOT NULL, direction TEXT NOT NULL, owner TEXT NOT NULL,
    PRIMARY KEY (root, relation, direction, owner)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX edge_gaps_owner ON edge_gaps (owner);
  CREATE TABLE evidence_uses (
    proof TEXT NOT NULL, member TEXT NOT NULL, PRIMARY KEY (proof, member)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX evidence_uses_member ON evidence_uses (member);
  CREATE TABLE rules (
    id TEXT PRIMARY KEY REFERENCES members (id), controls TEXT, event TEXT NOT NULL,
    stage TEXT NOT NULL, data TEXT NOT NULL, accesses TEXT NOT NULL
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX rule_point ON rules (controls, event, stage, id);
  CREATE TABLE priorities (
    rule TEXT NOT NULL REFERENCES members (id), id TEXT NOT NULL, data TEXT NOT NULL,
    accesses TEXT NOT NULL, PRIMARY KEY (rule, id)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE projection_dependencies (
    page TEXT NOT NULL, key TEXT NOT NULL, wake INTEGER NOT NULL, PRIMARY KEY(page, key)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX projection_dependencies_key ON projection_dependencies(key, page);
  CREATE TABLE inputs (
    path TEXT PRIMARY KEY, blob TEXT NOT NULL, member TEXT NOT NULL REFERENCES members (id)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX inputs_member ON inputs (member);
`;
