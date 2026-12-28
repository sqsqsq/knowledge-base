import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { createTrial } from './fixtures/try-read.mjs';
import { author } from './fixtures/v32/workspace.mjs';

const root = mkdtempSync(join(tmpdir(), 'kb-v39-source-'));
after(() => rmSync(root, { recursive: true, force: true }));
const archive = packageWorkspace(root);
const source = 'materials';

async function open(label, documents, goal) {
  const fixture = createTrial(join(root, label), archive);
  for (const [path, text] of Object.entries({ ...documents, 'guide.txt': goal + '\n' })) {
    writeFileSync(join(fixture.publicRoot, path), text);
  }
  const run = fixture.run;
  run(['init', '--config-file', '-', '--apply'], {
    format: 1, knowledge: { id: 'main', root: fixture.k, ref: 'refs/heads/main' },
    sources: [{ id: source, kind: 'directory', root: fixture.publicRoot }],
    authoring: { identity: { strategy: 'anchored-local/1', namespace: label, period: 'test' } },
  });
  const opened = run(['build', '--source', source, '--goal-file', '-'], goal);
  const task = opened.task;
  const item = opened.next.item;
  const kit = file => import(pathToFileURL(join(fixture.w, 'kit', file + '.mjs')).href);
  const { productionRuntime } = await kit('api/production-runtime');
  const { discoverSourceProbes } = await kit('app/production/source-discovery');
  const { production: io } = productionRuntime(fixture.w);
  const pinned = io.state.histories(opened.workspace, task, undefined, true)[0].task;
  const read = (path, first, last = first) => {
    const lines = documents[path]?.split('\n') ?? [];
    const begin = lines.findIndex(row => row.includes(first));
    const end = lines.findIndex((row, i) => i >= begin && row.includes(last));
    const response = run(['read', task, '--item', item, '--source', source, '--path', path,
      ...(first ? ['--lines', `${begin + 1}-${end + 1}`] : [])]);
    assert.ok(response.evidence && response.current?.at.version);
    return response;
  };
  const command = ['try-read', task, '--check'];
  const detail = check => run([...command, '--section', '/items', '--page-size', '20', '--request-file', '-'], { at: check.at })
    .review.records.map(row => row.value);
  const first = check => {
    const ids = check.next.flatMap(action => action.items);
    const items = new Map(detail(check).filter(row => row.probe && row.observation === 'present').map(row => [row.id, row]));
    return ids.map(id => items.get(id)).find(Boolean);
  };
  const originals = probe => probe?.sites.map(site => {
    const { observation, content } = io.sources.read(task, pinned.sources[0], site.path, site.lines);
    assert.equal(observation.version, site.version);
    if (site.digest) assert.equal(observation.digest, site.digest);
    return content;
  }).join('\n') ?? '';
  return { item, read, first, originals, scan: pinned.scan, ...author(run, task),
    choose: (reads, options) => discoverSourceProbes({ goal, scan: pinned.scan, anchors: reads.map(row => row.current.at),
      excerpts: [], limit: 4, ...options }),
    check: (read, probe) => run([...command, '--evidence', read.evidence, ...(probe ? ['--probe', probe] : [])]).useCheck };
}

test('a concrete local control chain survives an explicit follow-up even when a different operation ranks higher', async () => {
  const f = await open('chain', {
    'queue.py': `def register(page, bench):
    if authorized(page) and bench.online:
        bundle = arrange(page)
        send(bundle.code)

def next_step(page):
    artifact = prepare(page)
    ship(artifact.number)
`,
    'handler.py': `def prepare(page):
    return page.ticket if page.ready else None
`,
  }, 'Describe the handling sequence');
  const read = f.read('queue.py');
  const local = read.current.probes?.[0];
  assert.match(f.originals(local?.probe), /authorized\(page\) and bench\.online[\s\S]*bundle = arrange\(page\)[\s\S]*send\(bundle\.code\)/);
  assert.match(f.originals(f.first(f.check(read))?.probe), /prepare\(page\)[\s\S]*page\.ticket if page\.ready/);
  assert.ok(local.relation);
  const [chosen] = f.choose([read], { relation: local.relation, excludeIds: new Set([local.id]) });
  assert.equal(chosen?.relation, local.relation);
  assert.match(f.originals(chosen.probe), /authorized\(page\)[\s\S]*send\(bundle\.code\)/);
  assert.doesNotMatch(f.originals(chosen.probe), /prepare\(page\)/);
  const actual = f.first(f.check(read, local.id));
  assert.match(f.originals(actual?.probe), /authorized\(page\)[\s\S]*send\(bundle\.code\)/);
  assert.match(actual.probe.distinction, /待查/);
  const narrower = f.read('queue.py', 'def register', 'send(bundle.code)');
  assert.equal(narrower.current.probes[0].relation, local.relation);
  assert.notEqual(narrower.current.probes[0].id, local.id);
  assert.throws(() => f.check(narrower, local.id));
});

