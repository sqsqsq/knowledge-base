import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { archiveName, buildRoles, makeCandidate, prepareLockedCache, roles, sourceArchive } from './transfer/build.mjs';
import { checkChecksums, digest, inventory, realDirectory, requireThat, run, storeDirectory,
  tempAt, unzip, within, writeChecksums, writeJson, zipFiles } from './transfer/fs.mjs';
import { checkout, committedTree, git, importSource, ref, repository, snapshotPath, sourceSnapshot } from './transfer/git.mjs';
import { parseFlags } from './transfer/options.mjs';

const usage = 'npm run package:transfer -- --cache <approved npm cache> [--commit <C>] [--out <absolute directory>] [--stage <absolute directory>]';
const options = parseFlags(process.argv.slice(2), ['cache', 'commit', 'out', 'stage'], ['help']);
if (options.help) {
  console.log(usage);
  process.exit(0);
}
try {
  const repo = repository(dirname(dirname(fileURLToPath(import.meta.url))));
  const cache = realDirectory(options.cache ?? '');
  const outputParent = resolve(options.out ?? join(repo, 'dist', 'releases'));
  const stageParent = resolve(options.stage ?? tmpdir());
  requireThat(!within(repo, stageParent), 'Use a staging directory outside the development repository.');
  const commit = ref(repo, options.commit ?? 'HEAD');
  requireThat(commit, 'Provide a real local Git commit.');
  await tempAt(stageParent, async stage => {
    const paths = committedTree(repo, commit);
    requireThat(paths.every(([path]) => snapshotPath(path)), 'Commit contains paths outside the cross-network source allowlist.');
    const source = checkout(repo, commit, stage);
    const files = sourceSnapshot(source, paths);
    const pack = join(stage, 'transfer');
    const maintenance = join(pack, 'maintenance');
    const tools = join(maintenance, 'tools');
    const candidate = join(pack, 'candidate');
    const trial = join(pack, 'trial');
    const suite = join(maintenance, 'suite');
    for (const dir of [tools, candidate, trial, suite]) mkdirSync(dir, { recursive: true });

    const smallCache = join(stage, 'small-cache');
    const cacheManifest = prepareLockedCache(source, cache, smallCache);
    const cacheZip = join(maintenance, 'npm-cache.zip');
    zipFiles(smallCache, Object.keys(inventory(smallCache)), cacheZip, stage);
    const coldCache = join(stage, 'cold-cache');
    unzip(cacheZip, coldCache);
    const built = buildRoles(source, stage, coldCache, true, commit);
    const identity = { version: built.version, source: built.source };
    const sourceZip = join(maintenance, sourceArchive(identity));
    zipFiles(source, Object.keys(files), sourceZip, stage);
    const extracted = join(stage, 'extracted-source');
    unzip(sourceZip, extracted);
    requireThat(JSON.stringify(sourceSnapshot(extracted, paths)) === JSON.stringify(files),
      'Source ZIP does not preserve fresh checkout bytes and paths.');

    const roundtrip = join(stage, 'receive-fixture');
    mkdirSync(roundtrip);
    git(roundtrip, ['init', '--quiet', '--initial-branch=release-fixture', '--template=']);
    git(roundtrip, ['config', 'user.name', 'KB transfer roundtrip']);
    git(roundtrip, ['config', 'user.email', 'kb-roundtrip@example.invalid']);
    await importSource({ repo: roundtrip, source: identity, files, extracted, stage, apply: true });
    const manifest = makeCandidate(candidate, { ...built, cacheContentSha256: cacheManifest }, identity, 'transfer');
    writeJson(join(maintenance, 'source.json'), { format: 1, ...identity, files,
      lockSha256: built.lock, npmCacheSha256: digest(cacheZip), npmCacheContentSha256: cacheManifest });

    copyFileSync(join(source, 'scripts', 'site-build.mjs'), join(maintenance, 'site-build.mjs'));
    const committedTools = join(source, 'scripts', 'transfer');
    for (const filename of ['start.mjs', 'options.mjs', 'fs.mjs', 'git.mjs', 'build.mjs', 'receive.mjs', 'publish.mjs', 'graph.mjs']) {
      copyFileSync(join(committedTools, filename), join(tools, filename));
    }
    copyFileSync(join(committedTools, 'start.cmd'), join(pack, 'start.cmd'));
    const enterpriseTools = join(source, 'scripts', 'enterprise');
    for (const filename of ['local-trial.mjs', 'suite-reader.mjs', 'graph-trial.mjs', 'graph-trial.example.json']) {
      copyFileSync(join(enterpriseTools, filename), join(trial, filename));
    }
    copyFileSync(join(enterpriseTools, 'consumer.mjs'), join(suite, 'consumer.mjs'));
    const manual = readFileSync(join(source, 'docs', 'enterprise', 'receive.md'), 'utf8')
      .replace(/^> 这是拟随跨网 ZIP 发放的根目录 README 模板。.*\n\n/m, '');
    writeFileSync(join(pack, 'README.md'), manual);
    writeChecksums(pack);

    const versionDirectory = built.version + '-' + built.source.fingerprint;
    const filename = 'kb-enterprise-' + built.version + '-transfer.zip';
    const output = await storeDirectory(outputParent, versionDirectory, async pending => {
      for (const edition of ['standard', 'enterprise']) {
        for (const role of roles) {
          const file = archiveName(role, edition);
          copyFileSync(join(built.directory, file), join(pending, file));
        }
      }
      const archive = join(pending, filename);
      zipFiles(pack, Object.keys(inventory(pack)), archive, stage);
      const received = join(stage, 'received');
      unzip(archive, received);
      checkChecksums(received);
      run(process.execPath, [join(received, 'maintenance', 'tools', 'start.mjs'), 'trial', 'local'], { cwd: stage });
    });
    const archive = join(output, filename);
    console.log(JSON.stringify({ state: 'transport', archive, sha256: digest(archive), ...identity,
      candidateSha256: digest(join(candidate, 'candidate.json')), roles: Object.keys(built.metadata),
      localTrial: 'completed', sourceRoundTrip: 'verified', toolchain: manifest.toolchain }, null, 2));
  });
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
