import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { buildWorkspace } from '../scripts/build.mjs';

const root = mkdtempSync(join(tmpdir(), 'kb-v35-source-'));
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
const goal = 'Describe processing after a survey request';
const source = 'survey';
const originalsByPath = {
  '00-other.py': Array.from({ length: 38 }, (_, i) => `def unrelated_${i}(x, y):\n    if x:\n        y.flag = x\n    return y\n`).join('\n'),
  '01-request.py': `from engine import allowed, compose

def request(account, cases, batch, sector):
    active = account.ledger.current_slice
    eligible = active
    if not eligible:
        return 'try later'
    if allowed(eligible):
        results = compose(cases, eligible, batch_id=batch, sector_id=sector)
        deliver(results)
    return 'recorded'

def revised(account, alternate):
    active = account.ledger.current_slice
    active = alternate
    if not active:
        return 'try later'
    return 'recorded'

def override(account, correction):
    account.ledger.current_slice = correction
    if not account.ledger.current_slice:
        return 'try later'
    return 'recorded'
`,
  'self-update.py': `class Queue:
    def refresh(self, rows):
        self.next_batch = rows[0] if rows else None

def update(account, fallback):
    account.next_batch = account.next_batch or fallback

def update_after_override(account, override):
    account.selected_rows = override
    account.selected_rows = select_slice(account.selected_rows)
`,
  'engine.py': `class Ledger:
    def refresh(self, slices):
        open_slices = [s for s in slices if s.ready and not s.archived]
        self.current_slice = open_slices[0] if open_slices else None
        return self.current_slice

def allowed(eligible):
    return (eligible.enabled
        and not eligible.expired)

def compose(items, area, *, batch_id, sector_id):
    if not area.authorized:
        return []
    return [item for item in items if item.enabled]
`,
  'later.py': `class Supplement(Engine):
    def compose(self, items, area, batch, sector):
        parcel = super().compose(items, area)
        parcel.batch_id = batch
        parcel.sector_id = sector
        return parcel

    def run(self, items, area, batch, sector):
        if not area.closed:
            data = self.compose(items, area, batch, sector)
            send(data)
`,
  'unrelated.py': `def allowed(eligible, *, rejected):
    return rejected

class Stranger:
    def compose(self, value):
        return value

def read_only(parcel):
    publish(parcel.batch_id, parcel.sector_id)

def separate(left, right):
    left.batch_id = 7
    right.sector_id = 8
    return right

def exclusive(parcel, ready):
    if ready:
        parcel.batch_id = 7
    else:
        parcel.sector_id = 8
    return parcel

def rebound(parcel, replacement):
    parcel.batch_id = 7
    parcel = replacement
    parcel.sector_id = 8
    return parcel
`,
  'fixed.mjs': `function build(disabled, rows) {
  if (!disabled) return rows.filter(row => row.active);
  return [];
}
function start(rows, target) {
  const output = build(true, rows);
  target.set(output);
}
`,
  'spread.mjs': `function choose(input) {
  return input.filter(row => row.active);
}
function append(input, target) {
  const rows = choose(input);
  target.push(...rows);
}
function unrelated(input, policy, target) {
  const rows = choose(input);
  target.push(...policy.rows);
}
`,
  'methods.py': `class Desk:
    def issue(self, entry):
        return entry.approved and not entry.expired

def use_object(desk, entry):
    result = desk.issue(entry)
    if result:
        publish(entry)

def use_unqualified(entry):
    result = issue(entry)
    if result:
        archive(entry)

def direct_write(desk, entry, order):
    order.result = desk.issue(entry)

def check(entry):
    return entry.approved

def property_only(entry, policy):
    enabled = check(entry)
    if policy.enabled:
        publish(entry)

def keyword_only(entry, fallback):
    enabled = check(entry)
    send(enabled=fallback)

def real_use(entry):
    enabled = check(entry)
    if enabled:
        publish(entry)
`,
};
for (const [path, text] of Object.entries(originalsByPath)) writeFileSync(join(originals, path), text);
const api = assemble(workspace, { version: 'v35-source-test' });
const run = (args, input = '') => api(args, typeof input === 'string' ? input : JSON.stringify(input));
run(['init', '--config-file', '-', '--apply'], { format: 1, sources: [{ id: source, kind: 'directory', root: originals }] });
const built = run(['build', '--source', source, '--goal-file', '-'], goal);
assert.ok(built.next.item);
const { production: io } = productionRuntime(workspace);
const { task } = io.state.histories(built.workspace, built.task, undefined, true)[0];
const pinned = task.sources[0];
const original = (path, lines) => io.sources.read(task.task, pinned, path, lines);
const locate = (path, text) => originalsByPath[path].split('\n').findIndex(line => line.includes(text)) + 1;
function at(path, start, end = start) {
  if (typeof start === 'string') start = locate(path, start);
  if (typeof end === 'string') end = locate(path, end);
  const lines = `${start}-${end}`;
  const { observation } = original(path, lines);
  assert.ok(observation.digest);
  return { source, path, snapshot: sourceSnapshot(pinned), version: observation.version, lines, digest: observation.digest };
}
const main = () => at('01-request.py', 'active = account', 'deliver(results)');
const extension = () => at('later.py', 'parcel = super()', 'return parcel');
const select = (anchors, scan = task.scan, limit = 12) => discoverSourceProbes({ goal, anchors, scan, excerpts: [], limit })
  .filter(({ probe }) => probe.direction).map(({ probe }) => probe);
