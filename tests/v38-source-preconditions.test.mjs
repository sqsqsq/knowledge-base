import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { createTrial } from './fixtures/try-read.mjs';
import { author } from './fixtures/v32/workspace.mjs';

const root = mkdtempSync(join(tmpdir(), 'kb-v38-source-'));
after(() => rmSync(root, { force: true, recursive: true }));
const archive = packageWorkspace(root);
const source = 'materials';

async function open(label, code, goal) {
  const fixture = createTrial(join(root, label), archive);
  const documents = { ...code, 'guide.txt': goal + '\n' };
  for (const [path, value] of Object.entries(documents)) writeFileSync(join(fixture.publicRoot, path), value);
  const kit = path => import(pathToFileURL(join(fixture.w, 'kit', path + '.mjs')).href);
  const { productionRuntime } = await kit('api/production-runtime');
  const { discoverSourceProbes } = await kit('app/production/source-discovery');
  const run = fixture.run;
  run(['init', '--config-file', '-', '--apply'], {
    format: 1, knowledge: { id: 'formal', root: fixture.k, ref: 'refs/heads/main' },
    sources: [{ id: source, kind: 'directory', root: fixture.publicRoot }],
    authoring: { identity: { strategy: 'anchored-local/1', namespace: label, period: 'test' } },
  });
  const start = run(['build', '--source', source, '--goal-file', '-'], goal);
  const task = start.task;
  const item = start.next.item;
  const read = (path, first, last = first) => {
    const lines = documents[path].split('\n');
    const begin = lines.findIndex(row => row.includes(first));
    const bounds = `${begin + 1}-${lines.findIndex((row, index) => index >= begin && row.includes(last)) + 1}`;
    const result = run(['read', task, '--item', item, '--source', source, '--path', path,
      ...(first ? ['--lines', bounds] : [])]);
    assert.ok(result.evidence && result.content);
    return result;
  };
  const { production: io } = productionRuntime(fixture.w);
  const pinned = io.state.histories(start.workspace, task, undefined, true)[0].task;
  const choose = (reads, hints) => discoverSourceProbes({ goal, scan: pinned.scan, anchors: reads.map(row => row.current.at),
    anchorHints: hints, excerpts: [], limit: 4 });
  const originals = probe => probe?.sites.map(site => {
    const { observation, content } = io.sources.read(task, pinned.sources[0], site.path, site.lines);
    assert.equal(observation.version, site.version);
    if (site.digest) assert.equal(observation.digest, site.digest);
    return content;
  }).join('\n') ?? '';
  const details = check => {
    const { review } = run(['try-read', task, '--check', '--section', '/items', '--page-size', '20', '--request-file', '-'], { at: check.at });
    return review.records.map(row => row.value);
  };
  return { item, read, choose, originals, details, ...author(run, task) };
}

