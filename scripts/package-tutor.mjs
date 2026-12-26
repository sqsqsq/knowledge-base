// The optional teaching template and the isolated training installation are separate artifacts.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { packageAccess } from './package-access.mjs';
import { sha256 } from './release.mjs';

const tar = (...args) => execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), args);
const skill = 'kb-tutor';
const entries = ['SKILL.md', 'agents/openai.yaml', 'references/kb-access.md'];
const zip = (file, base, files) => tar('--options', 'zip:hdrcharset=UTF-8', '-a', '-cf', file, '-C', base, ...files);

export async function packageTutor(destination) {
  const output = resolve(destination);
  mkdirSync(output, { recursive: true });
  const template = join(output, 'kb-tutor.zip');
  const demo = join(output, 'kb-tutor-demo.zip');
  const tmp = mkdtempSync(join(tmpdir(), 'kb-tutor-'));
  try {
    const root = join(tmp, 'demo');
    const access = join(root, 'access');
    const data = join(root, 'material');
    mkdirSync(access, { recursive: true });
    mkdirSync(join(data, 'kb'), { recursive: true });
    zip(template, 'skills', entries.map(name => skill + '/' + name));
    const local = join(root, '.codex', 'skills');
    mkdirSync(local, { recursive: true });
    tar('-xf', template, '-C', local);
    tar('-xf', packageAccess(tmp), '-C', access);
    const { renderRecord } = await import(pathToFileURL(join(access, 'kit/adapters/records/read/codec.mjs')).href);
    const sources = 'examples/tutor';
    const records = JSON.parse(readFileSync(join(sources, 'library.json'), 'utf8'));
    const files = records.map(record => {
      const path = 'kb/' + record.id + '.md';
      const text = renderRecord(record);
      writeFileSync(join(data, path), text, { flag: 'wx' });
      return { path, sha256: sha256(text) };
    });
    const snapshot = 'demo-' + sha256(JSON.stringify(files)).slice(0, 12);
    const target = { id: 'library', root: '../material', snapshot, files };
    writeFileSync(join(access, 'kb.targets.json'), JSON.stringify({ format: 1, targets: [target] }, null, 2) + '\n');
    const excerpts = records.filter(row => row.type === 'Evidence').map(row =>
      '## ' + row.name + ' · ' + row.version + ' · ' + row.location + '\n\n' + row.scope);
    writeFileSync(join(root, '课堂摘录.md'), [
      '# 独立练习材料（虚构）', '仅供本次演练，不能用作真实机构的业务依据。材料版本 ' + snapshot + '。',
      ...excerpts,
    ].join('\n\n') + '\n');
    copyFileSync(join(sources, 'agent-entry.md'), join(root, 'AGENTS.md'));
    copyFileSync(join(sources, '体验说明.md'), join(root, '体验说明.md'));
    zip(demo, root, ['AGENTS.md', '体验说明.md', '课堂摘录.md', '.codex', 'access', 'material']);
    return { template, demo };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  console.log(await packageTutor('dist'));
}