function readSites(probe) {
  assert.ok(probe, 'direction was not selected');
  assert.ok(probe.sites.length <= 4);
  return probe.sites.map(site => {
    const { content, observation } = original(site.path, site.lines);
    assert.equal(site.version, observation.version);
    if (site.digest) assert.equal(site.digest, observation.digest);
    return content;
  }).join('\n');
}

test('a normal narrow read explains the value already used without disclosing another location', () => {
  const place = main();
  const result = run(['read', built.task, '--item', built.next.item, '--source', source, '--path', place.path, '--lines', place.lines]);
  assert.equal(result.result, 'ok');
  const probe = result.current.probes[0].probe;
  assert.equal(probe.direction, 'input');
  assert.match(readSites(probe), /account\.ledger\.current_slice[\s\S]*not eligible/);
  assert.ok(probe.sites.every(site => site.path === place.path));
  const same = run(['read', built.task, '--item', built.next.item, '--source', source, '--path', place.path, '--lines', place.lines, '--independent']);
  assert.equal(same.current, undefined);
});

test('late registered positions offer selection, concrete returns and alternate producers before the result limit', () => {
  const clutter = Array.from({ length: 38 }, (_, i) => at('00-other.py', i * 5 + 1, i * 5 + 4));
  const probes = select([...clutter, main()], task.scan, 4);
  const input = probes.find(probe => probe.direction === 'input');
  assert.match(readSites(input), /ready and not s\.archived/);
  assert.match(readSites(input), /open_slices\[0\] if open_slices else None/);
  const effect = probes.find(probe => probe.direction === 'effect');
  assert.match(readSites(effect), /eligible\.enabled[\s\S]*eligible\.expired|not area\.authorized[\s\S]*return \[\]/);
  const alternative = probes.find(probe => probe.direction === 'alternative');
  assert.match(readSites(alternative), /batch_id=batch, sector_id=sector[\s\S]*parcel\.batch_id = batch[\s\S]*parcel\.sector_id = sector/);
  assert.ok(probes.every(probe => probe.sites.every(site => site.path !== 'unrelated.py')));
});

test('metadata can be omitted and reassignments cannot lend an earlier input to a later guard', () => {
  const stripped = { ...task.scan, facts: task.scan.facts.map(({ member, fromMember, arguments: values, declaration, origin, ...fact }) => fact) };
  const input = select([main()], stripped).find(probe => probe.direction === 'input');
  assert.match(readSites(input), /ready and not s\.archived/);
  const changed = at('01-request.py', 'active = alternate', 'if not active');
  assert.ok(!select([changed], stripped).some(probe => probe.direction === 'input' && probe.sites.some(site => site.path === 'engine.py')));
});

test('a newly acquired alternate producer leads to the guarded use of its result', () => {
  const first = select([main()], task.scan, 4);
  assert.ok(!first.some(probe => probe.direction === 'caller'));
  const follow = select([main(), extension()], task.scan, 4);
  const caller = follow.find(probe => probe.direction === 'caller');
  assert.match(readSites(caller), /self\.compose\(items, area, batch, sector\)[\s\S]*send\(data\)[\s\S]*not area\.closed/);
  assert.ok(!caller.sites.some(site => site.lines === '3-3' || site.path !== 'later.py'));
});

