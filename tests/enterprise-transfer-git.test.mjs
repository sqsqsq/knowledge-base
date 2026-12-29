import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inventory, tempAt } from '../scripts/transfer/fs.mjs';
import { integration } from '../scripts/transfer/receive.mjs';
import { git, importSource, mainlineState, ref, repository, statusGit } from '../scripts/transfer/git.mjs';

function makeRepository(parent, name) {
  const root = join(parent, name);
  mkdirSync(root);
  git(root, ['init', '-q', '--initial-branch=company', '--template=']);
  git(root, ['config', 'user.name', 'Fixture owner']);
  git(root, ['config', 'user.email', 'test@example.invalid']);
  return root;
}

function makeSource(parent, version, newer = false) {
  const extracted = join(parent, 'source-' + version);
  mkdirSync(extracted);
  mkdirSync(join(extracted, 'src'));
  writeFileSync(join(extracted, '.gitattributes'), '* text=auto eol=lf\n*.cmd text eol=crlf\n');
  writeFileSync(join(extracted, '.gitignore'), '/config/\n/dist/\n');
  writeFileSync(join(extracted, 'README.md'), '# Standard\n');
  writeFileSync(join(extracted, 'src', '启动.cmd'), '@echo off\r\n');
  writeFileSync(join(extracted, 'src', newer ? 'replacement.mjs' : 'removed.mjs'), 'export const actual = ' + (newer ? 2 : 1) + ';\n');
  return { extracted, source: { version, source: {
    commit: (newer ? 'b' : 'a').repeat(40), fingerprint: (newer ? 'd' : 'c').repeat(64),
  } }, files: Object.fromEntries(Object.entries(inventory(extracted)).map(([path, sha256]) => [path, { mode: '100644', sha256 }])) };
}

const importAt = (base, repo, source, options = {}) =>
  tempAt(base, stage => importSource({ repo, ...source, stage, ...options }));

