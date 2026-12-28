import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { buildWorkspace } from '../scripts/build.mjs';

const root = mkdtempSync(join(tmpdir(), 'kb-v36-source-'));
after(() => rmSync(root, { recursive: true, force: true }));
const workspace = join(root, 'workspace');
const originals = join(root, 'originals');
mkdirSync(originals);
buildWorkspace(workspace);
const kit = file => import(pathToFileURL(join(workspace, 'kit', file + '.mjs')).href);
const { assemble } = await kit('api/workspace');
const { productionRuntime } = await kit('api/production-runtime');
const { discoverSourceProbes } = await kit('app/production/source-discovery');
const { sourceSnapshot } = await kit('ports/source');
const goal = 'Describe which actions still take place';
const sources = {
  'operation.mjs': `function resolve(records) {
  if (!records.length) {
    return null;
  }
  return records.find(record => record.valid);
}
function apply(records, ledger) {
  const chosen = resolve(records);
  if (!chosen) return null;
  ledger.actual = chosen.code;
  return ledger;
}
function locate(records) {
  return records.find(record => record.approved);
}
function replenish(records, ledger) {
  const entry = locate(records);
  if (!entry) return null;
  ledger.reserve = entry.code;
  return ledger;
}
`,
  'panels.mjs': Array.from({ length: 8 }, (_, i) => `function flag${i}(icon) {
  return icon.layer && !icon.hidden;
}
function view${i}(icon) {
  if (flag${i}(icon)) return 'hover';
  return 'base';
}`).join('\n'),
  'desk.mjs': `class Desk {
  issue(entry) { return entry.active; }
}
function run(desk, entry) {
  return desk.issue(entry);
}
`,
  'relay.mjs': `function relay(client, id) {
  const payload = client.fetch(id);
  save(payload);
}
`,
  'brief.md': 'The log stays with the person in charge until the end of the shift.\n',
  'selection-provider.mjs': `function refresh(store, records) {
  const enabled = records.filter(record => record.open && !record.retired);
  store.currentToken = enabled[0] ?? null;
}
`,
  'delivery.mjs': `function transfer(store, sheet, confirmed) {
  const token = store.currentToken;
  if (!token) return 'blocked';
  if (confirmed) send({ entry: token.number, batch: sheet.batch });
  return 'done';
}
`,
  'widgets.mjs': Array.from({ length: 9 }, (_, i) => `function decorate${i}(store) {
  const card = store.currentToken;
  if (!card) return 'blocked';
  display${i}(card);
  return 'done';
}`).join('\n'),
  'raise-main.py': `def transfer(store, sheet, confirmed):
    token = store.currentToken
    if not token:
        raise ValueError('missing token')
    if confirmed:
        send({'entry': token.number, 'batch': sheet.batch})
`,
  'raise-widgets.py': Array.from({ length: 9 }, (_, i) => `def decorate${i}(store):
    card = store.currentToken
    if not card:
        raise ValueError('missing token')
    display${i}(card)
`).join('\n'),
  'throw-main.mjs': `function transfer(store, sheet, confirmed) {
  const token = store.currentToken;
  if (!token) throw new Error('missing token');
  if (confirmed) send({ entry: token.number, batch: sheet.batch });
}
`,
  'throw-widgets.mjs': Array.from({ length: 9 }, (_, i) => `function decorate${i}(store) {
  const card = store.currentToken;
  if (!card) throw new Error('missing token');
  display${i}(card);
}`).join('\n'),
  'caught.mjs': `function reflect(store, sheet, confirmed) {
  const token = store.currentToken;
  try {
    if (!token) throw new Error('missing token');
    if (confirmed) send({ entry: token.number, batch: sheet.batch });
  } catch (error) { log(error); }
  audit();
}
`,
  'speech.py': `def send(elements, destination, priority):
    return publish(elements, route_code=destination, volume_tag=priority)

def admit(register):
    entry = register.deck.current_line
    if not entry:
        return None
    return send_message(entry)
`,
  'rehearsal.py': `def compose(tracks, cue):
    if not tracks:
        return cue
    ranked = [track for track in tracks if track.ready and not track.muted]
    selected = tracks[0]
    if ranked:
        selected = ranked[0]
    cue.route_code = selected.path
    cue.volume_tag = selected.level
    return cue

def distribute(tracks, cue):
    route = compose(tracks, cue)
    deliver(route)

class Deck:
    def refresh(self, entries):
        active = [entry for entry in entries if entry.valid]
        self.current_line = active[0] if active else None
`,
  'lighting.mjs': `function send(channels, route, depth) {
  return emit(channels, { beamId: route, strengthId: depth });
}
`,
  'staging.mjs': `function prepare(channels, frame, verbose) {
  const matching = channels.filter(item => item.enabled && !item.blocked);
  const source = matching[0] ?? channels[0];
  if (!source) return frame;
  if (verbose) trace(source);
  frame.beamId = source.beam;
  frame.strengthId = source.level;
  return frame;
}
function project(channels, frame) {
  const result = prepare(channels, frame);
  return show(result);
}
`,
  'decoys.mjs': `function separate(a, b, value) {
  a.beamId = value;
  b.strengthId = value;
  return a;
}
function switchObject(frame, replacement, value) {
  frame.beamId = value;
  frame = replacement;
  frame.strengthId = value;
  return frame;
}
function exclusive(frame, x) {
  if (x) frame.beamId = x;
  else frame.strengthId = x;
  return frame;
}
function display(frame) {
  return [frame.beamId, frame.strengthId];
}
function differentResults(factory, value) {
  factory().beamId = value;
  factory().strengthId = value;
}
`,
};
for (const [path, content] of Object.entries(sources)) writeFileSync(join(originals, path), content);
const id = 'selection';
const call = assemble(workspace, { version: 'v36-selection-test' });
call(['init', '--config-file', '-', '--apply'], JSON.stringify({ format: 1, sources: [{ id, kind: 'directory', root: originals }] }));
const built = call(['build', '--source', id, '--goal-file', '-'], goal);
const { production: io } = productionRuntime(workspace);
const { task } = io.state.histories(built.workspace, built.task, undefined, true)[0];
const pinned = task.sources[0];
const line = (path, text) => sources[path].split('\n').findIndex(row => row.includes(text)) + 1;
function at(path, first, last = first) {
  const lines = first === undefined ? undefined : `${line(path, first)}-${line(path, last)}`;
  const { observation } = io.sources.read(task.task, pinned, path, lines);
  assert.ok(observation.digest);
  return { source: id, snapshot: sourceSnapshot(pinned), path, lines, version: observation.version, digest: observation.digest };
}
function select(anchors, options = {}) {
  return discoverSourceProbes({ goal, scan: task.scan, anchors, excerpts: [], limit: 4, ...options });
}
function original(probe, path) {
  assert.ok(probe);
  return probe.sites.filter(site => !path || site.path === path).map(site => {
    const { observation, content } = io.sources.read(task.task, pinned, site.path, site.lines);
    if (site.digest) assert.equal(site.digest, observation.digest);
    assert.equal(site.version, observation.version);
    return content;
  }).join('\n');
}
const action = at('operation.mjs', 'const chosen', 'ledger.actual');
const extras = Array.from({ length: 8 }, (_, i) => at('panels.mjs', `if (flag${i}(icon))`));

