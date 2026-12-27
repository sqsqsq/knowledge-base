import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildWorkspace } from '../scripts/build.mjs';

test('the workspace reports scoped code facts and bounds incomplete source files', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'kb-local-code-'));
  const w = join(scratch, 'w');
  const s = join(scratch, 's');
  const large = join(scratch, 'large');
  try {
    buildWorkspace(w);
    mkdirSync(s);
    mkdirSync(large);
    const source = (path, body) => writeFileSync(join(s, path), body);
    source('callee.py', 'def record(arg):\n    return arg\n');
    source('literal.py', 'from callee import record\n\ndef paid():\n    return record("paid")\n');
    source('scopes.py', `def move(recordable):
    if not recordable:
        return 'skip'
    return 'done'

class First:
    def move(self, recordable):
        if not recordable:
            return 'skip'
        return 'done'

class Second:
    async def move(self, recordable):
        def inner():
            return 'inner'
        if not recordable:
            raise ValueError('missing')
        result = record(recordable)
        alias = result
        self.current = alias
        return alias

    def inspect(self, values):
        for value in values:
            if value.hidden:
                continue
                impossible()
            self.current = value.key
            getattr(self, value.method)()
        try:
            raise LookupError(values)
        except LookupError:
            return 'handled'
`);
    source('forms.ts', `class First {
  route(value: number) {
    if (!value) return 'skip';
    return 'done';
  }
}
class Second {
  route(values: number[]) {
    const handler = () => { if (!values.length) return 'skip'; return 'done'; };
    values.forEach((value) => {
      if (!value) throw new Error('empty');
      return handler();
    });
    for (const value of values) {
      if (!value) continue;
      this.current = value;
    }
    return this.current;
  }
  current = 0;
}
listen(function () { if (!ready) return 'skip'; return recorder() });
(() => { if (!ready) return 'skip'; return 'done'; })();
function checks(ready: boolean) { return ready && record(ready); }
function routes(link: string, send: Function) {
  const saved = send('cards', 'bind', { link });
  return send('pay', 'enroll', { linkId: saved.id }, { direct: link });
}
`);
    source('branch.js', `function ordinary(a, b, c, d) {
  if (a) x();
  if (b) y();
  if (c) z();
  if (d) w();
  return 'DONE';
}
function branches(a) {
 if (!a) return 'early';
 ${Array.from({ length: 12 }, (_, i) => `if (a[${i}]) step${i}();`).join('\n ')}
 return 'still visible';
}
class Unrelated { method() { return 'also visible'; } }
`);
    source('big.js', [
      'function generated(flags) {',
      ...Array.from({ length: 8 }, (_, i) => `if (flags[${i}]) touch();`),
      'return "' + 'x'.repeat(1500000) + '"; }',
      'class After { build() { return "retained"; } }',
    ].join('\n'));
    source('surrogate.py', String.raw`def suspect():
    return "\ud800"
`);
    source('broken.py', 'def malformed(:\n');

    function run(args, body) {
      const call = spawnSync(process.execPath, [join(w, 'kit', 'cli', 'kb.mjs'), w, ...args, '--json'], {
        cwd: scratch, input: body, encoding: 'utf8', timeout: 60_000, maxBuffer: 8 * 1024 * 1024,
      });
      assert.ifError(call.error);
      assert.equal(call.status, 0, call.stderr + call.stdout.slice(0, 2048));
      return JSON.parse(call.stdout);
    }

    run(['init', '--config-file', '-', '--apply'], JSON.stringify({ format: 1,
      sources: [{ id: 'code', kind: 'directory', root: '../s' },
        { id: 'large', kind: 'directory', root: '../large' }] }));
    const build = run(['build', '--source', 'code', '--goal-file', '-'], 'Trace observed code.');
    const view = run(['resume', build.task]);
    const { facts, inventory, locations, ranges } = view;
    assert.ok(new Set(facts.map(fact => fact.id)).size === facts.length);
    const factsFor = (entry, op) => facts.filter(fact => fact.entry === entry && fact.op === op);
    for (const [entry, path, line] of [['move', 'scopes.py', 2], ['First.move', 'scopes.py', 8],
      ['First.route', 'forms.ts', 3]]) {
      const guards = factsFor(entry, 'guard');
      assert.equal(guards.length, 1);
      assert.equal(guards[0].line, line);
      assert.equal(guards[0].path, path);
      assert.deepEqual(factsFor(entry, 'return').map(row => row.when), [[[guards[0].id, true]], [[guards[0].id, false]]]);
    }
    assert.ok(factsFor('Second.move.inner', 'return').some(row => row.text === 'inner'));
    assert.ok(!factsFor('Second.move', 'return').some(row => row.text === 'inner'));
    assert.ok(factsFor('Second.move', 'raise').some(row => row.text.includes('ValueError')));
    assert.ok(factsFor('Second.move', 'call').some(row => row.text.startsWith('ValueError')));
    assert.ok(factsFor('Second.move', 'write').some(row => row.text.includes('self.current')));
    assert.ok(factsFor('Second.inspect', 'read').some(row => row.text === 'value.key'));
    const guardedContinue = factsFor('Second.inspect', 'continue')[0];
    assert.deepEqual(guardedContinue.when, [[factsFor('Second.inspect', 'guard')[0].id, true]]);
    assert.ok(!factsFor('Second.inspect', 'call').some(row => row.text.includes('impossible')));
    assert.ok(factsFor('Second.inspect', 'return').some(row => row.text === 'handled'));
    assert.ok(!inventory.some(row => row.kind === 'exit' && row.entry === 'Second.inspect'));
    assert.ok(inventory.some(row => row.kind === 'gap' && row.affects === 'Second.inspect' && row.why.includes('动态目标')));
    assert.ok(factsFor('Second.route.handler', 'return').some(row => row.text === 'done'));
    assert.ok(factsFor('Second.route', 'continue').length);
    assert.equal(facts.filter(row => row.path === 'forms.ts' && row.op === 'guard' && row.entry.includes('<回调@')).length, 3);
    const [check] = factsFor('checks', 'guard');
    assert.equal(check.test, 'ready');
    assert.deepEqual(factsFor('checks', 'call')[0].when, [[check.id, true]]);

    const query = run(['resume', build.task, '--uses', 'record']).query;
    assert.deepEqual(query.members.map(row => row.entry).sort(), ['Second.move', 'checks', 'paid']);
    const member = query.members.find(row => row.entry === 'Second.move');
    assert.equal(member.line, 18);
    assert.match(member.result, /result.*alias.*返回/u);
    assert.ok(locations.some(location => member.evidence.includes(location.id) && location.lines === '18-18'));
    assert.ok(inventory.some(row => row.kind === 'gap' && row.affects === 'Second.move' && row.why.includes('实际接线未核')));
    const paid = query.members.find(row => row.entry === 'paid');
    assert.equal(paid.target, 'record');
    assert.equal(paid.uses, 'paid');
    assert.equal(run(['resume', build.task, '--uses', 'paid']).query.members[0].id, paid.id);
    const paidItem = view.items.find(item => item.rows.includes(paid.id));
    assert.ok(run(['resume', build.task, '--item', paidItem.item, '--uses', 'record']).query.members
      .some(row => row.id === paid.id));
    assert.ok(inventory.some(row => row.kind === 'gap' && row.affects === 'paid' && row.why.includes('调用绑定')));
    const payment = run(['resume', build.task, '--uses', 'pay']).query.members[0];
    assert.equal(payment.target, 'send');
    assert.equal(payment.plan, '待核');
    assert.deepEqual(payment.flows, ['linkId ← saved.id', 'direct ← link']);
    const sends = run(['resume', build.task, '--uses', 'send']).query.members.filter(row => row.entry === 'routes');
    assert.equal(sends.length, 2);
    assert.ok(sends.some(row => row.id === payment.id));
    assert.match(sends.find(row => row.uses === 'cards').result, /saved.id → pay.linkId/u);

    const ordinary = inventory.filter(row => row.kind === 'exit' && row.entry === 'ordinary');
    assert.equal(ordinary.length, 16);
    assert.ok(ordinary.every(row => row.returns === 'DONE' && row.when.length === 4 && row.output?.scalar === 'DONE'));
    assert.equal(new Set(ordinary.map(row => row.when.map(([, yes]) => yes).join(','))).size, 16);
    const bounded = inventory.find(row => row.kind === 'exit' && row.entry === 'branches' && row.returns === 'still visible');
    const [initialGuard] = factsFor('branches', 'guard');
    assert.deepEqual(bounded.when, [[initialGuard.id, false]]);
    assert.equal(bounded.effects.incomplete, true);
    assert.equal(bounded.output, undefined);
    assert.ok(inventory.some(row => row.kind === 'exit' && row.entry === 'branches' && row.output?.scalar === 'early'));
    assert.ok(inventory.some(row => row.kind === 'gap' && row.affects === 'branches' && row.why.includes('完整路径待核')));

    assert.ok(factsFor('generated', 'return').some(row => row.text.includes('超过分析长度')));
    assert.ok(factsFor('After.build', 'return').some(row => row.text === 'retained'));
    assert.ok(factsFor('branches', 'return').some(row => row.text === 'still visible'));
    assert.ok(factsFor('Unrelated.method', 'return').some(row => row.text === 'also visible'));
    assert.ok(factsFor('suspect', 'return').length);
    assert.ok(factsFor('record', 'return').length);
    assert.equal(ranges.find(row => row.path === 'broken.py').status, 'partial');
    assert.equal(ranges.find(row => row.path === 'big.js').status, 'partial');
    assert.ok(JSON.stringify(view).length < 1024 * 1024);
    assert.ok(run(['status']).tasks.some(row => row.task === build.task));

    const prefix = 'class Small:\n    def ok(self):\n        return "ok"\n\nclass Large:\n';
    const longClass = prefix + Array.from({ length: 3000 }, (_, i) =>
      `    def m${i}(self):\n        return self.a.b.c(self.x, self.y)\n`).join('');
    const longBodies = prefix + Array.from({ length: 250 }, (_, i) =>
      `    def m${i}(self):\n` + Array.from({ length: 5 }, (_, level) =>
        ' '.repeat(8 + level * 4) + 'if enabled:\n').join('') +
      ' '.repeat(28) + '# ' + 'x'.repeat(2200) + '\n' + ' '.repeat(28) + 'pass\n').join('');
    const { python } = await import(pathToFileURL(join(w, 'kit', 'adapters', 'syntax', 'analyze.mjs')).href);
    const [serializedLimit, workLimit] = python([longClass, longBodies]);
    for (const [program, reason] of [[serializedLimit, '语法事实超过分析范围'], [workLimit, '语法超出解析范围']]) {
      const small = program.procedures[0];
      assert.equal(small.name, 'Small.ok');
      assert.equal(small.body[0].value.scalar, 'ok');
      assert.ok(program.procedures.length > 1);
      const gap = program.gaps.find(row => row.why.includes(reason));
      assert.ok(gap.line > program.procedures.at(-1).end && gap.end >= gap.line);
    }
    writeFileSync(join(large, 'large.py'), longClass);
    const largeTask = run(['build', '--source', 'large', '--goal-file', '-'], 'Check the beginning of a large file.');
    const page = run(['review', largeTask.task, '--section', '/items', '--page-size', '1']);
    const first = page.review.records[0].value;
    assert.match(first.question, /Small\.ok 的结果 ok/u);
    const selected = run(['resume', largeTask.task, '--item', first.item]);
    assert.ok(selected.inventory.some(row => row.kind === 'exit' && row.entry === 'Small.ok' && row.returns === 'ok'));
    assert.equal(selected.ranges.find(row => row.path === 'large.py').status, 'partial');
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