test('ordinary read gives the guarded positional use and the first save can follow it to the provider', async () => {
  const f = await open('lanes', { 'drawing.mjs': `class Board {
  refresh(entries) {
    const eligible = entries.filter(entry => entry.visible && !entry.withdrawn);
    this.holder = eligible[0] ?? null;
  }
  archive(note) {
    const seat = this.holder;
    if (!seat) return null;
    const receipt = fold(convert(seat.code), note);
    return queue(receipt);
  }
  directly(note) {
    const seat = this.holder;
    if (!seat) return null;
    dispatch(seat.code, note);
  }
${Array.from({ length: 8 }, (_, i) => `  badge${i}(document) {
    const seat = this.holder;
    if (!seat) return null;
    paint${i}(seat, document);
  }`).join('\n')}
}
` }, '绘图交存');
  const manual = f.read('guide.txt');
  const action = f.read('drawing.mjs', 'archive(note)', 'return queue(receipt)');
  const noise = f.read('drawing.mjs', 'badge0', 'paint7');
  const saved = f.write(f.form('first', [
    ['board', 'object', { item: f.item, name: '绘图交存', type: 'Capability', anchor: '绘图交存', basis: manual.evidence }],
    ['draft', 'claim', { item: f.item, target: '@board', kind: 'observation', text: '绘图交存时没有可用位置就暂缓。', basis: manual.evidence }],
  ]));
  assert.ok(saved.items.every(row => row.status === 'saved'));
  const details = f.details(saved.useCheck);
  const main = details.find(row => row.probe?.direction === 'input' && row.observation === 'present' &&
    /entry\.visible && !entry\.withdrawn/.test(f.originals(row.probe)) && /fold\(convert\(seat\.code\), note\)/.test(f.originals(row.probe)));
  assert.ok(main, JSON.stringify(details.filter(row => row.probe).map(row => row.probe)));
  assert.match(f.originals(main.probe), /if \(!seat\) return null/);
  const local = f.originals(action.current.probes?.[0]?.probe);
  assert.match(local, /if \(!seat\) return null/);
  assert.match(local, /fold\(convert\(seat\.code\), note\)/);
  assert.doesNotMatch(local, /entry\.visible/);
  const alternative = f.choose([action, noise], { requested: [noise.current.at] })[0]?.probe;
  assert.match(f.originals(alternative), /paint\d\(seat, document\)|const seat = this\.holder/);
  assert.ok(Number(alternative.sites[0].lines.split('-')[0]) >= Number(noise.lines.split('-')[0]));

  const direct = f.read('drawing.mjs', 'directly(note)', 'dispatch(seat.code, note)');
  const directProbe = f.choose([direct]).find(({ probe }) => probe.direction === 'input');
  assert.match(f.originals(directProbe?.probe), /dispatch\(seat\.code, note\)/);
  assert.match(f.originals(directProbe?.probe), /if \(!seat\) return null/);
});

test('a separated supplier filter survives the first save without widening the local evidence', async () => {
  const f = await open('stations', { 'prepare.py': `class Provider:
    def setup(self, stations):
        free = [station for station in stations if station.enabled and not station.reserved]
        check_queue()
        count_events()
        self.next_station = free[0] if free else None

    def replace(self, stations, confirmed):
        free = [station for station in stations if station.temporary]
        free = confirmed
        self.reserve_station = free[0] if free else None
`, 'work.py': `def transfer(desk, queue):
    picked = desk.next_station
    if not picked: raise LookupError('station missing')
    job = queue.accept(queue.plan(picked))
    return job

def overridden(desk, queue, manual):
    picked = desk.next_station
    if not picked: raise LookupError('original station missing')
    picked = manual
    job = queue.accept(queue.plan(picked))
    return job

def reserve(desk, queue):
    picked = desk.reserve_station
    if not picked: raise LookupError('reserve station missing')
    job = queue.accept(queue.plan(picked))
    return job
` }, '说明目录入列');
  const manual = f.read('guide.txt');
  const action = f.read('work.py', 'def transfer', 'return job');
  const saved = f.write(f.form('first', [
    ['catalog', 'object', { item: f.item, type: 'Capability', name: '目录入列', anchor: '目录入列', basis: manual.evidence }],
    ['draft', 'claim', { item: f.item, target: '@catalog', kind: 'observation', text: '目录入列时没有可用位置就暂缓。', basis: manual.evidence }],
  ]));
  assert.ok(saved.items.every(row => row.status === 'saved'));
  const filter = /station\.enabled and not station\.reserved/;
  const assignment = /self\.next_station = free\[0\] if free else None/;
  const use = /queue\.accept\(queue\.plan\(picked\)\)/;
  const items = f.details(saved.useCheck);
  const chosen = items.find(row => row.observation === 'present' && row.probe?.direction === 'input' &&
    assignment.test(f.originals(row.probe)) && use.test(f.originals(row.probe)));
  assert.ok(chosen);
  const actual = f.originals(chosen.probe);
  assert.match(actual, filter);
  assert.match(actual, /picked = desk\.next_station[\s\S]*if not picked: raise/);
  assert.doesNotMatch(actual, /check_queue\(\)|count_events\(\)/);
  assert.ok(chosen.probe.sites.length <= 4);

  const guard = f.read('work.py', "raise LookupError('station missing')");
  const narrow = f.choose([guard])[0]?.probe;
  assert.ok(narrow && narrow.sites[0].lines === guard.lines);
  const directed = f.choose([action, guard], { requested: [guard.current.at] })[0]?.probe;
  assert.ok(directed && directed.sites[0].lines === guard.lines);

  const override = f.read('work.py', 'def overridden', 'return job');
  const oldValue = f.choose([override]).find(row => row.probe.direction === 'input');
  assert.ok(oldValue);
  assert.doesNotMatch(f.originals(oldValue.probe), use);

  const reserve = f.read('work.py', 'def reserve', 'return job');
  const replaced = f.choose([reserve]).find(row => row.probe.direction === 'input');
  assert.ok(replaced);
  assert.match(f.originals(replaced.probe), /free = confirmed/);
  assert.doesNotMatch(f.originals(replaced.probe), /station\.temporary/);
});

