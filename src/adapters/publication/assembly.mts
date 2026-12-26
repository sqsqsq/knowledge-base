import { readdirSync } from 'node:fs';
import { ancestor, hasCommit, inspectGit } from '../records/read/git.mjs';
import { connector } from '../providers/legacy-platform.mjs';
import { publish as publishLifecycle, readingPlatform, retry as retryLifecycle } from '../../publication/lifecycle.mjs';
import type { FormalPublicationSource, Publication, PublicationSelection } from '../../publication/contracts.mjs';
import { formalPublication } from './formal-catalog.mjs';

type Knowledge = { id: string; root: string; ref: string; commit: string };

function gitPublication(source: Knowledge): FormalPublicationSource {
  const { root, ref, commit } = source;
  return {
    commit,
    head() {
      const formal = inspectGit(root, readdirSync(root), ref);
      return formal.status === 'resolved' ? formal.commit : undefined;
    },
    hasAncestor(revision, tip) {
      return hasCommit(root, revision) && ancestor(root, revision, tip);
    },
    at(revision, previous, partition) {
      return formalPublication(root, ref, revision, previous, partition);
    },
  };
}

export function publish(port: Publication, source: Knowledge, request: PublicationSelection, rollback = false) {
  return publishLifecycle(port, gitPublication(source), request, rollback);
}

export function retry(port: Publication, source: Knowledge, alias: string, id: string, group: string) {
  return retryLifecycle(port, gitPublication(source), alias, id, group);
}

export function reading(port: Publication, alias: string) {
  return connector(readingPlatform(port, alias));
}