test('authorized requested ranges select different origins before same-direction candidates are cut', () => {
  const anchors = [action, ...extras];
  const [fromAction] = select(anchors, { anchorHints: { requested: [action] } });
  assert.match(original(fromAction.probe), /const chosen = resolve[\s\S]*records\.find/);
  const unhinted = select(extras)[0].probe.sites[0].lines;
  const other = extras.find(position => position.lines !== unhinted);
  const [fromOther] = select([...extras].reverse().concat(action), { anchorHints: { requested: [other] } });
  assert.equal(fromOther.probe.sites[0].lines, other.lines);
  assert.equal(fromOther.probe.sites[0].path, other.path);
  assert.match(original(fromOther.probe), /if \(flag\d+\(icon\)\)[\s\S]*icon\.layer/);
});

test('a weaker requested implementation still comes before a rewarding followed location', () => {
  const requested = at('desk.mjs', 'return desk.issue');
  const followed = at('operation.mjs', 'records.find(record => record.valid)');
  const [preferred] = select([requested, followed], { anchorHints: { requested: [requested], followed: [followed] } });
  assert.equal(preferred.probe.sites[0].path, requested.path);
  assert.match(original(preferred.probe), /return desk\.issue[\s\S]*return entry\.active/);
});

test('a requested call without an implementation still leads to its newly available local consequence', () => {
  const requested = at('relay.mjs', 'const payload');
  const consequence = at('relay.mjs', 'save(payload)');
  const unrelated = at('operation.mjs', 'const chosen = resolve');
  const [preferred] = select([requested, unrelated], { anchorHints: { requested: [requested] } });
  assert.equal(preferred.probe.sites[0].path, requested.path);
  assert.match(original(preferred.probe), /client\.fetch\(id\)[\s\S]*save\(payload\)/);

  const [alreadyRead] = select([requested, consequence, unrelated], { anchorHints: { requested: [requested] } });
  assert.equal(alreadyRead.probe.sites[0].path, unrelated.path);
});