test('same-line calls retain distinct roots when a wider task calculation sees another result use and a supplier', async () => {
  const f = await open('same-line', {
    'selection.py': `def route(desk):
    token = desk.current_slot
    if not token: return None
    backup = desk.backup_slot
    if not backup: return None
    mark(pack(token)); encode(backup)

def sibling(desk):
    backup = desk.backup_slot
    if not backup: return None
    review(backup)
`,
    'supply.py': `class Queue:
    def refresh(self, entries):
        eligible = [entry for entry in entries if entry.active and not entry.retired]
        self.current_slot = eligible[0] if eligible else None

    def refresh_backup(self, entries):
        remaining = [entry for entry in entries if entry.accessible]
        self.backup_slot = remaining[0] if remaining else None
`,
  }, 'Describe how the active entry is chosen');
  const localRead = f.read('selection.py', 'backup = desk.backup_slot', 'mark(pack(token));');
  const local = localRead.current.probes.find(row => row.probe.direction === 'input');
  assert.ok(local?.relation);
  assert.ok(local.probe.sites.some(site => /后续动作（第 \d+ 列）/.test(site.role)));
  const wider = f.read('selection.py', 'def route', 'mark(pack(token));');
  const normal = f.choose([wider]).find(row => row.probe.direction === 'input');
  assert.ok(normal?.relation);
  assert.notEqual(normal.relation, local.relation);
  const [replayed] = f.choose([wider, localRead], { relation: local.relation });
  assert.equal(replayed?.relation, local.relation);
  assert.notEqual(replayed.id, normal.id);
  assert.match(f.originals(replayed.probe), /entry\.accessible/);
  assert.doesNotMatch(f.originals(replayed.probe), /entry\.active and not entry\.retired/);
  assert.match(f.originals(f.first(f.check(localRead, local.id))?.probe), /entry\.accessible/);
  const sibling = f.read('selection.py', 'def sibling', 'review(backup)');
  assert.deepEqual(f.choose([sibling], { relation: local.relation }), []);
});

test('the first save keeps the cited guarded action ahead of a browsed auxiliary action', async () => {
  const f = await open('draft', {
    'entry.mjs': `function arrange(desk) {
  const slot = desk.activeSlot;
  if (!slot) return null;
  const packet = fold(makeMark(slot.code));
  return dispatch(packet);
}
`,
    'supply.mjs': `class Desk {
  refresh(entries) {
    const ready = entries.filter(entry => entry.ready && !entry.held);
    this.activeSlot = ready[0] ?? null;
  }
}
`,
    'side.mjs': `class Display {
  refresh(entries) {
    const visible = entries.filter(row => row.visible && !row.hidden);
    this.label = visible[0] ?? null;
  }
  render() {
    const label = this.label;
    if (!label) return null;
    const badge = format(label);
    return show(badge);
  }
}
`,
  }, '装袋登记');
  const manual = f.read('guide.txt');
  const auxiliary = f.read('side.mjs', 'render()', 'return show');
  const cited = f.read('entry.mjs', 'function arrange', 'return dispatch');
  const saved = f.write(f.form('first', [
    ['flow', 'object', { item: f.item, name: '装袋登记', type: 'Capability', anchor: '装袋登记', basis: manual.evidence }],
    ['practice', 'claim', { item: f.item, target: '@flow', kind: 'observation', text: '没有可用位置时暂缓装袋。', basis: cited.evidence }],
  ]));
  assert.ok(saved.items.every(row => row.status === 'saved'));
  const first = f.originals(f.first(saved.useCheck)?.probe);
  assert.match(first, /fold\(makeMark\(slot\.code\)\)/);
  assert.match(first, /entry\.ready && !entry\.held/);

  const [reversed] = f.choose([cited, auxiliary], { anchorHints: { draftUsed: [cited.current.at], followed: [auxiliary.current.at] } });
  assert.match(f.originals(reversed.probe), /entry\.ready && !entry\.held/);
  const [explicit] = f.choose([cited, auxiliary], { anchorHints: { draftUsed: [cited.current.at], requested: [auxiliary.current.at] } });
  assert.match(f.originals(explicit.probe), /row\.visible && !row\.hidden/);
});

