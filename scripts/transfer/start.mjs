import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { graphCommand } from './graph.mjs';
import { cleanEnv, makeDirectory, realDirectory, repoDirectory, requireThat, run, tempAt, toolchain, writeJson } from './fs.mjs';
import { importSource, repository } from './git.mjs';
import { parseFlags } from './options.mjs';
import { checkFormal, publish } from './publish.mjs';
import { chosenCandidate, describeStatus, extractSource, localRoot, LocalTrialUnavailable, localTrialPrerequisites, rebuild, releaseNumber, selectCandidate, transport,
  transportCandidate, trialPair } from './receive.mjs';

const commands = {
  doctor: 'doctor [graph]',
  status: 'status [--repo <path>]',
  trial: 'trial local|graph [--repo <path> --candidate <R>] [--allow-trial-write]',
  diff: 'diff --repo <path>',
  import: 'import --repo <path> [--commit-standard] [--accept-readme] [--previous-import <verified I>]',
  rebuild: 'rebuild --repo <path> --ref <standard or integrated commit> [--cache <approved local npm cache for integrated commit>]',
  candidate: 'candidate --repo <path> --source transfer|internal --release <R> [--apply]',
  check: 'check (--repo <path> --candidate <R> | --repo <path> --released <R> | --release-dir <path>)',
  publish: 'publish --repo <path> --release <R> --approval <absolute JSON path> [--apply] [--allow-original-integration]',
};

const values = {
  doctor: [], status: ['repo'], trial: ['repo', 'candidate'], diff: ['repo'],
  import: ['repo', 'previous-import'], rebuild: ['repo', 'ref', 'cache'],
  candidate: ['repo', 'source', 'release'], check: ['repo', 'candidate', 'released', 'release-dir'],
  publish: ['repo', 'release', 'approval'],
};
const switches = {
  trial: ['allow-trial-write'], import: ['accept-readme', 'commit-standard'],
  candidate: ['apply'], publish: ['apply', 'allow-original-integration'],
};

const defaultRoot = fileURLToPath(new URL('../../', import.meta.url));
const fallbackTrial = fileURLToPath(new URL('../enterprise/local-trial.mjs', import.meta.url));

function capability(check) {
  try { return { available: true, ...check() }; }
  catch (error) { return { available: false, reason: error.message }; }
}

async function checkCommand(root, options, repo) {
  const modes = [options.candidate, options.released, options['release-dir']].filter(Boolean);
  requireThat(modes.length === 1 && (repo ? !options['release-dir'] : options['release-dir']), commands.check);
  if (options.candidate) {
    const candidate = chosenCandidate(repo, options.candidate);
    const local = makeDirectory(localRoot(root), 'runs');
    return tempAt(local, async stage => ({
      result: 'candidate_checked', ...candidate.data, siteModules: candidate.manifest.siteModules ?? [],
      trial: await trialPair(root, candidate.directory, candidate.manifest, stage, fallbackTrial),
    }));
  }
  const directory = realDirectory(options['release-dir'] ?? repoDirectory(repo, 'dist', 'releases', releaseNumber(options.released)));
  // A new machine can check a taken-back formal set independently of a repository or npm.
  const formal = checkFormal(root, directory, repo);
  if (options.released) requireThat(formal.report.release === options.released, 'Formal receipt has a different release number.');
  const stage = repo ? localRoot(root) : tmpdir();
  const checked = { release: formal.report.release, source: formal.report.source,
    candidateSha256: formal.report.candidateSha256, approval: formal.approvalStatus,
    siteModules: formal.report.siteModules ?? [], archive: 'unverified', installation: 'unverified' };
  return tempAt(stage, async runDir => {
    try {
      const trial = await trialPair(root, directory, formal.candidate, runDir, fallbackTrial);
      return { result: 'formal_files_checked', ...checked, trial };
    } catch (error) {
      if (!(error instanceof LocalTrialUnavailable)) throw error;
      return { result: 'unavailable', ...checked, formalFilesChecked: true,
        trial: { mode: 'local', status: 'unavailable', reason: error.message } };
    }
  });
}