test('explicit whole-file evidence follows the chosen file while exact ranges take precedence', () => {
  const left = at('operation.mjs');
  const right = at('panels.mjs');
  for (const chosen of [left, right]) {
    const [first] = select([left, right], { anchorHints: { requested: [chosen] } });
    assert.equal(first.probe.sites[0].path, chosen.path);
  }
  const chosen = extras[4];
  const [narrow] = select([left, right], { anchorHints: { requested: [left, chosen] } });
  assert.equal(narrow.probe.sites[0].path, chosen.path);
  assert.equal(narrow.probe.sites[0].lines, chosen.lines);
});

test('a requested write or guard can start the return-value comparison without changing its identity', () => {
  const leftCall = at('operation.mjs', 'const chosen = resolve');
  const rightCall = at('operation.mjs', 'const entry = locate');
  const left = at('operation.mjs', 'ledger.actual');
  const right = at('operation.mjs', 'ledger.reserve');
  const guard = at('operation.mjs', 'if (!entry)');
  const anchors = [leftCall, rightCall, left, right, guard];
  for (const [requested, origin, value] of [[left, leftCall, /record\.valid/], [right, rightCall, /record\.approved/],
    [guard, rightCall, /record\.approved/]]) {
    const before = select([origin, requested]).find(({ probe }) => probe.direction === 'effect');
    const [first] = select(anchors, { anchorHints: { requested: [requested] } });
    assert.equal(first.probe.sites[0].lines, requested.lines);
    assert.equal(first.id, before?.id);
    assert.match(original(first.probe), value);
    assert.ok(first.probe.sites.some(site => site.path === origin.path && site.lines === origin.lines));
  }
});

test('default prioritizes the returned value used in a write and ignores hints outside authorized anchors', () => {
  const anchors = [action, ...extras];
  const [first] = select(anchors);
  assert.equal(first.probe.sites[0].path, action.path);
  const [used] = select(anchors, { anchorHints: { used: [extras[1]] } });
  assert.equal(used.probe.sites[0].path, 'panels.mjs');
  assert.equal(used.probe.sites[0].lines, extras[1].lines);
  for (const hint of [at('panels.mjs', 'function flag0(icon)'), { ...extras[0], version: 'another-version' },
    { ...extras[0], snapshot: 'another-snapshot' }, { ...extras[0], lines: undefined }]) {
    assert.deepEqual(select(anchors, { anchorHints: { requested: [hint] } }), select(anchors));
  }
  assert.deepEqual(select([...anchors].reverse()), select(anchors));
});

test('reading similar auxiliary guards does not hide the value that also supplies the actual payload', () => {
  const manual = at('brief.md');
  const established = { used: [manual] };
  const main = at('delivery.mjs', 'const token', 'if (confirmed)');
  const auxiliary = at('widgets.mjs', 'function decorate0', 'display8(card)');
  const describe = probe => probe.sites[0].path;
  for (const positions of [[manual, main], [manual, main, auxiliary], [auxiliary, manual, main]]) {
    const [first] = select(positions, { anchorHints: established });
    assert.equal(describe(first.probe), main.path);
    assert.match(original(first.probe, 'selection-provider.mjs'), /record\.open && !record\.retired/);
  }
  const oneWidget = at('widgets.mjs', 'display4(card)');
  const [first] = select([manual, main, auxiliary, oneWidget], { anchorHints: { ...established, requested: [oneWidget] } });
  assert.equal(describe(first.probe), auxiliary.path);
  assert.match(original(first.probe), /display4\(card\)/);
});