test('a separate later handler does not hide a guarded exit or its unread supplier', async () => {
  const f = await open('handlers', {
    'work.py': `def transfer(desk, queue):
    token = desk.current_slot
    if not token: raise LookupError('missing')
    queue.accept(queue.plan(token))
    try:
        audit()
    except Exception:
        log()

def recovered(desk, queue):
    token = desk.current_slot
    try:
        if not token: raise LookupError('missing')
        queue.accept(queue.plan(token))
    except LookupError:
        log()
    queue.finish(token)

def after_loop(desk, queue, entries):
    for entry in entries:
        audit(entry)
    token = desk.current_slot
    if not token: raise LookupError('missing')
    queue.accept(queue.plan(token))

def after_context(desk, queue):
    with borrowed():
        audit()
    token = desk.current_slot
    if not token: raise LookupError('missing')
    queue.accept(queue.plan(token))
`,
    'work.mjs': `function afterRecovery(desk, queue) {
  try {
    audit();
  } catch (error) {
    log(error);
  }
  const token = desk.current_slot;
  if (!token) throw new Error('missing');
  queue.accept(queue.plan(token));
}
`,
    'supply.py': `class Desk:
    def refresh(self, entries):
        eligible = [entry for entry in entries if entry.active and not entry.retired]
        self.current_slot = eligible[0] if eligible else None
`,
  }, 'Describe the guarded transfer');
  const narrow = f.read('work.py', 'def transfer', 'queue.accept');
  const local = narrow.current.probes.find(row => row.probe.direction === 'input');
  assert.ok(local?.relation);
  const followed = f.first(f.check(narrow, local.id));
  assert.match(f.originals(followed?.probe), /entry\.active and not entry\.retired/);
  assert.match(f.originals(followed?.probe), /if not token: raise LookupError/);

  const full = f.read('work.py', 'def transfer', 'log()');
  const [expanded] = f.choose([full], { relation: local.relation });
  assert.equal(expanded?.relation, local.relation);
  assert.match(f.originals(expanded.probe), /entry\.active and not entry\.retired/);
  const normal = f.choose([narrow], { anchorHints: { draftUsed: [narrow.current.at] } }).find(row => row.relation === local.relation);
  assert.match(f.originals(normal?.probe), /entry\.active and not entry\.retired/);

  const partialHandler = f.read('work.py', 'def recovered', 'queue.accept');
  assert.ok((partialHandler.current.probes ?? []).every(row => !row.relation));
  const recovered = f.read('work.py', 'def recovered', 'queue.finish');
  assert.ok((recovered.current.probes ?? []).every(row => !row.relation));
  assert.ok(f.choose([recovered]).every(row => !row.relation));
  const legacy = { ...f.scan, facts: f.scan.facts.map(({ mayHandleRaise, ...fact }) => fact) };
  assert.ok(f.choose([recovered], { scan: legacy }).every(row => !row.relation));
  assert.equal(f.choose([full], { relation: local.relation, scan: legacy })[0]?.relation, local.relation);

  for (const [path, entry] of [['work.py', 'def after_loop'], ['work.py', 'def after_context'], ['work.mjs', 'function afterRecovery']]) {
    const read = f.read(path, entry, 'queue.accept');
    const local = read.current.probes.find(row => row.probe.direction === 'input');
    assert.ok(local?.relation, entry);
    const [expanded] = f.choose([read], { relation: local.relation });
    assert.match(f.originals(expanded?.probe), /entry\.active and not entry\.retired/);
    if (entry === 'def after_loop') {
      assert.match(f.originals(f.first(f.check(read, local.id))?.probe), /entry\.active and not entry\.retired/);
    }
  }
});