async function execute(command, mode, options) {
  requireThat(process.versions.node.startsWith('24.'), 'Set KB_NODE_EXE to an approved Node 24 executable.');
  const root = realDirectory(options.root ?? defaultRoot);
  const repo = options.repo ? repository(options.repo) : null;
  if (repo) requireThat(repo !== root, 'Select a separate target Git repository.');
  if (command === 'check' && options['release-dir']) return checkCommand(root, options, repo);
  if (['diff', 'import', 'rebuild', 'candidate', 'publish', 'check'].includes(command)) requireThat(repo, commands[command]);
  const delivery = transport(root, command === 'rebuild');
  const { source } = delivery;
  if (command === 'doctor') {
    if (mode === 'graph') return graphCommand(root, {
      directory: transportCandidate(root), manifest: delivery.candidate,
    }, 'doctor');
    const prerequisites = capability(() => localTrialPrerequisites(root));
    const local = localRoot(root);
    const configuration = join(local, 'trial.json');
    if (!existsSync(configuration)) writeFileSync(configuration, '{\n  "graph": {}\n}\n', { flag: 'wx' });
    const offline = capability(() => {
      requireThat(existsSync(delivery.cache), 'Offline cache is missing.');
      const tool = toolchain();
      return { node: process.versions.node, platform: tool.platform,
        npm: run(tool.node, [tool.npm, '--version'], { cwd: local, env: cleanEnv() }).trim() };
    });
    return { result: 'checked', version: source.version, trial: prerequisites,
      rebuild: prerequisites.available ? offline : prerequisites,
      graph: { status: 'not_checked', command: 'start.cmd doctor graph', example: 'trial/graph-trial.example.json' }, configuration };
  }
  if (command === 'status') {
    return repo ? describeStatus(repo, source) : { result: 'transport_only', ...source.source,
      version: source.version, next: 'Run trial local. Supply a local Git repository only when ready to import.',
      approval: 'unverified', archive: 'unverified', installation: 'unverified' };
  }
  if (command === 'check') return checkCommand(root, options, repo);
  if (command === 'trial') {
    requireThat(!!options.candidate === !!repo, 'Supply --repo and --candidate together when checking an internal candidate.');
    const selected = repo ? chosenCandidate(repo, options.candidate) :
      { directory: transportCandidate(root), manifest: delivery.candidate };
    if (mode === 'graph') return graphCommand(root, selected, 'trial', options['allow-trial-write']);
    requireThat(!options['allow-trial-write'], '--allow-trial-write only applies to graph mode.');
    const stage = mkdtempSync(join(makeDirectory(localRoot(root), 'runs'), 'trial-'));
    const outcome = await trialPair(root, selected.directory, selected.manifest, stage, fallbackTrial);
    const receipt = join(stage, 'trial-result.json');
    writeJson(receipt, outcome);
    return { result: 'local_trial_completed', receipt, ...outcome };
  }
  const stageParent = localRoot(root);
  return tempAt(stageParent, async stage => {
    if (command === 'diff' || command === 'import') return importSource({
      repo, source, files: source.files, extracted: extractSource(delivery, stage), stage,
      apply: options['commit-standard'], acceptReadme: options['accept-readme'], previousImport: options['previous-import'],
    });
    if (command === 'rebuild') {
      requireThat(options.ref, commands.rebuild);
      return rebuild(root, repo, delivery, options.ref, stage, options.cache);
    }
    if (command === 'candidate') return selectCandidate(root, repo, delivery, options.source, options.release, options.apply, stage);
    return publish(root, repo, delivery, options, stage);
  });
}

try {
  const [command = '--help', ...args] = process.argv.slice(2);
  if (command === '--help' || commands[command] && args.includes('--help')) {
    console.log(command === '--help' ? Object.values(commands).join('\n') : commands[command]);
    if (command === 'doctor' || command === 'trial') console.log(
      'For graph health, set graph.baseUrl in local/trial.json to the approved address, then run start.cmd doctor graph. ' +
      'For a disposable graph trial, use trial/graph-trial.example.json. Supply the approved target, audience and authorization; ' +
      'preview is the default. Loading requires an unexpired approval, an empty exclusive target and --allow-trial-write. '+
      'Repeat with the original configuration to reconcile the same write run. Use a separate approved empty target for a new run.');
    if (command === 'publish') console.log('Set KB_RELEASE_TRUST_KEY to the independently provisioned Ed25519 public key PEM. '+
      'Use the authority-issued JSON and its raw 64-byte detached signature in <approval.json>.sig. '+
      'The signed record must bind format=1, action=release-software, an approval id, product, edition, release, version, '+
      'source, candidateSha256 and scope.modes=[sqlite] with the approved scope.audiences.');
  } else {
    requireThat(Object.hasOwn(commands, command), 'Unknown command. Use start.cmd --help.');
    let mode;
    if (['trial', 'doctor'].includes(command) && !args[0]?.startsWith('--')) mode = args.shift();
    requireThat(command !== 'trial' || ['local', 'graph'].includes(mode), commands.trial);
    requireThat(command !== 'doctor' || !mode || mode === 'graph', commands.doctor);
    const options = parseFlags(args, [...values[command], 'root'], switches[command] ?? []);
    const result = await execute(command, mode, options);
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = ({ unavailable: 5, denied: 3, limited: 4, invalid_arguments: 2, failed: 1 })[result.result] ?? 0;
  }
} catch (error) {
  if (error instanceof LocalTrialUnavailable) {
    console.log(JSON.stringify({ result: 'unavailable', mode: 'local', reason: error.message }));
    process.exitCode = 5;
  } else {
    console.error(error.message);
    process.exitCode = 1;
  }
}
