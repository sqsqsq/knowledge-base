import { createHash } from 'node:crypto';

const flow = 'route pack\nwhen blocked\nreturn WAIT\nwrite crate READY\ncall dispatch\nreturn READY';
const manuals = {
  initial: {
    'feed.flow': ['gateway', flow],
    'note.md': ['note', '# 登记\n\n现行条款 1　领取前核对凭据。'],
    'retired.md': ['old', '# 旧页\n\n待核实旧入口。'],
  },
  updated: {
    'routes/feed.flow': ['gateway', flow],
    'note.md': ['note', '# 登记\n\n现行条款 1　领取前核对双份凭据。'],
    'fresh.md': ['new', '# 新页\n\n现行条款 1　领取后确认出口。'],
  },
  empty: {},
};

const oversized = 'X'.repeat(2 * 1024 * 1024 + 1);
const examples = {
  availability: {
    initial: { 'a.js': ['a', 'function forward() { return dispatch(); }'],
      'b.md': ['b', '# 暂不可读的原文\n\n待核实的旧条件。'] },
  },
  linked: {
    initial: { 'caller.js': ['caller', 'function forward() { return dispatch(); }'],
      'feed.flow': ['feed', flow.replace('route pack', 'route dispatch')], 'note.md': manuals.initial['note.md'] },
  },
  archive: {
    initial: { 'current.flow': ['A', flow] },
    updated: { 'archive.flow': ['A', flow], 'current.flow': ['B', flow.replace('call dispatch', 'call restore')] },
  },
  overwrite: {
    initial: { 'current.flow': ['B', flow.replace('call dispatch', 'call restore')], 'incoming.flow': ['A', flow] },
    updated: { 'current.flow': ['A', flow] },
  },
  size: {
    initial: { 'grow.md': ['grow', 'brief'], 'shrink.md': ['shrink', oversized],
      'large.md': ['large', '# 冻结原文\n' + oversized], 'normal.md': ['normal', '# 本地制度\n\n现行条款 1　登记凭据。'] },
    updated: { 'grow.md': ['grow', oversized], 'shrink.md': ['shrink', 'brief'],
      'large.md': ['large', '# 新版原文\n' + oversized], 'normal.md': ['normal', '# 本地制度\n\n现行条款 1　登记双份凭据。'] },
  },
};

function member(path, [locator, text], pathLocator = false) {
  return { path, locator: pathLocator ? path : locator, sha256: createHash('sha256').update(text).digest('hex'), bytes: Buffer.byteLength(text) };
}

export function boundSource(profile, calls) {
  const current = profile.current ?? 'initial';
  const catalog = examples[profile.example] ?? manuals;
  const describe = (path, data) => member(path, data, profile.pathLocator);
  const scope = profile.scope ?? 'approved-museum';
  const coverage = profile.partial ? { status: 'partial', limits: ['获准清单仍有区间未覆盖'] } : { status: 'ok' };
  return {
    sourceV: 1,
    version: 'museum-source-1',
    open({ id, revision }) {
      calls.push(['open', id, revision]);
      if (id !== 'catalog' || profile.denied || revision === 'initial' && profile.denyHistory) return { status: 'denied' };
      if (revision === 'initial' && profile.noHistory) return { status: 'missing_history' };
      const found = revision ?? current;
      return catalog[found] ? { status: 'ok', pin: { revision: found, scope } } : { status: 'missing_history' };
    },
    list({ pin, cursor }) {
      calls.push(['list', pin.revision, cursor]);
      if (profile.stopBetweenPages && cursor !== undefined) process.exit(79);
      const members = Object.entries(catalog[pin.revision]).filter(([path]) => path !== profile.unlistedPath)
        .map(([path, dataset]) => describe(path, path === profile.changedPath ? [dataset[0], dataset[1] + 'changed'] : dataset));
      const index = Number(cursor ?? 0);
      return { ...coverage, pin: profile.wrongVersion ? { ...pin, revision: current } : pin,
        members: members.slice(index, index + 1), next: index + 1 < members.length ? String(index + 1) : undefined };
    },
    read({ pin, member: item }) {
      calls.push(['read', pin.revision, item.path]);
      const data = catalog[pin.revision][item.path];
      if (!data || item.path === profile.deniedPath || (profile.pathLocator ? item.path : data[0]) !== item.locator) return { status: 'denied' };
      if (item.path === profile.readFailure?.path) return { status: profile.readFailure.status };
      return { status: 'ok', pin, member: item, text: profile.wrongBytes || item.path === profile.wrongBytesPath ? data[1] + '替换' : data[1] };
    },
    diff({ pin, previous, cursor }) {
      calls.push(['diff', previous.revision, pin.revision, cursor]);
      if (profile.noDiff) return { status: 'missing_history' };
      const before = catalog[previous.revision], after = catalog[pin.revision];
      const old = path => describe(path, before[path]);
      const newer = path => describe(path, after[path]);
      let changes = before === after || profile.example ? [] : [
        { kind: 'renamed', before: old('feed.flow'), after: newer('routes/feed.flow') },
        { kind: 'changed', before: old('note.md'), after: newer('note.md') },
        { kind: 'removed', before: old('retired.md') },
        { kind: 'added', after: newer('fresh.md') },
      ];
      if (before !== after && profile.example === 'size') {
        changes = Object.keys(before).map(path => ({ kind: 'changed', before: old(path), after: newer(path) }));
        if (profile.ghost) changes.push({ kind: 'added', after: member('not-listed.md', ['invisible', oversized]) });
      }
      if (before !== after && profile.example === 'archive') {
        changes = [{ kind: 'added', after: newer('current.flow') }];
        if (!profile.onlyAdded) changes.push({ kind: 'renamed', before: old('current.flow'), after: newer('archive.flow') });
      }
      if (before !== after && profile.example === 'overwrite') {
        changes = [{ kind: 'removed', before: old('current.flow') },
          { kind: 'renamed', before: old('incoming.flow'), after: newer('current.flow') }];
      }
      if (profile.omitDiff) changes = [];
      const index = Number(cursor ?? 0);
      return { status: 'ok', pin, previous, changes: changes.slice(index, index + 2),
        next: index + 2 < changes.length ? String(index + 2) : undefined };
    },
  };
}