test('a qualification and the use of the controlled result stay together while selection follows the unread endpoint', async () => {
  const f = await open('dispatch', { 'press.py': `def qualifies(letter):
    return letter.signed and letter.authorized

def assemble(letter):
    return letter.packet if letter.sorted else None

def stage(letter, desk):
    if qualifies(letter) and desk.available:
        form = assemble(letter)
        post(form.code)
        count(letter)

def supplied(letter, desk):
    if qualifies(letter) and desk.available:
        result = desk.assemble(letter)
        post(result.code)

def replaced(letter, desk, manual):
    if qualifies(letter) and desk.available:
        form = assemble(letter)
        form = manual
        post(form.code)
` }, '说明批件流转');
  const action = f.read('press.py', 'def stage', 'count(letter)');
  const decision = f.read('press.py', 'def qualifies', 'return letter.signed');
  const output = f.read('press.py', 'def assemble', 'return letter.packet');
  for (const [records, lead] of [[[action, decision], /letter\.sorted/], [[action, output], /letter\.authorized/]]) {
    const first = f.choose(records)[0]?.probe;
    const text = f.originals(first);
    assert.equal(first?.direction, 'effect');
    assert.match(text, /qualifies\(letter\) and desk\.available/);
    assert.match(text, /form = assemble\(letter\)[\s\S]*post\(form\.code\)/);
    assert.match(text, /letter\.signed and letter\.authorized/);
    assert.match(text, /letter\.packet if letter\.sorted/);
    assert.match(f.originals({ sites: [first.sites[1]] }), lead);
    assert.doesNotMatch(text, /count\(letter\)/);
  }
  const local = f.originals(action.current.probes?.[0]?.probe);
  assert.match(local, /qualifies\(letter\) and desk\.available[\s\S]*form = assemble\(letter\)[\s\S]*post\(form\.code\)/);
  assert.doesNotMatch(local, /letter\.authorized|letter\.sorted/);

  const uncertain = f.read('press.py', 'def supplied', 'post(result.code)');
  const incomplete = f.choose([uncertain])[0]?.probe;
  assert.match(f.originals(incomplete), /result = desk\.assemble\(letter\)[\s\S]*post\(result\.code\)/);
  assert.doesNotMatch(f.originals(incomplete), /letter\.packet if letter\.sorted/);
  assert.match(incomplete.distinction, /实现仍待查/);

  const replaced = f.read('press.py', 'def replaced', 'post(form.code)');
  assert.ok(f.choose([replaced]).every(({ probe }) => !probe.distinction.includes('资格、产出调用和结果的实际使用')));
});

