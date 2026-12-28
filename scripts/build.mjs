import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { release } from './release.mjs';

export function checkAccessKit(kit) {
  const production = [
    /^(?:api|ports)\/(?:workspace|conventions\.|convention-)|^api\/(?:handoff-workspace|index(?:-build)?)\./,
    /(?:^|\/)(?:use-check|try-read)(?:[./-]|$)|^adapters\/providers\/candidate\./,
    /^publication\//,
    /^(?:api|ports|knowledge)\/convention-collaboration[/.]/,
    /^cli\/(?!kb-access\.)/,
    /^app\/(?!consumption\/)/,
    /^adapters\/(?!providers\/|index\/read[/.]|records\/read[/.])/,
    /^knowledge\/(?:reconstruction|conventions)\//,
    /^investigation\/(?:item|incremental)\./,
    /(?:typescript\.cjs|\.py|\.sqlite)$/,
  ];
  const kitFiles = readdirSync(kit, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile());
  for (const entry of kitFiles) {
    const path = relative(kit, join(entry.parentPath, entry.name)).split(sep).join('/');
    if (production.some(pattern => pattern.test(path))) {
      throw new Error('Production file reached the read-only package: ' + path);
    }
  }
}

export function compile(output, project = 'tsconfig.json', metadata = release(project === 'tsconfig.json', 'build')) {
  const workspace = project === 'tsconfig.json';
  execFileSync(process.execPath, [
    'node_modules/typescript/bin/tsc', '--project', project, '--outDir', join(output, 'kit'),
  ], { stdio: 'inherit' });
  if (!workspace) checkAccessKit(join(output, 'kit'));
  const vendor = join(output, 'kit/vendor');
  mkdirSync(vendor, { recursive: true });
  const yaml = join(vendor, 'yaml');
  mkdirSync(yaml, { recursive: true });
  cpSync('node_modules/yaml/dist', join(yaml, 'dist'), {
    recursive: true, filter: path => !path.endsWith('.d.ts') && !path.endsWith('cli.mjs'),
  });
  copyFileSync('node_modules/yaml/package.json', join(yaml, 'package.json'));
  copyFileSync('node_modules/yaml/LICENSE', join(yaml, 'LICENSE'));
  const rules = join(output, 'kit/rules');
  mkdirSync(rules, { recursive: true });
  for (const name of ['shared', 'conditions', 'comparison', 'links', 'index', 'plan', 'modeling']) {
    copyFileSync('rules/' + name + '.mjs', join(rules, name + '.mjs'));
  }
  const catalog = JSON.parse(readFileSync('rules/catalog.json', 'utf8'));
  for (const card of Object.values(catalog)) delete card.contrast;
  writeFileSync(join(rules, 'catalog.json'), JSON.stringify(catalog, null, 2) + '\n');
  writeFileSync(join(output, workspace ? 'kit/version.json' : 'release.json'), JSON.stringify(metadata, null, 2) + '\n');
  return metadata;
}

export function buildWorkspace(output, metadata = release(true, 'build')) {
  compile(output, 'tsconfig.json', metadata);
  copyFileSync('src/cli/kb.cmd', join(output, 'kb.cmd'));
  copyFileSync('src/cli/kb-index.cmd', join(output, 'kit/cli/kb-index.cmd'));
  copyFileSync('src/adapters/syntax.py', join(output, 'kit/adapters/syntax.py'));
  const vendor = join(output, 'kit/vendor');
  copyFileSync('node_modules/typescript/lib/typescript.js', join(vendor, 'typescript.cjs'));
  for (const notice of ['LICENSE.txt', 'ThirdPartyNoticeText.txt']) {
    copyFileSync(join('node_modules/typescript', notice), join(vendor, notice));
  }
  const workspaceDocs = 'skills/workspace';
  const rootDocs = new Set(['使用说明.md', 'AGENTS.md']);
  for (const name of rootDocs) {
    copyFileSync(join(workspaceDocs, name), join(output, name));
  }
  const guideRoot = join(output, '.agents/kb');
  mkdirSync(guideRoot, { recursive: true });
  const guides = new Set(['guide.md', 'conventions.md']);
  for (const entry of readdirSync(workspaceDocs, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.md') && !rootDocs.has(entry.name)) guides.add(entry.name);
  }
  for (const name of guides) copyFileSync(join(workspaceDocs, name), join(guideRoot, name));
  for (const host of ['claude', 'codex', 'dsh', 'pi']) {
    const skill = join(output, '.' + host, 'skills/kb/SKILL.md');
    mkdirSync(dirname(skill), { recursive: true });
    copyFileSync('hosts/kb.md', skill);
  }
  const prompt = join(output, '.pi/prompts/kb.md');
  mkdirSync(dirname(prompt), { recursive: true });
  writeFileSync(prompt, readFileSync('hosts/kb.md', 'utf8') + '\n用户请求\n\n$ARGUMENTS\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const output = 'dist/workspace';
  rmSync(output, { recursive: true, force: true });
  buildWorkspace(output);
}
