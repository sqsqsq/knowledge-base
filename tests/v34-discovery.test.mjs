import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { buildWorkspace } from '../scripts/build.mjs';

const base = mkdtempSync(join(tmpdir(), 'kb-v34-discovery-'));
after(() => rmSync(base, { recursive: true, force: true }));
const workspace = join(base, 'workspace');
const originals = join(base, 'originals');
mkdirSync(originals);
buildWorkspace(workspace);
const kit = file => import(pathToFileURL(join(workspace, 'kit', file)).href);
const { productionRuntime } = await kit('api/production-runtime.mjs');
const { discoverSourceProbes } = await kit('app/production/source-discovery.mjs');
const { sourceReadFeedback } = await kit('app/production/exploration-feedback.mjs');
const { sourceSnapshot } = await kit('ports/source.mjs');
const { sourceWindowInput, sourceWindows } = await kit('knowledge/reconstruction/source-windows.mjs');
const { extractBatch, reuseFrom } = await kit('app/production/scan.mjs');
const { evidence: sourceEvidence } = await kit('knowledge/reconstruction/evidence.mjs');

const duplicateDefinitions = Array.from({ length: 29 }, (_, index) => `class Bay${index} { handle() { return 'ACCEPTED'; } }`).join('\n');
const main = `${duplicateDefinitions}
function handle(preview, requested, available, expired, ticket) {
    if (preview) return 'ACCEPTED';
    if (expired) throw new Error('request expired');
    if (requested && available) {
      ticket.destination = 'cabinet';
    } else {
      ticket.destination = 'counter';
    }
    return 'ACCEPTED';
}
function route(preview, ticket) { return handle(preview, true, false, false, ticket); }
function reconcile(ticket) { return handle(false, true, true, false, ticket); }
function logged(ticket) {
    try {
      throw new Error('local diagnostic');
    } catch (issue) {
      log(issue);
    }
    ticket.checked = true;
}
`;
const directory = `class Alternate:
    preferred = Option(select="locate")

    def locate(self):
        return "unused"

class Checkout:
    preferred = Option(select="locate")

    def locate(self, places):
        return choose(places, enabled=True)

    def apply(self, ticket):
        selected = self.preferred
        ticket.station = selected.station
        ticket.window = selected.window
        return 'ACCEPTED'

def report(table):
    print(table.station)
    print(table.window)
`;
const policy = `# 设备领取说明

凭工单在当班领取。

## 附件　例外登记

| 使用条件 | 当班处理 | 后续核对 |
|---------|---------|---------|
| 正常联网 | 核对工单 | 当班关单 |
| 离线领取 | 先在现场登记 | 下一班补核工单 |
`;
const tsv = `庭院养护例外
项目\t条件\t处理
水管停用\t供水中断\t暂缓浇灌，次日复查
正常\t定额用尽\t等候补充

每月汇总所有延期项目。
`;
const separate = `function independent(urgent, remote, request) {
  if (urgent) { request.priority = 'high'; }
  if (remote) { request.queue = 'remote'; }
  return 'ACCEPTED';
}
function terminate(urgent, remote, request) {
  if (urgent) { request.priority = 'high'; }
  if (remote) return 'STOP';
  request.queue = 'desk';
  return 'ACCEPTED';
}
`;
const localResolution = `function check(force) { if (force) return 'LOCAL'; }
function run() { return check(true); }
`;
writeFileSync(join(originals, '00-other.mjs'), duplicateDefinitions);
writeFileSync(join(originals, '10-checkout.mjs'), main);
writeFileSync(join(originals, '20-directory.py'), directory);
writeFileSync(join(originals, '90-appendix.policy'), policy);
writeFileSync(join(originals, '91-cover.rst'), '设备领取、离线领取、补核\n====================\n\n');
writeFileSync(join(originals, '92-annex.sheet'), tsv);
writeFileSync(join(originals, '70-independent.mjs'), separate);
for (const letter of ['a', 'b', 'c']) {
  writeFileSync(join(originals, `75-${letter}.mjs`), `function check(preview) { if (preview) return 'OTHER'; }\nfunction ${letter}() { return check(false); }\n`);
}
writeFileSync(join(originals, '76-z.mjs'), localResolution);

