import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const forms = [
  { id: 'handoff', question: '自助柜办理设备领用时保留哪种交付记录？', role: '交付人员', purpose: 'explain' },
  { id: 'unrelated', question: 'πλξφ', role: '业务人员', purpose: 'explain' },
];
export function ask(requestId = 'first', questions = forms) { return { op: 'ask', requestId, questions }; }
export function read(requestId, revision, query, questionId = 'handoff') {
  return { op: 'read', requestId, revision, questionId, query };
}
export function records(result) { return result.results[0].materials.map(material => material.record); }

export function createTrial(base, zip) {
  const w = join(base, 'workspace');
  const publicRoot = join(base, 'public');
  const privateRoot = join(base, 'private');
  const k = join(base, 'knowledge');
  const hooks = join(base, 'hooks');
  for (const path of [w, publicRoot, privateRoot, k, hooks]) mkdirSync(path, { recursive: true });
  execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', zip, '-C', w]);
  const git = (...args) => execFileSync('git.exe', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'core.hooksPath=' + hooks, ...args], { cwd: k, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL' } });
  git('init', '-q', '-b', 'main', '--template=' + hooks);
  git('commit', '-qm', 'empty', '--allow-empty');
  writeFileSync(join(publicRoot, 'office.txt'),
    '设备领用\n自助柜完成交付时生成电子签收记录。\n异常时先核对原记录。\n');
  writeFileSync(join(privateRoot, 'restricted.txt'), '自助柜管理\n夜间维护通行凭证为受限登记事项。\n');
  const config = { format: 1, knowledge: { id: 'shared', root: '../knowledge', ref: 'refs/heads/main' },
    sources: [{ id: 'office', kind: 'directory', root: '../public' }, { id: 'restricted', kind: 'directory', root: '../private' }] };
  function run(args, body, expected = 0) {
    const command = [join(w, 'kb.cmd'), ...args, '--json'].map(token => '"' + token + '"').join(' ');
    const result = spawnSync(process.env.ComSpec, ['/d', '/s', '/c', '"' + command + '"'], {
      cwd: base, input: typeof body === 'string' || body === undefined ? body : JSON.stringify(body),
      encoding: 'utf8', windowsVerbatimArguments: true, timeout: 60_000, maxBuffer: 8 * 1024 * 1024,
    });
    assert.ifError(result.error);
    assert.equal(result.status, expected, result.stdout + result.stderr);
    return JSON.parse(result.stdout);
  }
  const managed = async (host, eligible = () => true) => {
    const module = name => import(pathToFileURL(join(w, 'kit/api', name + '.mjs')));
    const { assembleManagedWorkspace } = await module('managed-workspace');
    const { productionRuntime } = await module('production-runtime');
    const { conventionsV } = await module('conventions');
    const ports = { version: 'trial-host' };
    const inactive = { status: 'raw', reason: 'inactive' };
    const selection = () => {
      if (!eligible()) return inactive;
      const pin = 'trial-convention-fixture';
      return { status: 'usable', pin, guidance: [],
        binding: { installation: pin, conventionV: conventionsV, processing: productionRuntime(w, ports).production.state.fingerprint(),
          rules: [] } };
    };
    return assembleManagedWorkspace(w, ports, { select: selection, recheck: selection }, host);
  };
  const register = ['init', '--config-file', '-', '--apply'];
  const build = ['build', '--source', 'office', '--source', 'restricted', '--goal-file', '-'];
  const goal = '调查设备领用，并说明交付和恢复';
  const observation = (start, source, lines, secured = run) => secured(['read', start.task, '--item', start.next.item,
    '--source', source, '--path', source === 'office' ? 'office.txt' : 'restricted.txt', '--lines', lines]);
  const submit = (start, step, claims, secured = run) => secured(['submit', start.task, '--item', start.next.item, '--file', '-'],
    JSON.stringify({ workspace: start.workspace, task: start.task, item: start.next.item, input: step.input, revision: step.revision, claims }));
  function trial(start, body, expected = 0) { return run(['try-read', start.task, '--request-file', '-'], body, expected); }
  function official(question = '设备领用自助柜') {
    return run(['ask', '--request-file', '-'], { v: 1, op: 'context', requestId: 'formal',
      target: 'shared', question });
  }
  function init() {
    run(register, config);
    return run(build, goal);
  }
  async function initManaged(api) {
    await api.run(register, JSON.stringify(config));
    return api.run(build, goal);
  }
  return { w, k, publicRoot, privateRoot, git, readConfiguration: () => JSON.parse(readFileSync(join(w, 'kb.workspace.json'))),
    run, managed, init, initManaged, observation, submit, trial, official };
}

export function document(subject, text, evidence) {
  return { subject, kind: 'document', scope: '设备领用', text, evidence: [evidence] };
}

export function definitions(publicRef, privateRef) {
  return [
    document('自助柜电子交付记录', '自助柜办理设备领用时生成电子签收记录。', publicRef),
    document('自助柜夜间凭证', '夜间维护通行凭证为受限登记事项。', privateRef),
  ];
}