test('same-file fixed input keeps a contrary condition distinct from supported outputs', () => {
  const effect = select([at('fixed.mjs', 'const output', 'target.set')]).find(probe => probe.direction === 'effect');
  assert.match(readSites(effect), /if \(!disabled\) return rows\.filter[\s\S]*return \[\]/);
  assert.match(effect.distinction, /所列条件为假/);
});

test('an unknown receiver gives a limited method lead while a bare call cannot attach to the method', () => {
  const use = at('methods.py', 'result = desk.issue', 'if result:');
  const effect = select([use]).find(probe => probe.direction === 'effect');
  assert.match(readSites(effect), /desk\.issue\(entry\)[\s\S]*entry\.approved and not entry\.expired/);
  assert.ok(effect.limitations.some(text => text.includes('绑定')));
  const direct = select([at('methods.py', 'order.result = desk.issue')]).find(probe => probe.direction === 'effect');
  assert.match(readSites(direct), /order\.result = desk\.issue\(entry\)[\s\S]*entry\.approved/);

  const reverse = select([at('methods.py', 'return entry.approved and not entry.expired')]).filter(probe => probe.direction === 'caller');
  assert.ok(reverse.length);
  const contexts = reverse.map(readSites).join('\n');
  assert.match(contexts, /desk\.issue\(entry\)/);
  assert.doesNotMatch(contexts, /result = issue\(entry\)|archive\(entry\)/);
});

test('a property overwritten before its guard comes from the local write', () => {
  const start = at('01-request.py', 'if not account.ledger.current_slice:');
  const probes = select([start]);
  const input = probes.find(probe => probe.direction === 'input');
  assert.match(readSites(input), /account\.ledger\.current_slice = correction/);
  assert.ok(probes.filter(probe => probe.direction === 'input').every(probe => probe.sites.every(site => site.path !== 'engine.py')));
});

test('a self-update reads the value from before the assignment finishes', () => {
  const update = at('self-update.py', 'account.next_batch = account.next_batch or fallback');
  const input = select([update]).find(probe => probe.direction === 'input');
  assert.match(readSites(input), /self\.next_batch = rows\[0\]/);

  const nested = at('self-update.py', 'account.selected_rows = select_slice(account.selected_rows)');
  const previous = select([nested]).find(probe => probe.direction === 'input');
  assert.match(readSites(previous), /account\.selected_rows = override/);
  assert.ok(previous.sites.every(site => site.path === nested.path));
});

test('a spread argument consumes the local result while spreading a like-named property does not', () => {
  const spread = at('spread.mjs', 'const rows = choose(input);', 'target.push(...rows);');
  const effect = select([spread]).find(probe => probe.direction === 'effect');
  assert.match(readSites(effect), /target\.push\(\.\.\.rows\)/);

  const callers = select([at('spread.mjs', 'return input.filter')]).filter(probe => probe.direction === 'caller');
  const uses = callers.map(readSites).join('\n');
  assert.match(uses, /target\.push\(\.\.\.rows\)/);
  assert.doesNotMatch(uses, /policy\.rows/);
});

test('a member name and keyword name do not consume a local return value', () => {
  const propertyLine = locate('methods.py', 'if policy.enabled');
  const keyword = locate('methods.py', 'send(enabled=fallback)');
  const property = at('methods.py', propertyLine - 1, propertyLine);
  const named = at('methods.py', keyword - 1, keyword);
  assert.ok(!select([property, named]).some(probe => probe.direction === 'effect'));

  const callers = select([at('methods.py', locate('methods.py', 'def check(entry)') + 1)]).filter(probe => probe.direction === 'caller');
  assert.ok(callers.length);
  const contexts = callers.map(readSites).join('\n');
  assert.match(contexts, /if enabled:/);
  assert.doesNotMatch(contexts, /policy\.enabled|send\(enabled=/);
});

test('exclude completed identities before selecting each direction', () => {
  const input = { goal, anchors: [main()], scan: task.scan, excerpts: [], limit: 1 };
  const seen = new Set();
  let eligible = 0;
  for (let step = 0; step < 8; step++) {
    const [next] = discoverSourceProbes({ ...input, excludeIds: seen });
    assert.ok(next);
    assert.ok(!seen.has(next.id));
    seen.add(next.id);
    if (next.probe.direction) eligible++;
  }
  assert.ok(eligible > 4, 'completed directions should yield to other eligible relationships');
});