function run(args, input) {
  const command = [join(workspace, 'kb.cmd'), ...args, '--json'].map(part => '"' + part + '"').join(' ');
  const result = spawnSync(process.env.ComSpec, ['/d', '/s', '/c', '"' + command + '"'], {
    cwd: base, windowsVerbatimArguments: true, input, encoding: 'utf8', timeout: 60_000, maxBuffer: 8 * 1024 * 1024,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return JSON.parse(result.stdout);
}

const goal = '核对设备领取、离线领取时怎么补核';
run(['init', '--config-file', '-', '--apply'], JSON.stringify({ format: 1, sources: [
  { id: 'original', kind: 'directory', root: '../originals' },
] }));
const built = run(['build', '--source', 'original', '--goal-file', '-'], goal);
const io = productionRuntime(workspace).production;
const histories = io.state.histories(built.workspace, built.task, undefined, true);
const { task } = histories[0];
const [source] = task.sources;
const lineOf = (text, pattern) => text.split('\n').findIndex(line => line.includes(pattern)) + 1;
const at = (path, line, end = line) => ({ source: source.id, path, snapshot: sourceSnapshot(source), version: source.files[path],
  lines: `${line}-${end}` });
const select = (anchor, scan = task.scan) => discoverSourceProbes({ goal, anchor, scan, excerpts: [], limit: 8 });
const originalText = site => io.sources.read(task.task, source, site.path, site.lines).content;
const find = (probes, reason) => probes.find(({ probe }) => probe.reason === reason)?.probe;

test('an original after many equally named methods yields both writes at one common return', () => {
  const line = lineOf(main, "ticket.destination = 'cabinet'");
  const probes = select(at('10-checkout.mjs', line));
  const pair = find(probes, '同一活动返回相同而动作不同');
  assert.ok(pair, JSON.stringify(probes));
  assert.equal(pair.sites.filter(site => site.role.includes('返回')).length, 1);
  assert.ok(pair.sites.every(site => site.path === '10-checkout.mjs' && Number(site.lines.split('-')[0]) > 29));
  const paths = pair.sites.filter(site => site.role.endsWith('的动作')).map(originalText).join('\n');
  assert.match(paths, /ticket\.destination = 'cabinet'/);
  assert.match(paths, /ticket\.destination = 'counter'/);
  assert.match(pair.distinction, /requested=真、available=真/);
  assert.match(pair.distinction, /requested=假、available=假/);
  assert.ok(pair.sites.some(site => site.role === '外层条件为假' && originalText(site).includes('preview')));
  assert.ok(probes.some(({ probe }) => probe.reason === '提前返回与另一条路径'));
  assert.ok(probes.some(({ probe }) => probe.reason === '抛出点与后续动作'));
  assert.ok(find(select(undefined), '同一活动返回相同而动作不同'));
});

test('an opaque appendix supplies its own table heading and exception without candidate or parsed facts', () => {
  const raw = task.scan.ranges.find(range => range.path === '90-appendix.policy');
  assert.equal(raw.status, 'partial');
  assert.ok(raw.discovery.windows.length);
  const probes = discoverSourceProbes({ goal, scan: { ...task.scan, inventory: [], facts: [], items: [], locations: [] },
    excerpts: [], limit: 2 });
  const table = find(probes, '表格及其限定');
  assert.ok(table, JSON.stringify(probes));
  const actual = table.sites.map(originalText).join('\n');
  assert.match(actual, /使用条件.*后续核对/);
  assert.match(actual, /离线领取.*先在现场登记.*下一班补核/);
  assert.equal(task.scan.ranges.find(range => range.path === '91-cover.rst').discovery, undefined);
});

test('a plain title contributes relevance to its TSV table and a normal read can follow through to the exception', () => {
  const windows = sourceWindows(tsv, sourceWindowInput('庭院养护怎么安排？'));
  assert.equal(windows[0]?.kind, 'table', JSON.stringify(windows));
  assert.ok(windows.every(window => window.lines !== '1-1'));
  assert.ok(windows.some(window => window.kind === 'passage' && window.lines === '6-6'));

  const request = ['read', built.task, '--item', built.next.item, '--source', 'original', '--path', '92-annex.sheet', '--lines'];
  const local = run([...request, '1-4']);
  const table = find(local.current.probes ?? [], '表格及其限定');
  assert.ok(table, JSON.stringify(local.current));
  const reread = table.sites.map(site => run([...request, site.lines]).content).join('\n');
  assert.match(reread, /项目\t条件\t处理/);
  assert.match(reread, /水管停用\t供水中断\t暂缓浇灌，次日复查/);
});

test('a later exact definition beats earlier same-name methods and its actual callers remain discoverable', () => {
  const fromCall = select(at('10-checkout.mjs', lineOf(main, 'function reconcile')));
  const fixed = fromCall.filter(({ probe }) => probe.reason === '调用实参与被调定义')
    .map(({ probe }) => probe).find(probe => probe.sites.some(site => site.role === '调用' && originalText(site).includes('reconcile')));
  assert.ok(fixed, JSON.stringify(fromCall));
  assert.match(originalText(fixed.sites[1]), /^function handle\(preview,/);
  assert.match(fixed.distinction, /第 1 个实参=false.*所列条件为假/);
  assert.ok(fixed.sites.some(site => site.role === '同名候选定义'));
  const fromMethod = select(at('10-checkout.mjs', lineOf(main, "if (preview) return")));
  const callers = find(fromMethod, '从定义反查调用者');
  assert.ok(callers, JSON.stringify(fromMethod));
  const actual = callers.sites.filter(site => site.role === '静态匹配调用方').map(originalText).join('\n');
  assert.match(actual, /return handle\(preview,/);
  assert.match(actual, /return handle\(false,/);
});

test('a local read offers an allowed difference but cannot use guards, declarations or sites outside the excerpt', () => {
  const first = lineOf(main, 'function handle(preview');
  const last = lineOf(main, "    return 'ACCEPTED';");
  function read(lines) {
    const raw = io.sources.read(task.task, source, '10-checkout.mjs', lines);
    return sourceReadFeedback(source, raw.observation, raw.content, raw.coverage, task.scan);
  }
  assert.equal(read(`${first}-${last}`).probes?.[0]?.probe.reason, '同一活动返回相同而动作不同');
  const write = lineOf(main, "ticket.destination = 'counter'");
  const narrow = read(`${write}-${write}`).probes ?? [];
  assert.ok(narrow.length);
  assert.ok(narrow.every(({ probe }) => probe.sites.every(site => site.path === '10-checkout.mjs' && site.lines === `${write}-${write}`)));
  assert.ok(!JSON.stringify(narrow).includes('preview'));
  const raw = io.sources.read(task.task, source, '10-checkout.mjs', `${first}-${last}`);
  const withoutFacts = sourceReadFeedback(source, raw.observation, raw.content, raw.coverage).probes?.[0]?.probe;
  assert.equal(withoutFacts?.reason, '实际所读行段含两侧动作');
  assert.equal(withoutFacts.sites.length, 5);
  assert.equal(withoutFacts.sites.filter(site => originalText(site).includes('ticket.destination')).length, 2);
  const complete = run(['read', built.task, '--item', built.next.item, '--source', 'original', '--path', '10-checkout.mjs', '--lines', `${first}-${last}`]);
  assert.ok(complete.current.probes?.some(({ probe }) => probe.sites.filter(site => originalText(site).includes('ticket.destination')).length === 2));
  const accepted = run(['read', built.task, '--item', built.next.item, '--source', 'original', '--path', '10-checkout.mjs', '--lines', `${write}-${write}`]);
  assert.ok(accepted.evidence);
  assert.ok(accepted.current.probes?.[0]?.probe.sites.every(site => site.lines === `${write}-${write}`));
  const exact = run(['read', built.task, '--item', built.next.item, '--source', 'original', '--path', '10-checkout.mjs', '--find', "ticket.destination = 'counter'"]);
  assert.equal(exact.current.probes, undefined);
  assert.deepEqual(exact.current.matches.hits.map(hit => hit.line), [write]);
});

test('caught errors and shared writes lead to their own original effects, declaration and provider', () => {
  const logged = select(at('10-checkout.mjs', lineOf(main, 'local diagnostic')));
  const caught = logged.map(({ probe }) => probe).find(probe => probe.sites.some(site => site.role === '可能捕获位置'));
  assert.ok(caught, JSON.stringify(logged));
  assert.ok(caught.sites.some(site => originalText(site).includes('ticket.checked = true')));
  const assigned = select(at('20-directory.py', lineOf(directory, 'selected = self.preferred'), lineOf(directory, 'ticket.window =')));
  const writes = find(assigned, '同一写入对象的共同字段');
  assert.ok(writes, JSON.stringify(assigned));
  assert.deepEqual(writes.sites.map(site => originalText(site).trim()), ['ticket.station = selected.station', 'ticket.window = selected.window']);
  const declared = find(assigned, '从读值处反查同名声明和候选提供者');
  assert.ok(declared, JSON.stringify(assigned));
  assert.match(originalText(declared.sites.find(site => site.role === '候选提供者')), /def locate\(self, places\)/);
  assert.ok(declared.sites.some(site => site.role === '同名候选声明'));
  assert.ok(declared.sites.every(site => !originalText(site).includes('print(')));
});

test('independent conditions cannot become a paired guard for two unrelated actions', () => {
  const unrelated = select(at('70-independent.mjs', lineOf(separate, 'request.queue = \'remote\'')));
  const wrong = unrelated.find(({ probe }) => probe.reason === '同一活动返回相同而动作不同' &&
    probe.sites.some(site => site.path === '70-independent.mjs'));
  assert.ok(!wrong, JSON.stringify(wrong));
  const stop = select(at('70-independent.mjs', lineOf(separate, "return 'STOP'")));
  const skipped = stop.filter(({ probe }) => probe.reason === '提前返回与另一条路径' &&
    probe.sites.some(site => site.path === '70-independent.mjs'));
  assert.ok(skipped.length, JSON.stringify(stop));
  for (const { probe } of skipped) {
    const guard = probe.sites.find(site => site.role.startsWith('转移路径条件'));
    assert.match(originalText(guard), /if \(remote\)/);
    assert.ok(probe.sites.filter(site => site.role.startsWith('外层条件')).every(site => !originalText(site).includes('urgent')));
  }
});

test('a same-file bare definition outranks earlier top-level names and keeps its own callers', () => {
  const fromCall = select(at('76-z.mjs', 2));
  const fixed = fromCall.map(({ probe }) => probe).find(probe => probe.reason === '调用实参与被调定义' &&
    probe.sites[0].path === '76-z.mjs');
  assert.ok(fixed, JSON.stringify(fromCall));
  assert.equal(fixed.sites[1].path, '76-z.mjs');
  const checked = fixed.sites.find(site => site.role === '候选定义中的受控条件');
  assert.match(originalText(checked), /if \(force\)/);
  assert.ok(fixed.sites.filter(site => site.path !== '76-z.mjs').every(site => site.role === '同名候选定义'));
  const fromDefinition = select(at('76-z.mjs', 1));
  const reverse = fromDefinition.map(({ probe }) => probe).find(probe => probe.reason === '从定义反查调用者' &&
    probe.sites[0].path === '76-z.mjs');
  assert.ok(reverse, JSON.stringify(fromDefinition));
  assert.deepEqual(reverse.sites.map(site => site.path), ['76-z.mjs', '76-z.mjs']);
  assert.match(originalText(reverse.sites[1]), /return check\(true\)/);
});

test('discovery metadata preserves existing calls, branch exits and procedures near the scan limits', () => {
  const root = join(base, 'budget');
  mkdirSync(root);
  const literals = '  record(false, "station west", "group B", 12, "ready signal");\n';
  const fixtures = {
    'literal.js': `function trace(value) {\n${'  sendSignal(1);\n'.repeat(120)}  return 'done';\n}\n`,
    'variable.js': `function trace(value) {\n${'  sendSignal(value);\n'.repeat(120)}  return 'done';\n}\n`,
    'branches.js': `function record() {}\nfunction handle(flag, target) {\n` +
      `  if (flag) { target.stage = 'left'; } else { target.stage = 'right'; }\n` +
      literals.repeat(48) + `  return 'VISIBLE';\n}\n`,
    'catches.js': `function record() {}\nfunction handle(x) {\n` +
      '  try { record(x); } catch { record(x); }\n'.repeat(72) + `  record(x);\n}\n`,
    'module.js': `var option = configure('${'a'.repeat(220)}');\n`.repeat(2300) +
      `function handle() { return 'still visible'; }\n`,
  };
  const members = Object.entries(fixtures).map(([path, text]) => {
    writeFileSync(join(root, path), text);
    return { path, size: Buffer.byteLength(text), key: createHash('sha256').update(text).digest('hex') };
  });
  const scan = extractBatch(io, task, { id: 'budget', kind: 'directory', root }, 'fixture-budget', members, reuseFrom(task));
  const exits = path => scan.inventory.filter(row => row.path === path && row.kind === 'exit');
  const calls = path => scan.facts.filter(row => row.path === path && row.op === 'call');
  for (const path of ['literal.js', 'variable.js']) {
    assert.equal(calls(path).length, 120);
    assert.deepEqual(exits(path).map(row => row.output?.scalar), ['done']);
  }
  assert.deepEqual(calls('literal.js')[0].arguments, [{ name: 0, value: 1 }]);
  assert.equal(calls('branches.js').length, 96);
  assert.deepEqual(exits('branches.js').filter(row => row.entry === 'handle').map(row => row.effects?.writes[0]?.value), ['left', 'right']);
  assert.equal(calls('catches.js').length, 145);
  assert.ok(scan.facts.some(fact => fact.path === 'catches.js' && fact.op === 'catch'));
  assert.ok(exits('module.js').some(row => row.output?.scalar === 'still visible'));
});

test('late local scopes retain their distinctions when the file discovery budget omits fact origins', () => {
  const root = join(base, 'origin-budget');
  mkdirSync(root);
  const prefix = Array.from({ length: 6 }, (_, index) =>
    `function trace${index}() {\n${'  sendSignal(1);\n'.repeat(80)}}\n`).join('');
  const body = (name, left, right) => `${name}(record) {\n` +
    `  if (record.independent) {\n    record.destination = '${left}';\n    return 'accepted';\n  }\n` +
    `  record.destination = '${right}';\n  return 'accepted';\n}\n`;
  const original = 'function ' + body('route', 'outside', 'inside');
  const first = body('route', 'north', 'south');
  const second = body('route', 'east', 'west');
  const variants = {
    'plain.mjs': original,
    'late.mjs': prefix + original,
    'shadowed.mjs': prefix + `class Handler {\n${first}${second}}\n`,
  };
  const members = Object.entries(variants).map(([path, text]) => {
    writeFileSync(join(root, path), text);
    return { path, size: Buffer.byteLength(text), key: createHash('sha256').update(text).digest('hex') };
  });
  const fixed = { id: 'origin-budget', kind: 'directory', root, snapshot: 'fixture-origin' };
  const scan = extractBatch(io, task, fixed, fixed.snapshot, members, reuseFrom(task));
  const plain = scan.facts.filter(fact => fact.path === 'plain.mjs' && fact.entry === 'route');
  const late = scan.facts.filter(fact => fact.path === 'late.mjs' && fact.entry === 'route');
  const texts = facts => facts.map(({ op, text, when }) => [op, text, when.map(([, holds]) => holds)]);
  assert.deepEqual(texts(late), texts(plain));
  assert.equal(late.length, 6);
  assert.ok(plain.every(fact => fact.origin) && late.every(fact => !fact.origin));
  assert.equal(scan.inventory.filter(row => row.path === 'late.mjs' && row.kind === 'exit' && row.entry === 'route').length, 2);
  const frozen = JSON.stringify(scan.facts);
  const observations = (path, fragment, start) => {
    const content = fragment.trimEnd();
    const lines = `${start}-${start + content.split('\n').length - 1}`;
    return sourceEvidence(task.task, fixed.id, path, lines, members.find(row => row.path === path).key, content);
  };
  const start = prefix.split('\n').length;
  for (const [path, fragment, line] of [['plain.mjs', original, 1], ['late.mjs', original, start],
    ['shadowed.mjs', first, start + 1], ['shadowed.mjs', second, start + 1 + first.split('\n').length - 1]]) {
    const receipt = observations(path, fragment, line);
    const probes = sourceReadFeedback(fixed, receipt, fragment.trimEnd(), undefined, { ...scan, items: [] }).probes ?? [];
    const pair = find(probes, '同一活动返回相同而动作不同');
    assert.ok(pair, `${path}:${line} ${JSON.stringify(probes)}`);
    assert.ok(pair.sites.every(site => site.path === path && site.lines.split('-').map(Number)
      .every(number => number >= line && number < line + fragment.split('\n').length - 1)));
  }
  const whole = observations('shadowed.mjs', variants['shadowed.mjs'], 1);
  const probes = discoverSourceProbes({ goal: '', anchor: { ...whole, snapshot: fixed.snapshot,
    lines: `${start + 1}-${start + first.split('\n').length - 1}` }, scan: { ...scan, items: [] }, excerpts: [], limit: 8 });
  const bothScopes = probes.filter(({ probe }) => probe.reason === '同一活动返回相同而动作不同' &&
    probe.sites.some(site => site.path === 'shadowed.mjs'));
  assert.ok(bothScopes.length);
  for (const { probe } of bothScopes) {
    const split = start + 1 + first.split('\n').length - 1;
    assert.equal(new Set(probe.sites.map(site => Number(site.lines.split('-')[0]) >= split)).size, 1);
  }
  assert.equal(JSON.stringify(scan.facts), frozen);
});

test('callbacks pair only through the same registration container in the same lexical scope', () => {
  const root = join(base, 'registered');
  mkdirSync(root);
  const initial = `  let handlers = [
    ['east', () => {
      state.destination = 'garden';
      return 'ready';
    }],
  ];
`;
  const append = `  if (options.optional) {
    handlers.push(['west', () => {
      state.followups.push('shed');
      return 'ready';
    }]);
  }
`;
  const wrap = body => `function configure(state, options) {\n${body}}\n`;
  const fixtures = {
    'together.js': wrap(initial + `  const unrelated = [
    ['side', () => {
      state.other.push('sorting');
      return 'ready';
    }],
  ];
` + append),
    'separate.js': wrap(initial + '  const spare = [];\n' + append.replace('handlers.push', 'spare.push')),
    'reassigned.js': wrap(initial + '  handlers = options.other;\n' + append),
    'separate-scopes.js': wrap(initial) + `function extend(state, options) {\n  const handlers = [];\n${append}}\n`,
    'first.js': wrap(initial),
    'second.js': wrap('  const handlers = [];\n' + append),
  };
  const members = Object.entries(fixtures).map(([path, text]) => {
    writeFileSync(join(root, path), text);
    return { path, size: Buffer.byteLength(text), key: createHash('sha256').update(text).digest('hex') };
  });
  const fixed = { id: 'registration', kind: 'directory', root, snapshot: 'fixture-registration' };
  const collect = paths => {
    const scan = extractBatch(io, task, fixed, fixed.snapshot, members.filter(row => paths.includes(row.path)), reuseFrom(task));
    return discoverSourceProbes({ goal: 'inspect availability', scan: { ...scan, items: [] }, limit: 2,
      excerpts: [{ position: at('10-checkout.mjs', 41), content: 'function reconcile(ticket) { return handle(false, true, true, false, ticket); }' }] });
  };
  const reason = '同一登记容器中的回调返回相同而动作不同';
  const match = find(collect(['together.js']), reason);
  assert.ok(match);
  const locations = new Map(match.sites.map(site => [site.role, io.sources.read(task.task,
    { ...fixed, files: { [site.path]: members.find(row => row.path === site.path).key } }, site.path, site.lines).content]));
  assert.match(locations.get('初始回调动作'), /state\.destination = 'garden'/);
  assert.match(locations.get('追加回调动作'), /state\.followups\.push\('shed'\)/);
  assert.match(locations.get('初始回调返回'), /return 'ready'/);
  assert.match(locations.get('追加回调返回'), /return 'ready'/);
  assert.match(locations.get('初始登记位置'), /let handlers = \[/);
  assert.match(locations.get('追加登记位置'), /handlers\.push/);
  for (const paths of [['separate.js'], ['reassigned.js'], ['separate-scopes.js'], ['first.js', 'second.js']]) {
    assert.equal(find(collect(paths), reason), undefined);
  }
});
