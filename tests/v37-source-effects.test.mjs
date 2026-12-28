import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { buildWorkspace } from '../scripts/build.mjs';

const root = mkdtempSync(join(tmpdir(), 'kb-v37-source-'));
after(() => rmSync(root, { recursive: true, force: true }));
const workspace = join(root, 'workspace');
const originals = join(root, 'originals');
mkdirSync(originals);
buildWorkspace(workspace);
const kit = file => import(pathToFileURL(join(workspace, 'kit', file + '.mjs')).href);
const { assemble } = await kit('api/workspace');
const { productionRuntime } = await kit('api/production-runtime');
const { discoverSourceProbes } = await kit('app/production/source-discovery');

const materials = {
  'print.py': `def print_label(record, custom, standard):
    if not record:
        return None
    if custom.enabled:
        colour = custom.ink
        placement = custom.edge
    else:
        colour = standard.ink
        placement = record.margin
    return press.submit(
        stamp=decorate(colour, align(placement)),
        sequence=record.sequence,
    )
`,
  'collect.ts': `function collect(record, express, regular) {
  let bench, tray;
  if (express.accepting) {
    bench = express.station;

    tray = express.box;
  } else {
    bench = regular.station;
    tray = record.originalBox;
  }
  return dispatch(
    reserve(bench, tray),
    record.serial,
  );
}
`,
  'outcome.ts': `function dispatch(item, serial) {
  if (serial) return finalize(item);
  return null;
}
`,
  'pallet.py': `def store(temporary, original, prefer, final):
    if prefer:
        original.level = temporary.level
        original.side = temporary.side
    else:
        original.level = 3
        original.side = 'center'
    final.packet = {'level': original.level, 'side': original.side}
`,
  'outer.mjs': `function inspect(gate) {
  const options = {};
  if (gate) {
    options.first = 'front';
    options.second = 'table';
  } else {
    options.first = 'back';
    options.second = 'cart';
  }
  publish(options.first, options.second);
}
`,
  'contrast-limits.mjs': `function shadowedReceiver(flag, options) {
  if (flag) {
    const options = {};
    options.first = 'front';
    options.second = 'table';
  } else {
    const options = {};
    options.first = 'back';
    options.second = 'cart';
  }
  publish(options.first, options.second);
}
function selectedOperand(gate) {
  let first, second;
  if (gate) {
    first = 'front';
    second = 'table';
  } else {
    first = 'back';
    second = 'cart';
  }
  publish(gate ? first : second);
}
function sameLiteral(tall) {
  let first, second;
  if (tall) {
    first = 'front';
    second = 'table';
  } else {
    first = "front";
    second = 'cart';
  }
  publish(first, second);
}
function sameFieldLiteral(gate, options) {
  if (gate) {
    options.first = 'front';
    options.second = 'table';
  } else {
    options.first = "front";
    options.second = 'cart';
  }
  enqueue(options.first, options.second);
}
`,
  'mutations.mjs': `function overwritten(gate, fixed) {
  let first, second;
  if (gate) {
    first = 'north';
    second = 'desk';
  } else {
    first = 'south';
    second = 'shelf';
  }
  second = fixed;
  publish(first, second);
}
function early(gate) {
  let first, second;
  if (gate) {
    first = 'north';
    second = 'desk';
    return;
  } else {
    first = 'south';
    second = 'shelf';
  }
  publish(first, second);
}
function separate(gate) {
  if (gate) {
    const first = 'north';
    const second = 'desk';
    publish(first, second);
  } else {
    const first = 'south';
    const second = 'shelf';
    publish(first, second);
  }
}
function identical(gate) {
  let first, second;
  if (gate) {
    first = 'north';
    second = 'desk';
  } else {
    first = 'north';
    second = 'shelf';
  }
  publish(first, second);
}
function otherScope(gate, first, second) {
  function other() {
    let first, second;
    if (gate) {
      first = 'north';
      second = 'desk';
    } else {
      first = 'south';
      second = 'shelf';
    }
  }
  publish(first, second);
}
function replaced(gate, options, replacement) {
  if (gate) {
    options.first = 'north';
    options.second = 'desk';
  } else {
    options.first = 'south';
    options.second = 'shelf';
  }
  options = replacement;
  publish(options.first, options.second);
}
function shadowed(gate, first, second) {
  if (gate) {
    const first = 'north';
    const second = 'desk';
  } else {
    const first = 'south';
    const second = 'shelf';
  }
  publish(first, second);
}
function recovered(gate) {
  let first, second;
  if (gate) {
    try {
      validate();
      first = 'north';
      second = 'desk';
    } catch (error) { log(error); }
  } else {
    first = 'south';
    second = 'shelf';
  }
  publish(first, second);
}
`,
};
for (const [path, code] of Object.entries(materials)) writeFileSync(join(originals, path), code);

