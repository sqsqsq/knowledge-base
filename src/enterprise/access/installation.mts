import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isAbsolute, join, parse } from 'node:path';
import { installationDomain, installationV2 } from '../../api/access.mjs';
import { graphReadingPorts, type EnterpriseReadingPorts } from '../../api/enterprise-access.mjs';

import { canonical } from '../../shared/values.mjs';
import { object } from '../../knowledge/model/semantics.mjs';
import type { EnterpriseBinding } from '../../ports/enterprise-reading.mjs';
import { graphSettings, type GraphConnection } from '../graph/shared/connection.mjs';
import { graphView, hash, strings, text } from '../graph/shared/encoding.mjs';

const load = createRequire(import.meta.url);
export const readingRootVariable = 'KB_ENTERPRISE_READING_ROOT';

type Installation = { status: 'missing' | 'invalid'; ports?: undefined } |
  { status: 'configured'; mode: 'sqlite' | 'graph'; ports: EnterpriseReadingPorts };

export function localReadingInstallation(root?: string): Installation {
  if (root === undefined) return { status: 'missing' };
  if (!isAbsolute(root) || /^[\\/]$/.test(parse(root).root)) return { status: 'invalid' };
  const sqlite = existsSync(join(root, 'kb.reading.json'));
  const graphFile = join(root, 'kb.graph-reading.json');
  if (existsSync(graphFile)) return sqlite ? { status: 'invalid' } : graphInstallation(graphFile);
  if (!sqlite) return { status: 'invalid' };
  try {
    // Hosts using another backend need no embedded database.
    const { installedReadingTargets } = load('../../adapters/providers/indexed.mjs') as
      typeof import('../../adapters/providers/indexed.mjs');
    const targets = installedReadingTargets(root);
    return { status: 'configured', mode: 'sqlite', ports: {
      providerV2: installationV2(root), providerDomain: installationDomain(root),
      queryTarget: targets.length === 1 ? targets[0] : undefined,
    } };
  } catch {
    return { status: 'invalid' };
  }
}

function installedBinding(value: unknown): value is EnterpriseBinding {
  return object(value) && [value.target, value.audience, value.tenant, value.reader, value.current].every(text) &&
    (value.allowed === undefined || strings(value.allowed)) && (value.withdrawn === undefined || strings(value.withdrawn)) &&
    Array.isArray(value.views) && value.views.every(view => {
      if (!object(view) || !graphView(view)) return false;
      const { exact, search, commitment, withdrawn, projectionDigest } = view as Record<string, unknown>;
      return view.target === value.target && view.audience === value.audience &&
        (exact === 'pending' || exact === 'verified') && (search === 'pending' || search === 'verified') &&
        (commitment === 'independent' || commitment === 'both') && (withdrawn === undefined || strings(withdrawn)) &&
        (projectionDigest === undefined || hash(projectionDigest));
    });
}

function readGraphInstallation(file: string) {
  const data: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file)));
  if (!object(data) || data.format !== 1 || !hash(data.cursorKey) || !text(data.expiresAt) ||
      !Number.isFinite(Date.parse(data.expiresAt)) || !Array.isArray(data.bindings) || !data.bindings.length ||
      !data.bindings.every(installedBinding) || new Set(data.bindings.map(row => row.target)).size !== data.bindings.length ||
      (data.diagnostics !== undefined && typeof data.diagnostics !== 'boolean') ||
      !object(data.connection) || !text(data.connection.baseUrl) || 'authorization' in data.connection) {
    throw new Error('Invalid graph reading installation');
  }
  const { credentialEnv, ...connection } = data.connection;
  if (credentialEnv !== undefined && (typeof credentialEnv !== 'string' || !/^[A-Z_][A-Z0-9_]{0,127}$/.test(credentialEnv))) {
    throw new Error('Invalid graph credential reference');
  }
  const authorization = typeof credentialEnv === 'string' ? process.env[credentialEnv] : undefined;
  if (credentialEnv !== undefined && !authorization) throw new Error('Missing graph credential');
  const settings = graphSettings({ ...connection, authorization } as GraphConnection);
  if (settings.trial && (data.bindings.length !== 1 || data.bindings[0]!.target !== settings.trial.target ||
      data.bindings[0]!.audience !== settings.trial.audience)) throw new Error('Invalid graph trial binding');
  return { connection: settings, cursorKey: data.cursorKey, expires: Date.parse(data.expiresAt), diagnostics: data.diagnostics === true, bindings: data.bindings };
}

function graphInstallation(file: string): Installation {
  try {
    const initial = readGraphInstallation(file);
    const identity = canonical([initial.connection, initial.cursorKey]);
    const ports = graphReadingPorts({
      connection: initial.connection, cursorKey: Buffer.from(initial.cursorKey, 'hex'),
      report: initial.diagnostics ? row => process.stderr.write(JSON.stringify(row) + '\n') : undefined,
      bind(target) {
        const current = readGraphInstallation(file);
        if (current.expires <= Date.now() || canonical([current.connection, current.cursorKey]) !== identity) return;
        return current.bindings.find(row => row.target === target);
      },
    });
    return { status: 'configured', mode: 'graph', ports: {
      ...ports, queryTarget: initial.bindings.length === 1 ? initial.bindings[0]!.target : undefined,
    } };
  } catch { return { status: 'invalid' }; }
}