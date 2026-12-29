import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { candidateName, unpackPair, unpackRole } from './build.mjs';
import { digest, hash, makeDirectory, readJson, tempAt, writeJson } from './fs.mjs';
import { localRoot } from './receive.mjs';

const fallback = fileURLToPath(new URL('../enterprise/graph-trial.mjs', import.meta.url));
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && !!value.trim();
const failure = (result, reason) => ({ result, mode: 'graph', status: result, reason });

class InvalidGraphConfiguration extends Error {}

function graphConfiguration(file) {
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
    throw new InvalidGraphConfiguration('Use a regular local/trial.json file.');
  }
  let config;
  try { config = readJson(file); }
  catch { throw new InvalidGraphConfiguration('Use valid JSON in local/trial.json.'); }
  if (!object(config) || !object(config.graph) || config.graph.connection !== undefined && !object(config.graph.connection)) {
    throw new InvalidGraphConfiguration('Use a graph object and, for a scoped trial, a graph.connection object.');
  }
  const graph = config.graph;
  if ([graph, graph.connection ?? {}].some(row => 'authorization' in row || 'credentialEnv' in row)) {
    throw new InvalidGraphConfiguration('The trial configuration does not accept service credentials.');
  }
  const addresses = [graph.baseUrl, graph.connection?.baseUrl].filter(value => value !== undefined && value !== '');
  if (addresses.some(value => !text(value)) || new Set(addresses).size > 1) {
    throw new InvalidGraphConfiguration('Use one approved graph base URL.');
  }
  if (!addresses.length) return { graph };
  let endpoint;
  try { endpoint = new URL(addresses[0]); }
  catch { throw new InvalidGraphConfiguration('Use an absolute HTTP(S) graph base URL.'); }
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.pathname !== '/' ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new InvalidGraphConfiguration('Use an HTTP(S) origin without a path, credentials, query or fragment.');
  }
  return { graph, origin: endpoint.origin };
}

function trialScope(graph) {
  const trial = graph.connection?.trial;
  if (trial !== undefined && !object(trial)) throw new InvalidGraphConfiguration('Use one approved graph trial scope.');
  const fields = ['target', 'audience', 'approval'];
  if (fields.some(field => graph[field] !== undefined && trial?.[field] !== undefined && graph[field] !== trial[field])) {
    throw new InvalidGraphConfiguration('The trial must pin one approved graph target and audience.');
  }
  const [target, audience, approval] = fields.map(field => trial?.[field] ?? graph[field]);
  if ([target, audience, approval].every(text)) return { target, audience };
}

function stableBinding({ directory, manifest, data }, graph) {
  const configurationSha256 = hash(JSON.stringify(graph, (_, value) => object(value)
    ? Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right))) : value));
  return { format: 1, version: manifest.version, source: data?.source ?? manifest.source,
    release: data?.release ?? null, candidateSha256: digest(join(directory, candidateName)), configurationSha256 };
}

function recordedHealthFailure(receipt) {
  if (!lstatSync(receipt, { throwIfNoEntry: false })?.isFile()) return false;
  try {
    const report = readJson(receipt);
    return report?.beforeInitialization === true && report.diagnostic?.operation === 'health';
  } catch { return false; }
}

function canResumeBeforeInitialization(root) {
  const attempts = join(root, 'attempts');
  if (!lstatSync(attempts, { throwIfNoEntry: false })?.isDirectory() ||
      lstatSync(join(root, 'transport-result-before-attempts.json'), { throwIfNoEntry: false }) ||
      !recordedHealthFailure(join(root, 'transport-result.json'))) return false;
  const history = readdirSync(attempts, { withFileTypes: true });
  return history.length > 0 && history.every(entry => entry.isDirectory() &&
    recordedHealthFailure(join(attempts, entry.name, 'transport-result.json')));
}
function writeRun(local, origin, target, binding) {
  const id = hash(JSON.stringify([origin, target]));
  const root = join(makeDirectory(local, 'runs'), 'graph-write-' + id);
  const record = join(root, 'transport-binding.json');
  let resume = false;
  try { mkdirSync(root); }
  catch (error) { if (error.code !== 'EEXIST') throw error; resume = true; }
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) {
    return failure('limited', 'The existing local graph trial path is not a regular directory.');
  }
  let beforeInitialization = true;
  if (resume) {
    if (!lstatSync(record, { throwIfNoEntry: false })?.isFile() || !isDeepStrictEqual(readJson(record), binding)) {
      return failure('limited', 'This target is bound to a different or incomplete software or trial configuration.');
    }
    const trial = join(root, 'graph-trial');
    const started = lstatSync(trial, { throwIfNoEntry: false });
    beforeInitialization = !started;
    const recoverable = started ? started.isDirectory() &&
      lstatSync(join(trial, 'trial-run.json'), { throwIfNoEntry: false })?.isFile() : canResumeBeforeInitialization(root);
    if (!recoverable) {
      return failure('limited', 'The original write run has no recoverable trial state. Leave the target and any artifacts in place.');
    }
  } else {
    writeFileSync(record, JSON.stringify(binding, null, 2) + '\n', { flag: 'wx' });
  }
  return { root, beforeInitialization };
}