test('T15/T20: empty import, Git upgrades and history repair preserve the selected worktree', () =>
  tempAt(tmpdir(), async base => {
    const repo = makeRepository(base, '项目 workspace');
    const first = makeSource(base, '1.0.0');
    const next = makeSource(base, '1.2.0', true);
    const preview = await importAt(base, repo, first);
    assert.equal(preview.result, 'import_preview');
    assert.equal(preview.branch, 'company');
    assert.equal(ref(repo, 'standard'), null);
    const initial = await importAt(base, repo, first, { apply: true });
    assert.equal(initial.result, 'imported');
    assert.equal(ref(repo, 'HEAD'), null);
    assert.equal(statusGit(repo, '1.0.0').record.mainline, 'company');
    assert.equal(ref(repo, 'refs/tags/import/v1.0.0'), initial.importCommit);
    assert.equal(existsSync(join(repo, 'README.md')), false);
    assert.equal((await importAt(base, repo, first, { apply: true })).result, 'already_imported');
    await assert.rejects(importAt(base, repo, next, { apply: true }), /Finish integrating/);
    git(repo, ['switch', '-q', '-C', 'company', 'standard']);

    mkdirSync(join(repo, 'config'));
    const config = join(repo, 'config', 'private.json');
    writeFileSync(config, '{"retain":true}');
    mkdirSync(join(repo, 'site'));
    const runtime = join(repo, 'site', 'private.mjs');
    writeFileSync(runtime, 'export const privateValue = 1;\n');
    git(repo, ['add', '--', 'site']);
    git(repo, ['commit', '-qm', 'Reviewed integration adds approved private module']);
    const formerHead = ref(repo, 'HEAD');
    git(repo, ['switch', '-q', '-c', 'feature']);
    await assert.rejects(importAt(base, repo, next, { apply: true }), /repository mainline company/);
    git(repo, ['switch', '-q', 'company']);

    git(repo, ['update-ref', '-d', 'refs/tags/import/v1.0.0']);
    assert.equal(statusGit(repo, '1.0.0').missingImportTag, true);
    const tagRepair = await importAt(base, repo, next, { apply: true, previousImport: initial.importCommit });
    assert.equal(tagRepair.result, 'restored');
    git(repo, ['update-ref', '-d', 'refs/heads/standard']);
    await assert.rejects(importAt(base, repo, next), /Recover standard/);
    const branchRepair = await importAt(base, repo, next, { apply: true, previousImport: initial.importCommit });
    assert.equal(branchRepair.result, 'restored');
    assert.equal(ref(repo, 'standard'), initial.importCommit);
    git(repo, ['symbolic-ref', 'refs/heads/standard', 'refs/heads/company']);
    await assert.rejects(importAt(base, repo, next, { apply: true }), /requires direct standard/);
    assert.equal(ref(repo, 'HEAD'), formerHead);
    git(repo, ['symbolic-ref', '--delete', 'refs/heads/standard']);
    git(repo, ['update-ref', 'refs/heads/standard', initial.importCommit]);

    const delta = await importAt(base, repo, next);
    assert.deepEqual(delta.differences.deleted, ['src/removed.mjs']);
    assert.deepEqual(delta.differences.added, ['src/replacement.mjs']);
    const upgrade = await importAt(base, repo, next, { apply: true });
    assert.equal(ref(repo, upgrade.importCommit + '^'), initial.importCommit);
    assert.equal(ref(repo, 'HEAD'), formerHead);
    assert.equal(readFileSync(config, 'utf8'), '{"retain":true}');
    assert.equal(readFileSync(runtime, 'utf8'), 'export const privateValue = 1;\n');
    assert.equal(existsSync(join(repo, 'src', 'removed.mjs')), true);
    assert.match(git(repo, ['ls-tree', '-r', '--name-only', 'standard']), /replacement\.mjs/);
    assert.doesNotMatch(git(repo, ['ls-tree', '-r', '--name-only', 'standard']), /removed\.mjs|private\.mjs/);

    const foreign = { ...next, source: { ...next.source, source: { ...next.source.source, commit: 'e'.repeat(40) } } };
    await assert.rejects(importAt(base, repo, foreign, { apply: true }), /different source snapshot/);
    assert.equal(ref(repo, 'standard'), upgrade.importCommit);
    git(repo, ['merge', '--no-edit', 'standard']);
    assert.equal(existsSync(join(repo, 'src', 'removed.mjs')), false);
    assert.equal(readFileSync(config, 'utf8'), '{"retain":true}');
    assert.ok(existsSync(runtime));
  }));

test('T20: unrelated content, ordinary directories and dirty initial worktrees stop before writing refs', () =>
  tempAt(tmpdir(), async base => {
    const source = makeSource(base, '1.0.0');
    assert.throws(() => repository(base), /exact root/);
    const repo = makeRepository(base, 'just-readme');
    assert.throws(() => repository(join(repo, '.git')), /exact root/);
    const readme = join(repo, 'README.md');
    writeFileSync(readme, '# Scaffold for a new project\n');
    git(repo, ['add', '--', 'README.md']);
    git(repo, ['commit', '-qm', 'Initial platform README']);
    const original = ref(repo, 'HEAD');
    writeFileSync(join(repo, 'untracked.txt'), 'keep');
    await assert.rejects(importAt(base, repo, source, { apply: true, acceptReadme: true }), /clean attached/);
    git(repo, ['add', '--', 'untracked.txt']);
    git(repo, ['commit', '-qm', 'Existing project adds another file']);
    await assert.rejects(importAt(base, repo, source, { apply: true, acceptReadme: true }), /existing project/);
    assert.equal(ref(repo, 'standard'), null);

    const placeholder = makeRepository(base, 'platform-readme');
    writeFileSync(join(placeholder, 'README.md'), '# Scaffold for a new project\n');
    git(placeholder, ['add', '--', 'README.md']);
    git(placeholder, ['commit', '-qm', 'Initial platform README']);
    const parent = ref(placeholder, 'HEAD');
    const plan = await importAt(base, placeholder, source);
    assert.equal(plan.readme.previous, '# Scaffold for a new project\n');
    await assert.rejects(importAt(base, placeholder, source, { apply: true }), /accept-readme/);
    const result = await importAt(base, placeholder, source, { apply: true, acceptReadme: true });
    assert.equal(ref(placeholder, result.importCommit + '^'), parent);
    assert.equal(ref(placeholder, 'HEAD'), parent);
    assert.equal(readFileSync(join(placeholder, 'README.md'), 'utf8'), '# Scaffold for a new project\n');
    assert.notEqual(ref(repo, 'HEAD'), original);
  }));

