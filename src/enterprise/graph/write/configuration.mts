import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { object } from '../../../knowledge/model/semantics.mjs';
import { graphSettings, type GraphConnection } from '../shared/connection.mjs';
import type { GraphTrialWriteScope } from './client.mjs';

export const graphWritingConfiguration = 'kb.graph-writing.json';

export function loadGraphTrialWriteConfig(root: string): {
  connection: GraphConnection;
  scope: Pick<GraphTrialWriteScope, 'purpose' | 'target' | 'audience' | 'approval' | 'expiresAt'>;
} {
  if (!isAbsolute(root)) throw new Error('Expected an absolute graph trial configuration directory');
  const file = join(root, graphWritingConfiguration);
  let raw: unknown;
  try { raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file))); }
  catch { throw new Error('Invalid graph trial configuration'); }
  if (!object(raw) || raw.format !== 1 || typeof raw.expiresAt !== 'string' ||
      !(Date.parse(raw.expiresAt) > Date.now()) || !object(raw.connection) || raw.connection.mode !== 'isolated-trial' ||
      'credentialEnv' in raw.connection || 'authorization' in raw.connection) throw new Error('Invalid graph trial configuration');
  const connection = graphSettings(raw.connection as GraphConnection);
  const trial = connection.trial!;
  return { connection, scope: { purpose: 'disposable-trial', ...trial, expiresAt: raw.expiresAt } };
}