test('joint flow, callback scope and endpoint truncation keep the claims aligned with the sources', async t => {
  const f = await open('qualified', { 'paper.py': `def qualifies(letter):
    return letter.signed and letter.authorized

def assemble(letter):
    return letter.packet if letter.sorted else None

def joined(letter, desk):
    if qualifies(letter) and desk.available:
        count(letter)
    form = assemble(letter)
    post(form.code)

def shared_consumer(letter, desk, fallback):
    form = fallback
    if qualifies(letter) and desk.available:
        form = assemble(letter)
    post(form.code)

def spaced(letter, desk):
    if qualifies(letter) and desk.available:


        form = assemble(letter)


        post(form.code)
`, 'callbacks.mjs': `function eligible(record) { return record.confirmed; }
function open(record) { return record.selection; }
function shadowed(record, rows) {
  if (eligible(record)) {
    const form = open(record);
    post(rows.map(form => form.code));
  }
}
function captured(record, rows) {
  if (eligible(record)) {
    const form = open(record);
    post(form.code, rows.map(form => form.code));
  }
}
` }, '说明共同后继');
  const isChain = probe => probe.reason === '资格判断控制产出及其实际使用';
  await t.test('an action reached by both sides of a join is not controlled by the earlier decision', () => {
    const joined = f.read('paper.py', 'def joined', 'post(form.code)');
    assert.ok(f.choose([joined]).every(({ probe }) => !isChain(probe)));
  });
  await t.test('a guarded result reaches the shared consumer along its own branch', () => {
    const shared = f.read('paper.py', 'def shared_consumer', 'post(form.code)');
    const chain = f.choose([shared]).find(({ probe }) => isChain(probe));
    assert.ok(chain);
    const text = f.originals(chain.probe);
    assert.match(text, /if qualifies\(letter\) and desk\.available:\n        form = assemble\(letter\)\n    post\(form\.code\)/);
    assert.match(text, /return letter\.packet if letter\.sorted else None/);
  });
  await t.test('a callback parameter does not consume a same-named result from the outer call', () => {
    const shadow = f.read('callbacks.mjs', 'function shadowed', 'post(rows.map');
    assert.ok(f.choose([shadow]).every(({ probe }) => !isChain(probe)));
    const actual = f.read('callbacks.mjs', 'function captured', 'post(form.code');
    const chain = f.choose([actual]).find(({ probe }) => isChain(probe));
    assert.match(f.originals(chain?.probe), /post\(form\.code, rows\.map\(form => form\.code\)\)/);
  });
  await t.test('a remaining slot supplies one endpoint and describes the other as omitted', () => {
    const spaced = f.read('paper.py', 'def spaced', 'post(form.code)');
    const chain = f.choose([spaced]).find(({ probe }) => isChain(probe));
    assert.ok(chain);
    const material = f.originals(chain.probe);
    assert.match(material, /if qualifies\(letter\) and desk\.available/);
    assert.match(material, /form = assemble\(letter\)/);
    assert.match(material, /post\(form\.code\)/);
    assert.notEqual(/letter\.signed and letter\.authorized/.test(material), /letter\.packet if letter\.sorted/.test(material));
    assert.match(chain.probe.distinction, /实现仍待查/);
  });
});

test('a guarded group can surface its unread sibling without inventing transfer between the calls', async () => {
  const f = await open('trays', { 'tray.mjs': `class Station {
  operate(ticket) {
    if (ticket.released) {
      this.reset();
      this.mount();
      this.report();
    }
    return ticket;
  }
  reset() {
    this.selected = null;
  }
  mount() {
    this.selected = this.trays.find(tray => tray.available);
  }
  report() {
    this.reported = this.selected;
  }
}
` }, '说明托盘处理');
  const action = f.read('tray.mjs', 'operate(ticket)', 'return ticket');
  const head = f.read('tray.mjs', 'reset() {', 'this.selected = null');
  const tail = f.read('tray.mjs', 'report() {', 'this.reported =');
  const first = f.choose([action, head, tail]).find(({ probe }) => probe.direction === 'effect' &&
    /tray\.available/.test(f.originals({ sites: probe.sites.slice(1, 2) })));
  const material = f.originals(first?.probe);
  assert.equal(first?.probe.direction, 'effect');
  assert.match(material, /if \(ticket\.released\)[\s\S]*this\.reset\(\)[\s\S]*this\.mount\(\)[\s\S]*this\.report\(\)/);
  assert.match(f.originals({ sites: [first.probe.sites[1]] }), /tray\.available/);
  assert.match(first.probe.distinction, /并列/);
  const middle = f.read('tray.mjs', 'mount() {', 'tray.available');
  assert.ok(f.choose([action, head, middle, tail]).every(({ probe }) => !probe.distinction.includes('并列调用')));
});