function graphError(error) {
  if (error.diagnostic?.operation === 'health') {
    const diagnostic = error.diagnostic;
    const result = error.status === 'denied' ? 'denied' : diagnostic.reason === 'oversize' ? 'limited' : 'unavailable';
    return { ...failure(result, diagnostic.reason), diagnostic };
  }
  const result = error instanceof InvalidGraphConfiguration || error.name === 'GraphTrialConfigError' ||
    /^(?:An approved disposable|Expected an absolute|The trial must pin|Invalid graph connection)/.test(error.message)
    ? 'invalid_arguments' : 'failed';
  return failure(result, error.message);
}

function beginAttempt(root) {
  const receipt = join(root, 'transport-result.json');
  const attempts = join(root, 'attempts');
  if (!lstatSync(attempts, { throwIfNoEntry: false }) && lstatSync(receipt, { throwIfNoEntry: false })?.isFile()) {
    // Retain the original bytes if upgrading from a transport that recorded only the latest receipt.
    try { writeFileSync(join(root, 'transport-result-before-attempts.json'), readFileSync(receipt), { flag: 'wx' }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  makeDirectory(root, 'attempts');
  return join(mkdtempSync(join(attempts, 'attempt-')), 'transport-result.json');
}

function saveResult(root, report, attemptReceipt) {
  const receipt = join(root, 'transport-result.json');
  if (attemptReceipt) writeJson(attemptReceipt, report);
  writeJson(receipt, report);
  return { ...report, receipt, ...(attemptReceipt && { attemptReceipt }) };
}
export async function graphCommand(root, selection, mode, allowTrialWrite = false) {
  const local = localRoot(root);
  const configuration = join(local, 'trial.json');
  if (!lstatSync(configuration, { throwIfNoEntry: false })) return failure('unavailable', 'graph_configuration_missing');

  try {
    const { graph, origin } = graphConfiguration(configuration);
    if (!origin) return failure('unavailable', 'graph_address_missing');
    const { directory, manifest, data } = selection;
    if (mode === 'doctor') return await tempAt(local, async stage => {
      const access = unpackRole(directory, manifest, stage, 'access');
      const role = pathToFileURL(join(access, 'kit/api/enterprise-access.mjs')).href;
      const { probeGraphHealth } = await import(role);
      if (!probeGraphHealth) return failure('unavailable', 'graph_health_not_installed');
      return { result: 'graph_checked', mode: 'graph', status: 'ok', scope: 'health-only',
        health: probeGraphHealth({ baseUrl: origin, timeoutMs: graph.connection?.timeoutMs,
          maxResponseBytes: graph.connection?.maxResponseBytes }) };
    });

    if (!graph.connection) return failure('unavailable', 'approved_trial_scope_missing');
    const scope = trialScope(graph);
    if (allowTrialWrite) {
      if (!scope) return failure('unavailable', 'approved_trial_scope_missing');
      if (graph.format !== 1 || !['loopback-trial', 'isolated-trial'].includes(graph.connection.mode) ||
          (graph.connection.mode === 'isolated-trial' && !graph.connection.trial)) {
        throw new InvalidGraphConfiguration('Use the approved format 1 isolated graph trial configuration.');
      }
      if (graph.exclusive !== true) return failure('limited', 'exclusive_trial_not_confirmed');
      if (graph.emptyTarget !== true) return failure('limited', 'empty_trial_target_not_confirmed');
      if (typeof graph.expiresAt !== 'string' || !(Date.parse(graph.expiresAt) > Date.now())) {
        return failure('limited', 'trial_approval_missing_or_expired');
      }
    }

    const packed = join(root, 'trial', 'graph-trial.mjs');
    const script = lstatSync(packed, { throwIfNoEntry: false })?.isFile() ? packed : fallback;
    if (!lstatSync(script, { throwIfNoEntry: false })?.isFile()) return failure('unavailable', 'graph_trial_not_installed');
    const engine = await import(pathToFileURL(script).href);
    const run = allowTrialWrite ? writeRun(local, origin, scope.target, stableBinding(selection, graph))
      : { root: mkdtempSync(join(makeDirectory(local, 'runs'), 'graph-preview-')) };
    if (!run.root) return run;
    const attemptReceipt = allowTrialWrite ? beginAttempt(run.root) : undefined;

    const report = await tempAt(local, async stage => {
      try {
        const pair = unpackPair(directory, manifest, stage);
        const outcome = await engine.trialGraph({ ...pair, runDir: run.root, configuration: graph, allowTrialWrite });
        const result = outcome.state === 'limited' ? (outcome.status === 'denied' ? 'denied' : 'limited') :
          outcome.status !== 'ok' ? (['unavailable', 'denied', 'limited'].includes(outcome.status) ? outcome.status : 'failed') :
            outcome.state === 'health_only' ? 'graph_checked' :
            outcome.state === 'preview' ? 'graph_trial_preview' : outcome.state === 'verified' ? 'graph_trial_verified' : 'failed';
        const status = ['limited', 'unavailable', 'denied', 'failed'].includes(result) ? result : 'ok';
        return { ...outcome, ...scope, result, status, ...(data && { softwareCandidate: data }) };
      } catch (error) {
        const outcome = graphError(error);
        if (run.beforeInitialization && outcome.diagnostic?.operation === 'health' &&
            !lstatSync(join(run.root, 'graph-trial'), { throwIfNoEntry: false })) {
          return { ...outcome, beforeInitialization: true };
        }
        return outcome;
      }
    });
    return saveResult(run.root, report, attemptReceipt);
  } catch (error) { return graphError(error); }
}