export function framework(profile, calls) {
  return {
    ...(profile.local ? { localObservations: {
      observationV: 1, version: 'museum-local-1',
      observe(input) {
        if (!input.path.endsWith('.flow')) return;
        calls.push(['local', input.snapshot, input.path]);
        const [command, target] = input.text.split('\n')[0].split(' ');
        return { observationV: 1, observations: [{
          at: { source: input.source, path: input.path, snapshot: input.snapshot, line: 1, end: 1, column: 1 },
          fact: { kind: 'registration', role: 'declare', key: [command, target], target },
        }] };
      },
    } } : {}),
    facts(input) {
      if (!input.path.endsWith('.flow')) return;
      calls.push(['facts', input.snapshot, input.path]);
      const lines = input.text.split('\n');
      const span = line => ({ line, end: line, column: 1 });
      const literal = (value, scalar = value) => ({ kind: 'literal', text: value, value, scalar });
      const result = line => {
        const value = lines[line - 1].split(' ')[1];
        return { ...span(line), kind: 'return', text: lines[line - 1], value: literal(value) };
      };
      const blocked = lines[1].split(' ')[1];
      const predicate = { kind: 'binary', text: blocked, op: '===',
        parts: [{ kind: 'name', text: 'condition' }, literal(blocked)] };
      return {
        procedures: [{ ...span(1), end: 6, name: lines[0].split(' ')[1], params: ['condition'],
          body: [
            { ...span(2), kind: 'if', value: predicate, text: lines[1], yes: [result(3)], no: [] },
            { ...span(4), kind: 'assign', text: lines[3],
              target: { kind: 'member', text: 'crate.state', value: 'state', parts: [{ kind: 'name', text: 'crate' }] },
              value: literal(lines[3].split(' ')[2]) },
            { ...span(5), kind: 'expression', text: lines[4], value: { kind: 'call', text: lines[4],
              parts: [{ kind: 'name', text: 'send' }, literal(lines[4].split(' ')[1])] } },
            result(6),
          ] }],
        gaps: [],
      };
    },
    mapping({ inventory, evidence }) {
      const exit = inventory.find(row => row.kind === 'exit' && row.path.endsWith('.flow'));
      if (!exit) return [];
      return [{ kind: profile.selfApprove ? 'requirement' : 'observation', subject: '领取物品',
        text: exit.returns, scope: '展品办理', evidence: [evidence[0].id] }];
    },
    guidance({ evidence }) {
      return evidence.length ? [{ text: '独立核对还件窗口', evidence: [profile.badGuidance ? '别的工作项' : evidence[0].id] }] : [];
    },
  };
}