const source = 'originals';
const api = assemble(workspace, { version: 'joint-effects-fixture' });
const goal = 'Describe what happens when two routes are available';
const run = (args, input = '') => api(args, typeof input === 'string' ? input : JSON.stringify(input));
assert.equal(run(['init', '--config-file', '-', '--apply'], { format: 1, sources: [{ id: source, kind: 'directory', root: originals }] }).result, 'applied');
const built = run(['build', '--source', source, '--goal-file', '-'], goal);
const { production: io } = productionRuntime(workspace);
const { task } = io.state.histories(built.workspace, built.task, undefined, true)[0];
const pinned = task.sources[0];

function bounds(path, first, last = first) {
  const lines = materials[path].split('\n');
  return `${lines.findIndex(line => line.includes(first)) + 1}-${lines.findIndex(line => line.includes(last)) + 1}`;
}

function read(path, lines, independent = false) {
  const result = run(['read', built.task, '--item', built.next.item, '--source', source, '--path', path,
    ...(lines ? ['--lines', lines] : []), ...(independent ? ['--independent'] : [])]);
  assert.equal(result.result, 'ok');
  assert.ok(result.evidence);
  return result;
}

function proposed(registered, limit = 4) {
  return discoverSourceProbes({ goal, scan: task.scan, anchors: [registered.current.at], excerpts: [], limit });
}

function originalsOf(probe) {
  assert.ok(probe);
  return probe.sites.map(site => {
    const { observation, content } = io.sources.read(task.task, pinned, site.path, site.lines);
    assert.equal(observation.version, site.version);
    if (site.digest) assert.equal(observation.digest, site.digest);
    return content;
  }).join('\n');
}

function checks(probe, path, expected) {
  assert.equal(probe?.direction, 'effect');
  assert.ok(probe.sites.length >= 3 && probe.sites.length <= 4);
  assert.ok(probe.sites.every(site => site.path === path));
  const text = originalsOf(probe);
  for (const portion of expected) assert.match(text, portion);
}