test('a guarded raise or throw differentiates a later named payload from an auxiliary argument', () => {
  const manual = at('brief.md');
  for (const [extension, first] of [['raise', 'token ='], ['throw', 'const token']]) {
    const suffix = extension === 'raise' ? 'py' : 'mjs';
    const main = at(`${extension}-main.${suffix}`, first, 'send(');
    const auxiliary = at(`${extension}-widgets.${suffix}`, 'decorate0(store)', 'display8(card)');
    const [selected] = select([manual, main, auxiliary], { anchorHints: { used: [manual] } });
    assert.equal(selected.probe.sites[0].path, main.path);
    assert.match(original(selected.probe, 'selection-provider.mjs'), /record\.open && !record\.retired/);
  }
});

test('a locally caught throw does not break a tie as a guarded exit', () => {
  const caught = at('caught.mjs', 'const token', 'audit()');
  const auxiliary = at('throw-widgets.mjs', 'decorate0(store)', 'display8(card)');
  const withoutThrow = { ...task.scan, facts: task.scan.facts.filter(fact => fact.path !== caught.path || fact.op !== 'raise') };
  assert.ok(task.scan.facts.some(fact => fact.path === caught.path && fact.op === 'catch'));
  assert.deepEqual(select([caught, auxiliary], { limit: 1 }), select([caught, auxiliary], { limit: 1, scan: withoutThrow }));
});

test('following a separately read guard keeps the real counterpart second and preserves the issue identity', () => {
  const read = at('speech.py', 'entry = register.deck.current_line');
  const guard = at('speech.py', 'if not entry:');
  const initial = select([read, guard]).find(({ probe }) => probe.direction === 'input');
  const [focused] = select([read, guard], { anchorHints: { requested: [guard] } });
  assert.equal(focused.id, initial?.id);
  assert.equal(focused.probe.sites[0].lines, guard.lines);
  assert.equal(focused.probe.sites[1].path, 'rehearsal.py');
  assert.match(original(focused.probe, 'rehearsal.py'), /self\.current_line = active\[0\]/);
});

test('Python paired writes expose the filter, fallback, empty path and actual writing object', () => {
  const emission = at('speech.py', 'return publish');
  const probe = select([emission]).find(({ probe }) => probe.direction === 'alternative')?.probe;
  const text = original(probe, 'rehearsal.py');
  assert.match(text, /if not tracks:[\s\S]*return cue/);
  assert.match(text, /track\.ready and not track\.muted[\s\S]*selected = tracks\[0\][\s\S]*if ranked:[\s\S]*selected = ranked\[0\]/);
  assert.match(text, /cue\.route_code = selected\.path[\s\S]*cue\.volume_tag = selected\.level/);
  assert.ok(probe.sites.length <= 4);
  const end = at('rehearsal.py', 'cue.volume_tag');
  const [next] = select([...extras, emission, end], { anchorHints: { followed: [end] } });
  assert.equal(next.probe.direction, 'caller');
  assert.match(original(next.probe), /route = compose[\s\S]*deliver\(route\)/);
});

test('JavaScript paired writes retain concrete fallback and exclude different, replaced or exclusive objects', () => {
  const origin = at('lighting.mjs', 'return emit');
  const alternatives = select([origin], { limit: 12 }).filter(({ probe }) => probe.direction === 'alternative');
  assert.ok(alternatives.length);
  assert.ok(alternatives.every(({ probe }) => probe.sites.every(site => site.path !== 'decoys.mjs')));
  const text = original(alternatives[0].probe, 'staging.mjs');
  assert.match(text, /item\.enabled && !item\.blocked[\s\S]*matching\[0\] \?\? channels\[0\]/);
  assert.match(text, /if \(!source\) return frame/);
  assert.doesNotMatch(text, /if \(verbose\)/);
  assert.match(text, /frame\.beamId = source\.beam[\s\S]*frame\.strengthId = source\.level/);
  const written = at('staging.mjs', 'frame.beamId');
  const reverse = select([written], { anchorHints: { requested: [written] } }).find(({ probe }) => probe.direction === 'alternative');
  assert.equal(reverse?.probe.sites[0].path, 'staging.mjs');
  assert.equal(reverse?.probe.sites[1].path, 'lighting.mjs');
  assert.match(original(reverse?.probe, 'staging.mjs'), /item\.enabled && !item\.blocked[\s\S]*frame\.strengthId = source\.level/);
});
