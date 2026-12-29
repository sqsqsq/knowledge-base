import { readdirSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { inspectGit } from '../records/read/git.mjs';
import { directory } from './registration.mjs';
import type { Configuration, Knowledge, Source } from '../../app/configuration.mjs';

import type { SourceProvider } from '../../ports/source.mjs';
import type { Inspection } from '../../app/production/io.mjs';
import { openManaged } from '../sources/managed.mjs';

export function contains(parent: string, child: string) {
  const path = relative(parent, child);
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep);
}

function failure(error: unknown) {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === 'EACCES' || code === 'EPERM') return 'denied';
  if (code === 'ENOTDIR') return 'not_directory';
  if (code === 'ENOENT') return 'missing';
  return 'unreadable';
}

function locate(workspace: string, entry: Source | Knowledge) {
  const path = resolve(workspace, entry.root);
  try {
    const actual = directory(path);
    const root = isAbsolute(entry.root) ? actual : relative(workspace, actual);
    return { actual, root };
  } catch (error) {
    return { actual: path, root: entry.root, error: failure(error) };
  }
}

export function inspect(workspace: string, config: Configuration, provider?: SourceProvider): Inspection {
  const locations = new Map(config.sources.filter(source => source.kind !== 'managed')
    .map(source => [source.id, locate(workspace, source)]));
  const target = config.knowledge && locate(workspace, config.knowledge);
  const roots = [workspace, ...[...locations.values()].map(source => source.actual)];
  if (target) roots.push(target.actual);
  const gaps: string[] = [];
  const problems: string[] = [];

  function check(id: string, location: ReturnType<typeof locate>, kind: Source['kind'], ref?: string) {
    let observation: { status: string; commit?: string };
    const path = location.actual;
    const conflicts = roots.filter(root => contains(path, root) || contains(root, path));
    if (conflicts.length > 1) {
      observation = { status: 'out_of_scope' };
    } else if (location.error) {
      observation = { status: location.error };
    } else {
      try {
        const entries = readdirSync(path);
        observation = kind === 'git' ? inspectGit(path, entries, ref) : {
          status: entries.length ? 'readable' : 'empty',
        };
      } catch (error) {
        observation = { status: failure(error) };
      }
    }
    const { status } = observation;
    if (!['readable', 'resolved', 'empty'].includes(status)) {
      gaps.push(id + ' ' + status);
      if (status !== 'missing_ref') problems.push(status);
    }
    return { id, ...observation };
  }

  const sources = config.sources.map(source => {
    if (source.kind !== 'managed') return { ...check(source.id, locations.get(source.id)!, source.kind), kind: source.kind };
    let status = 'readable';
    try {
      openManaged(provider, source.id);
    } catch (error) {
      status = (error as { result?: string }).result === 'out_of_scope' ? 'denied' : 'unreadable';
      gaps.push(source.id + ' ' + status);
      problems.push(status);
    }
    return { id: source.id, kind: source.kind, status };
  });
  const knowledge = config.knowledge && target
    ? { ...check(config.knowledge.id, target, 'git', config.knowledge.ref), ref: config.knowledge.ref }
    : { status: 'not_configured' };
  const mapping: Configuration = {
    format: 1,
    sources: config.sources.map(source => ({ ...source, root: locations.get(source.id)?.root ?? source.root })),
  };
  if (config.knowledge && target) mapping.knowledge = { ...config.knowledge, root: target.root };
  if (config.authoring !== undefined) mapping.authoring = config.authoring;
  if (config.domain !== undefined) mapping.domain = config.domain;
  return { sources, knowledge, gaps, problems, mapping, knowledgeRoot: target?.actual,
    sourceRoots: new Map([...locations].map(([id, source]) => [id, source.actual])) };
}