test('ordinary Python read and task-level selection both trace jointly used named and nested values', () => {
  const path = 'print.py';
  const expected = [/if custom\.enabled/, /colour = custom\.ink[\s\S]*placement = custom\.edge/,
    /colour = standard\.ink[\s\S]*placement = record\.margin/, /press\.submit\([\s\S]*stamp=decorate\(colour, align\(placement\)\)/];
  const full = read(path);
  checks(full.current.probes?.[0]?.probe, path, expected);
  const towardsCall = read(path, bounds(path, 'return press.submit', 'sequence=record.sequence'));
  const chosen = proposed(towardsCall)[0].probe;
  checks(chosen, path, expected);
  assert.equal(chosen.sites[0].path, path);
  assert.match(originalsOf({ sites: [chosen.sites[0]] }), /press\.submit\(/);

  const command = ['try-read', built.task, '--check'];
  const checked = run([...command, '--evidence', towardsCall.evidence]).useCheck;
  assert.ok(checked?.at);
  const { review } = run([...command, '--section', '/items', '--page-size', '20', '--request-file', '-'], { at: checked.at });
  const item = review.records.map(row => row.value).find(item => item.probe?.direction === 'effect' &&
    item.probe.sites[0]?.path === path && item.probe.sites.length === chosen.sites.length);
  assert.ok(item?.after?.excerpts?.length >= 3);
  checks(item.probe, path, expected);
});

test('a TypeScript action receives two branch-dependent arguments in a multiline nested call', () => {
  const path = 'collect.ts';
  const expected = [/if \(express\.accepting\)/, /bench = express\.station[\s\S]*tray = express\.box/,
    /bench = regular\.station[\s\S]*tray = record\.originalBox/, /dispatch\([\s\S]*reserve\(bench, tray\)/];
  const full = read(path);
  checks(full.current.probes?.[0]?.probe, path, expected);
  checks(proposed(full)[0].probe, path, expected);
  const actionOnly = read(path, bounds(path, 'return dispatch', 'record.serial,'));
  assert.ok(proposed(actionOnly).every(({ probe }) => probe.direction !== 'effect' ||
    !/bench = express\.station\n\s*\n\s*tray = express\.box/.test(originalsOf(probe))));
});

test('a used range puts its complete branch contrast ahead of a new implementation from the same call', () => {
  const path = 'collect.ts';
  const last = materials[path].trimEnd().split('\n').length;
  const registered = read(path, `1-${last}`);
  const [first] = discoverSourceProbes({ goal, scan: task.scan, anchors: [registered.current.at],
    anchorHints: { used: [registered.current.at] }, excerpts: [], limit: 4 });
  checks(first?.probe, path, [/express\.accepting/, /bench = express\.station[\s\S]*tray = express\.box/,
    /bench = regular\.station[\s\S]*tray = record\.originalBox/, /dispatch\([\s\S]*reserve\(bench, tray\)/]);
});

test('a common write uses both fields of the same receiver', () => {
  const path = 'pallet.py';
  const expected = [/if prefer:/, /original\.level = temporary\.level[\s\S]*original\.side = temporary\.side/,
    /original\.level = 3[\s\S]*original\.side = 'center'/, /final\.packet = .*original\.level.*original\.side/];
  const full = read(path);
  checks(full.current.probes?.[0]?.probe, path, expected);
  checks(proposed(full)[0].probe, path, expected);
});

test('both branches can use the same receiver established before the split', () => {
  const path = 'outer.mjs';
  const expected = [/if \(gate\)/, /options\.first = 'front'[\s\S]*options\.second = 'table'/,
    /options\.first = 'back'[\s\S]*options\.second = 'cart'/, /publish\(options\.first, options\.second\)/];
  const full = read(path);
  checks(full.current.probes?.[0]?.probe, path, expected);
  checks(proposed(read(path, bounds(path, 'publish(options.first')))[0].probe, path, expected);
});

test('a later read confined to one branch keeps the other branch out of local feedback', () => {
  const path = 'print.py';
  read(path);
  const narrow = read(path, bounds(path, 'if custom.enabled', 'placement = custom.edge'));
  for (const { probe } of narrow.current.probes ?? []) {
    assert.ok(probe.sites.every(site => site.path === path && Number(site.lines.split('-').at(-1)) <= 6));
    assert.doesNotMatch(originalsOf(probe), /standard\.ink|record\.margin/);
  }
  assert.equal(read(path, undefined, true).current, undefined);
});

test('different physical calls, unreachable values, overwrite, identical assignments and other scopes stay separate', () => {
  const path = 'mutations.mjs';
  const full = read(path);
  const candidates = [...full.current.probes ?? [], ...proposed(full, 18)];
  for (const { probe } of candidates) {
    const text = originalsOf(probe);
    if (probe.direction !== 'effect') continue;
    const useful = text.includes('publish(') && text.includes("first = 'north'") &&
      text.includes("second = 'desk'") && text.includes("second = 'shelf'");
    assert.ok(!useful, text);
  }
});

test('object shadowing, exclusive operands and equivalent literal spelling do not make a two-value contrast', async t => {
  const path = 'contrast-limits.mjs';
  for (const [start, action] of [['function shadowedReceiver', 'publish(options.first'],
    ['function selectedOperand', 'publish(gate ?'], ['function sameLiteral', 'publish(first, second)'],
    ['function sameFieldLiteral', 'enqueue(options.first']]) await t.test(start, () => {
    const selected = read(path, bounds(path, start, action));
    const probes = [...selected.current.probes ?? [], ...proposed(selected)];
    assert.ok(!probes.some(({ probe }) => {
      if (probe.direction !== 'effect') return false;
      const text = originalsOf(probe);
      return text.includes(action) && text.includes("= 'table'") && text.includes("= 'cart'");
    }), start);
  });
});
