import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { packageTutor } from '../scripts/package-tutor.mjs';

test('a portable tutor has no course dependency; only the demo binds a readable snapshot', async t => {
  const work = mkdtempSync(join(tmpdir(), 'tutor-test-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const { template, demo } = await packageTutor(work);
  const unpack = (file, name) => {
    const dir = join(work, name);
    mkdirSync(dir);
    execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', file, '-C', dir]);
    return dir;
  };
  const clean = unpack(template, 'template');
  const trial = unpack(demo, '学习 体验');
  const paths = readdirSync(clean, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name).slice(clean.length + 1).replaceAll('\\', '/'));
  assert.deepEqual(paths.sort(), ['kb-tutor/SKILL.md', 'kb-tutor/agents/openai.yaml', 'kb-tutor/references/kb-access.md']);
  for (const path of paths) {
    const source = readFileSync(join('skills', path));
    assert.deepEqual(readFileSync(join(clean, path)), source);
    assert.deepEqual(readFileSync(join(trial, '.codex/skills', path)), source);
  }

  const access = join(trial, 'access');
  const config = join(access, 'kb.targets.json');
  const settings = JSON.parse(readFileSync(config, 'utf8'));
  const [target] = settings.targets;
  const ask = (op, params = {}) => JSON.parse(execFileSync(process.execPath, [join(access, 'kit/cli/kb-access.mjs')], {
    cwd: clean, encoding: 'utf8', input: JSON.stringify({ v: 1, requestId: op, target: target.id, op, ...params }),
  }));
  const { snapshot, items } = ask('list');
  assert.equal(snapshot, target.snapshot);
  assert.ok(items.length > 1);
  const excerpt = readFileSync(join(trial, '课堂摘录.md'), 'utf8');
  assert.ok(excerpt.includes(snapshot));
  const citations = new Set();
  for (const { object } of items) {
    const page = ask('page', { object, snapshot });
    assert.equal(page.status, 'ok');
    assert.ok(page.items[0].clauses.length);
    for (const clause of page.items[0].clauses) {
      assert.ok(clause.evidence.length);
      for (const ref of clause.evidence) citations.add(ref);
    }
  }
  for (const ref of citations) {
    const result = ask('evidence', { ref, snapshot });
    assert.equal(result.status, 'ok');
    for (const line of result.items[0].content.split('\n')) assert.ok(excerpt.includes(line));
  }

  target.allowed = [];
  writeFileSync(config, JSON.stringify(settings));
  const restricted = ask('page', { snapshot, object: items[0].object });
  assert.equal(restricted.status, 'partial');
  assert.deepEqual(restricted.items, []);
});