test('T19: Git roundtrip rejects a wrong launcher line ending before publishing any import ref', () =>
  tempAt(tmpdir(), async base => {
    const source = makeSource(base, '1.0.0');
    const launcher = 'src/启动.cmd';
    writeFileSync(join(source.extracted, launcher), '@echo off' + String.fromCharCode(10));
    source.files[launcher].sha256 = inventory(source.extracted)[launcher];
    const repo = makeRepository(base, '接收 path');
    await assert.rejects(importAt(base, repo, source, { apply: true }), /differs from its actual Git checkout/);
    assert.equal(ref(repo, 'HEAD'), null);
    assert.equal(ref(repo, 'standard'), null);
    assert.equal(ref(repo, 'refs/tags/import/v1.0.0'), null);
  }));

test('T20/T21: Git origin mainline agrees for README import, upgrade, and release selection', () =>
  tempAt(tmpdir(), async base => {
    const origin = makeRepository(base, 'platform origin');
    writeFileSync(join(origin, 'README.md'), '# Platform placeholder\n');
    git(origin, ['add', 'README.md']);
    git(origin, ['commit', '-qm', 'Platform README']);
    const repo = join(base, 'receiver');
    git(base, ['clone', '-q', '--', origin, repo]);
    git(repo, ['config', 'user.name', 'Fixture owner']);
    git(repo, ['config', 'user.email', 'test@example.invalid']);
    const first = makeSource(base, '1.0.0');
    const second = makeSource(base, '1.2.0', true);

    git(repo, ['switch', '-qc', 'kb-import']);
    assert.equal(statusGit(repo, '1.0.0').mainline, 'company');
    await assert.rejects(importAt(base, repo, first, { apply: true, acceptReadme: true }), /mainline company/);
    assert.equal(ref(repo, 'standard'), null);
    git(repo, ['switch', '-q', 'company']);
    const imported = await importAt(base, repo, first, { apply: true, acceptReadme: true });

    // Recreate a pre-fix import record from the same tree with the wrong branch name.
    const message = git(repo, ['show', '-s', '--format=%B', imported.importCommit])
      .replace('"mainline":"company"', '"mainline":"kb-import"');
    const tree = git(repo, ['rev-parse', imported.importCommit + '^{tree}']).trim();
    const old = git(repo, ['commit-tree', tree, '-p', ref(repo, 'HEAD'), '-m', message]).trim();
    git(repo, ['update-ref', 'refs/heads/standard', old]);
    git(repo, ['update-ref', 'refs/tags/import/v1.0.0', old]);
    git(repo, ['merge', '-q', '--ff-only', 'standard']);
    assert.equal(statusGit(repo, '1.0.0').record.mainline, 'kb-import');
    assert.equal(mainlineState(repo, old).mainline, 'company');
    assert.equal(integration(repo, old).chosen, old);

    git(repo, ['switch', '-q', '--detach', old]);
    assert.equal(statusGit(repo, '1.0.0').branch, null);
    assert.equal(statusGit(repo, '1.0.0').mainline, 'company');
    assert.throws(() => integration(repo, old), /integrated mainline/);
    git(repo, ['switch', '-q', 'kb-import']);
    assert.throws(() => integration(repo, old), /integrated mainline/);
    await assert.rejects(importAt(base, repo, second, { apply: true }), /mainline company/);
    git(repo, ['switch', '-q', 'company']);
    const upgrade = await importAt(base, repo, second, { apply: true });
    assert.equal(ref(repo, upgrade.importCommit + '^'), old);
    assert.equal(statusGit(repo, '1.2.0').record.mainline, 'company');
  }));
