import assert from 'node:assert/strict';
import { test } from 'node:test';
import { open } from './fixtures/v311/author.mjs';

const goal = '请把收件以后怎样交接查清楚，整理成知识给库房同事使用。';
const place = { type: 'Capability', name: 'accept', kind: 'implementation' };
const body = text => 'def accept(parcel):\n' + text.split('\n').map(line => '    ' + line).join('\n') + '\n';
const kinds = 'from enum import IntEnum\nclass Notice(IntEnum):\n    TAKEN_IN = 731\n    GONE_OUT = 208\n\n';
const relay = kinds + 'def forward(kind, uid):\n    notify("east_door", kind.value, uid)\n\n' + body('forward(Notice.TAKEN_IN, parcel.uid)\nreturn "KEPT"');
const shelf = { 'shelf.mjs': "export const jobs = new Map([['backRoom', store]])\nexport function store(msg) {\n if (msg.fragile) return 'CHECK'\n return 'STORED'\n}\n" };
const rows = ['west_door\t731\tporch', 'east_door\t208\tcourtyard', 'east_door\t731\tbackRoom'];
const table = (...lines) => ({ 'routes.tsv': ['door\tkind\tjob', ...lines].join('\n') + '\n' });
const noted = (source, text = 'accept 收到后通知 east_door，返回 KEPT。') => `## 收件\n${text}\n依据 front.py#L1-L${source.trim().split('\n').length}\n`;

function steps(author, text, head = place) {
  const saved = author.write(head, text);
  assert.equal(saved.body.result, 'saved', saved.raw);
  return [saved.body, author.run(['review', author.task, '--summary']), author.run(['prepare', author.task, '--summary'])];
}
const items = reply => (reply.useCheck.items ?? []).filter(item => item.after?.excerpts?.some(row => row.role === '尚未取材的对应行'));
const mapped = reply => items(reply).map(item => item.after.excerpts[0].original);

for (const [title, source, origin] of [
  ['a local name', body('kind = 731\nnotify("east_door", kind, parcel.uid)\nreturn "KEPT"'), '731（kind，第2行）'],
  ['a member of a listed kind', kinds + body('notify("east_door", Notice.TAKEN_IN.value, parcel.uid)\nreturn "KEPT"'), '731（Notice.TAKEN_IN，第3行）'],
]) test(`a call that passes on ${title} leads to the same row as the value itself`, () => {
  for (const lines of [rows, rows.toReversed()]) {
    const replies = steps(open({ 'front.py': source, ...shelf, ...table(...lines) }, goal), noted(source));
    for (const reply of replies) {
      assert.deepEqual(mapped(reply), ['east_door\t731\tbackRoom']);
      assert.ok(items(reply)[0].after.shared.includes(origin), items(reply)[0].after.shared);
    }
    const at = `routes.tsv#L${lines.indexOf(rows[2]) + 2}-L${lines.indexOf(rows[2]) + 2}`;
    for (const reply of replies.slice(1)) assert.deepEqual(reply.unwritten.uncited.map(row => row.at), [at]);
  }
});

test('a cited part is read against the rest of its file', () => {
  const part = 'class Front {\n  private int kind = 731;\n\n  void accept(Parcel p) {\n    notify("east_door", kind, p.uid);\n  }\n', rest = '\n  void setKind(int value) {\n    kind = value;\n  }\n';
  for (const [more, want] of [['', ['east_door\t731\tbackRoom']], [rest, []]]) {
    const author = open({ 'Front.java': part + more + '}\n', ...shelf, ...table(...rows) }, goal);
    for (const reply of steps(author, '## 收件\naccept 收到后通知 east_door。\n依据 Front.java#L1-L6\n')) assert.deepEqual(mapped(reply), want);
  }
});

test('a value that only the sentence joins to the call is asked about as such, and the corrected sentence settles it', () => {
  const files = { 'front.py': relay, ...shelf, ...table(...rows) };
  for (const reply of steps(open(files, goal), noted(relay))) assert.deepEqual(mapped(reply), []);
  const author = open(files, goal);
  const claimed = steps(author, noted(relay, 'accept 收到后通知 east_door，编号是 731，返回 KEPT。'));
  for (const reply of claimed) {
    assert.deepEqual(mapped(reply), ['east_door\t731\tbackRoom']);
    const [{ summary, after, probe }] = items(reply);
    assert.match(summary, /现稿把两个值连在一起，引用原件第7行的调用没有写明「731」/u);
    assert.match(after.shared, /731（现稿的说法，字面在第3行）/u);
    assert.match(probe.limitations.join(), /没有看到原件把它们一并传出/u);
  }
  const [, , fixed] = steps(author, `## 收件\naccept 把 Notice.TAKEN_IN（731）交给 forward，forward 用它通知 east_door，返回 KEPT。路由表把这一项交给 backRoom，易碎件返回 CHECK，其他返回 STORED。\n`
    + '依据 front.py#L1-L11\n依据 routes.tsv#L1-L4\n依据 shelf.mjs#L1-L5\n',
  { replace: claimed[0].items.find(row => row.id === '收件').ref, reason: '写明编号怎样传到，以及谁按它处理' });
  assert.deepEqual(mapped(fixed), []);
  const read = JSON.stringify(author.run(['try-read', author.task, '--request-file', '-'], { op: 'ask', requestId: 'again', questions: [{ id: 'q', question: 'accept', role: '库房', purpose: 'explain' }] }));
  for (const part of ['Notice.TAKEN_IN（731）', '返回 KEPT', '易碎件返回 CHECK']) assert.ok(read.includes(part), part);
});

test('only what a name plainly held at the call counts, and a sentence never vouches for itself', async () => {
  const { load } = open({ 'front.py': relay }, goal);
  const { mappedRows } = await load('knowledge/reconstruction/source-mappings');
  const lines = Object.values(table(...rows))[0].split('\n');
  /** Rows found, `h` and the line a value was written on, `c` where only the sentence joins them. */
  const found = (files, said, line = 1) => {
    const own = [files].flat().map((file, index) => ({ path: file.path ?? (/[{;]$/mu.test(file.text ?? file) ? 'front.js' : 'front.py'), line, lines: (file.text ?? file).split('\n'), ...(file.whole ? { whole: () => file.whole.split('\n') } : {}), ...(said && !index ? { said: [{ text: said }] } : {}) }));
    return [...new Set(mappedRows(own)(lines).map(({ rows, held, claimed }) => rows.map(row => row.line + 1 + held.filter(({ value }) => row.values.includes(value))
      .map(({ from }) => 'h' + (from.line + 1)).join('') + (claimed.length ? 'c' : '')).join('+')))].join(' ');
  };
  const send = 'notify("east_door", kind)';
  const cases = {
    'kept once': [body('kind = 731\n' + send), '4h2'],
    'a different value for each of two calls': [body(`kind = 731\n${send}\nkind = 208\n${send}`), '3h4 4h2'],
    'a branch that goes its own way': [body('kind = 731\nif parcel.back:\n    kind = 208\n    hold(kind)\n    return\n' + send), ''],
    'both branches set it': [body('if parcel.back:\n    kind = 208\nelse:\n    kind = 731\n' + send), ''],
    'the branch it is sent from sets it': [body('kind = 208\nif parcel.back:\n    kind = 731\n    ' + send), '4h4'],
    'set again further on in the loop': [body('kind = 731\nfor one in parcel:\n    notify("east_door", kind)\n    kind = 208'), ''],
    'a parameter': ['def accept(parcel, kind):\n    ' + send, ''],
    'the same name in another function': ['def other():\n    kind = 731\n\n' + body(send), ''],
    'a constant of the file': ['kind = 731\n\n' + body(send), '4h1'],
    'a constant hidden by a parameter': ['kind = 731\n\ndef accept(kind):\n    ' + send, ''],
    'a constant hidden by a parameter on a line of its own': ['kind = 731\n\ndef accept(\n    parcel,\n    kind,\n):\n    ' + send, ''],
    'a constant that a function sets': ['let kind = 731;\nfunction set(v) {\n  kind = v;\n}\nfunction accept(parcel) {\n  notify("east_door", kind);\n}', ''],
    'a comment and an example': [body('# kind = 731\n"""\nkind = 731\n"""\n' + send), ''],
    'a branch whose beginning was not read': ['    if parcel.back:\n        kind = 731\n    ' + send, '', undefined, 9],
    'a member kept under a name': [kinds + body('kind = Notice.TAKEN_IN.value\n' + send), '4h3'],
    'a member that one branch replaces': [kinds + body('kind = Notice.TAKEN_IN\nif parcel.back:\n    kind = Notice.GONE_OUT\n' + send), ''],
    'a member called with something': [kinds + body('kind = Notice.of(parcel)\n' + send), ''],
    'a member of another kind': [kinds + body('notify("east_door", Other.TAKEN_IN.value)'), ''],
    'a kind from a file that was read': [['from notices import Notice\n' + body('notify("east_door", Notice.TAKEN_IN)'), { path: 'notices.py', text: kinds }], '4h3'],
    'two kinds of one name, the import says which': [[{ path: 'app/front.py', text: 'from shipping.codes import Notice\n' + body('notify("east_door", Notice.TAKEN_IN)') }, { path: 'billing/codes.py', text: kinds.replace('731', '208') }, { path: 'shipping/codes.py', text: kinds }], '4h3'],
    'only the other kind of that name was read': [[{ path: 'app/front.py', text: 'from shipping.codes import Notice\n' + body('notify("east_door", Notice.TAKEN_IN)') }, { path: 'billing/codes.py', text: kinds }], ''],
    'a type from another package': [[{ path: 'src/a/Front.java', text: 'import com.a.model.Notice;\nclass Front {\n  void accept(P p) {\n    notify("east_door", Notice.TAKEN_IN.getCode(), p.uid);\n  }\n}' }, { path: 'src/com/b/Notice.java', text: 'enum Notice {\n  TAKEN_IN(731),\n  GONE_OUT(208);\n}' }], ''],
    'an object that another function keeps': ['function sample() {\n  const msg = { kind: 731 };\n  log(msg);\n}\nfunction accept(msg) {\n  notify("east_door", msg.kind);\n}', ''],
    'an object that is handed over whole': ['const cfg = { kind: 731 };\nObject.assign(cfg, load());\nfunction accept(p) {\n  notify("east_door", cfg.kind);\n}', ''],
    'an object nothing else touches': ['const cfg = { kind: 731 };\nfunction accept(p) {\n  notify("east_door", cfg.kind);\n}', '4h1'],
    'a local name of a function with its brackets over several lines': ['class A {\n  void prepare(\n      Parcel parcel) {\n    int kind = 731;\n    log(kind);\n  }\n  void accept(\n      Parcel parcel, int kind) {\n    notify("east_door", kind, parcel.uid);\n  }\n}', ''],
    'a constant that another function counts on': ['kind = 731\n\ndef switch():\n    global kind\n    kind = 208\n\n' + body(send), ''],
    'a field the constructor sets': ['class A {\n  private int kind = 731;\n  A(int k) {\n    this.kind = k;\n  }\n  void accept(P p) {\n    notify("east_door", kind, p.uid);\n  }\n}', ''],
    'the end of a function whose beginning was not read': ['    kind = 731\n    log(kind)\n\n' + body(send), '', undefined, 9],
    'a value the next line goes on with': ['function accept(p) {\n  const kind = 731\n    + p.offset;\n  notify("east_door", kind);\n}', ''],
    'one side of a choice': [body('kind = 731\nnotify("east_door", parcel.kind if parcel.back else kind)'), ''],
    'a kind this file does not take from there': [[body('notify("east_door", Notice.TAKEN_IN)'), { path: 'lib/notices.py', text: kinds }], ''],
    'braces and a declared type': ['class A {\n  void accept(Parcel p)\n  {\n    final int kind = 731;\n    notify("east_door", kind, p.uid);\n  }\n}', '4h4'],
    'a body handed to another call': ['app.post("/in", parcel => {\n  const kind = 731;\n  notify("east_door", kind);\n});', '4h2'],
    'a loop whose brace stands on a line of its own': ['class A\n{\n    void Accept(P p)\n    {\n        int kind = 731;\n        foreach (var one in p.Items)\n        {\n            Notify("east_door", kind);\n            kind = one.Next;\n        }\n    }\n}', ''],
    'a loop without any indentation': ['function accept(p) {\nlet kind = 731;\nfor (const one of p.items) {\nnotify("east_door", kind);\nkind = one.next;\n}\n}', ''],
    'a case that opens a block': ['function accept(p) {\n  let kind = 731;\n  switch (p.step) {\n    case "in": {\n      for (const one of p.items) {\n        notify("east_door", kind);\n        kind = one.next;\n      }\n    }\n  }\n}', ''],
    'a branch without braces before a block of its own': ['function accept(p, kind) {\n  if (p.ok)\n    kind = 731;\n  {\n    notify("east_door", kind);\n  }\n}', ''],
    'one of two ways through the preprocessor': ['void accept(P p) {\n#ifdef BACK\n  int kind = 208;\n#else\n  int kind = 731;\n#endif\n  notify("east_door", kind);\n}', ''],
    'a function that is declared after the call it matters to': ['function accept(p) {\n  let kind = 731;\n  change();\n  notify("east_door", kind);\n  function change() {\n    kind = p.kind;\n  }\n}', ''],
    'a function from further up that sets it on the way': [{ path: 'front.js', text: 'function accept(p) {\n  let kind;\n  const change = () => { kind = p.kind; };\n  if (p.ok) {\n    kind = 731;\n    change();\n    notify("east_door", kind);\n  }\n}' }, ''],
    'a short one of that sort': [{ path: 'front.js', text: 'function accept(p) {\n  let kind;\n  const change = v => (kind = v);\n  kind = 731;\n  change(p.kind);\n  notify("east_door", kind);\n}' }, ''],
    'a function of its own that sets it for this one': [body('def change():\n    nonlocal kind\n    kind = parcel.kind\nkind = 731\nchange()\n' + send), ''],
    'a field that the method called in between sets': [{ path: 'Front.java', text: 'class Front {\n  private int kind;\n\n  void load(Parcel p) {\n    kind = p.kind;\n  }\n\n  void accept(Parcel p) {\n    kind = 731;\n    load(p);\n    notify("east_door", kind, p.uid);\n  }\n}' }, ''],
    'a field that only this method sets': [{ path: 'Front.java', text: 'class Front {\n  private int kind;\n\n  void accept(Parcel p) {\n    kind = 731;\n    notify("east_door", kind, p.uid);\n  }\n}' }, '4h5'],
    'a field that another method sets by its full name': [{ path: 'Front.java', text: 'class Front {\n  private int kind;\n\n  void load(int kind) {\n    this.kind = kind;\n  }\n\n  void accept(Parcel p) {\n    kind = 731;\n    load(p.kind);\n    notify("east_door", kind, p.uid);\n  }\n}' }, ''],
    'a name of the file that two functions set': ['kind = 0\n\ndef load(parcel):\n    global kind\n    kind = parcel.kind\n\n' + body('global kind\nkind = 731\nload(parcel)\n' + send), ''],
    'a name from further out that a callback sets': [{ path: 'front.js', text: 'function accept(p) {\n  let kind;\n  const pick = () => { kind = p.kind; };\n  p.run(() => {\n    kind = 731;\n    pick();\n    notify("east_door", kind);\n  });\n}' }, ''],
    'a block with a name of its own beside it': [{ path: 'front.js', text: 'let kind = 0;\nfunction load(p) {\n  kind = p.kind;\n}\nfunction accept(p) {\n  if (p.ok) {\n    let kind = 208;\n  }\n  kind = 731;\n  load(p);\n  notify("east_door", kind);\n}' }, ''],
    'other functions with a name of their own': ['def other(p):\n    kind = p.kind\n\ndef more(p):\n    kind = 208\n\n' + body('kind = 731\n' + send), '4h8'],
    'a helper that takes in the same name': [{ path: 'front.js', text: 'function accept(p) {\n  const show = kind => log(kind);\n  const kind = 731;\n  show(kind);\n  notify("east_door", kind);\n}' }, '4h3'],
    'a text over several lines': [{ path: 'front.js', text: 'function accept(p, kind) {\n  const text = `\n  kind = 731\n  `;\n  notify("east_door", kind);\n}' }, ''],
    'a quote mark that begins no text': [{ path: 'front.js', text: 'function accept(p) {\n  let kind = 731;\n  const tick = "`"; // the ` mark\n  log(p.name.replace(/`/g, ""));\n  if (p.kind) kind = p.kind;\n  notify("east_door", kind);\n}' }, ''],
    'a pattern with a quote mark, and a function further down': [{ path: 'front.js', text: 'function accept(p) {\n  let kind = 731;\n  log(p.name.replace(/[`(]/g, ""));\n  change();\n  notify("east_door", kind);\n  function change() {\n    if (p.kind) { kind = p.kind; }\n  }\n}' }, ''],
    'the same in a script of another kind': [body('kind = 731\nmark = "\'\'\'"  # not """ here\nif parcel.kind:\n    kind = parcel.kind\n' + send), ''],
    'a text that ends where the name is set': [{ path: 'front.js', text: 'function accept(p) {\n  let kind = 731;\n  log(`\n    ${p.name}\n  `); kind = p.kind;\n  notify("east_door", kind);\n}' }, ''],
    'a text that stands further out than the loop around it': [body('kind = 731\nfor one in parcel:\n    notify("east_door", kind)\n    text = """').trimEnd() + '\nfirst\n"""\n        kind = one.kind\n', ''],
    'set in a line that is too long to be read': [{ path: 'front.js', text: 'function accept(p) {\n  let kind = 731;\n  ' + 'log(1); '.repeat(90) + 'kind = p.kind;\n  notify("east_door", kind);\n}' }, ''],
    'a comment over several lines with one quote mark': [{ path: 'front.js', text: '/*\n * Not `this.\n */\nfunction accept(p) {\n  let kind = 731;\n  if (p.kind) kind = p.kind;\n  notify("east_door", kind);\n}' }, ''],
    'a query written into the call before': [body('kind = 731\ndb.execute("""\n    select uid from parcels where uid = %s\n""", (parcel.uid,))\n' + send), '4h2'],
    'values beside a text whose brackets do not match': [{ path: 'front.js', text: 'const sent = {\n  text: wrap(`const all = [\n    1,\n  ];\n`),\n  door: "east_door",\n  kind: 731,\n};' }, '4'],
    'values between the slashes of two paths': [{ path: 'front.js', text: 'function accept(p) {\n  post(`${base}/in`, "east_door", 731); // first round\n  redirect("/login?next=/in", "west_door", 731, "/out");\n}' }, '2 4'],
    'values inside of a page that begins on a line of its own': [{ path: 'front.js', text: 'function accept(p) {\n  p.send(\n    `<ul>\n      ${link("east_door", 731)}\n    </ul>`\n  );\n}' }, '4'],
    'a constant that a switch compares with': [{ path: 'front.js', text: 'const KIND = 731;\nfunction read(m) {\n  switch (m.kind) {\n    case KIND: return m;\n  }\n}\nfunction accept(p) {\n  notify("east_door", KIND);\n}' }, '4h1'],
    'a name that a pattern takes in': [body('kind = 731\nmatch parcel.back:\n    case [door, kind]:\n        log(door)\n' + send), ''],
    'an object that takes in another one': ['const cfg = { kind: 731, ...load() };\nfunction accept(p) {\n  notify("east_door", cfg.kind);\n}', ''],
    'an object set by key': ['const cfg = { kind: 731 };\ncfg[p.name] = 208;\nfunction accept(p) {\n  notify("east_door", cfg.kind);\n}', ''],
    'a kind that changes its own member': ['class Notice:\n    TAKEN_IN = 731\n\n    @classmethod\n    def load(cls, row):\n        cls.TAKEN_IN = row.kind\n\n' + body('notify("east_door", Notice.TAKEN_IN)'), ''],
    'a script next to another one of that name': [[{ path: 'app/front.mjs', text: 'import {\n  Notice,\n} from "../shipping/codes.mjs";\nexport function accept(p) {\n  notify("east_door", Notice.TAKEN_IN);\n}' }, { path: 'app/Notice.mjs', text: 'export const Notice = { TAKEN_IN: 731 };' }], ''],
    'set in a part of the file that was not cited': [{ text: body(send), whole: 'kind = 731\n\n' + body(send) + '\ndef switch():\n    global kind\n    kind = 208\n' }, '', undefined, 3],
    'kept in a part of the file that was not cited': [{ text: body(send), whole: 'kind = 731\n\n' + body(send) }, '4h-1', undefined, 3],
    'a part that no longer matches its file': [{ text: 'kind = 731\n\n' + body(send), whole: 'moved\n' }, ''],
    'two matters in one paragraph': [body('notify("east_door", parcel.kind)\nlog(731)\nlog(208)'), '4c', '收件通知 east_door，编号 731。退件另行登记，编号 208。'],
    'said of a call that passes on something else': [body('kind = 731\nlog(kind)\nnotify("east_door", parcel.kind)'), '4c', '通知 east_door，编号 731。'],
    'said, yet nowhere in the original': [relay, '', '通知 east_door，编号 999。'],
    'said, while the same kind of call passes it on with something else': [body('notify("east_door", kind)\nnotify("west_door", 731)'), '2', '通知 east_door，编号 731。'],
    'said of another call that passes on both': [body('audit("west_door", 731)\nnotify("east_door", parcel.kind)'), '2', '审计 west_door 用 731。通知 east_door 的编号由请求决定。'],
    'said with two values for one column': [body('if parcel.back:\n    hold(parcel, 208)\n    return\nkind = 731 if parcel.ok else parcel.kind\nnotify("east_door", kind)'), '', '退件只登记 208，其他通知 east_door，编号 731。'],
    'said against what the call itself passes on': [body('notify("east_door", 731, parcel.uid)\nlog(208)'), '4', '通知 east_door，编号 208。'],
  };
  for (const [title, [files, want, said, line]] of Object.entries(cases)) assert.equal(found(files, said, line), want, title);

  // Between the literal and the call: whatever may set the name leaves it open, and reading it does not.
  const amid = (text, js) => found(js ? `function accept(p) {\n  let kind = 731;\n${text.replace(/^/gmu, '  ')}\n  notify("east_door", kind, p.uid);\n}` : body(`kind = 731\n${text}\nnotify("east_door", kind, p.uid)`)).replace(/^4h2$/u, 'kept');
  const python = { '': ['if p.back: kind = 208', 'kind = p.kind', 'kind += 1', 'kind //= 2', 'last = kind = p.kind', 'door, kind = p.pair()', 'kind, door = p.pair()', '(door, kind) = p.pair()', '[door, kind] = p.pair()', 'kind: int = p.kind',
    'for kind in p.kinds: log(p)', 'for at, kind in p.kinds:\n    log(at)', 'with p.open() as kind:\n    log(p)', 'try:\n    go()\nexcept Error as kind:\n    log(p)', 'if (kind := p.kind):\n    log(p)', 'def flip():\n    nonlocal kind\n    kind = 208\nflip()', 'if p.back:\n    kind = p.kind', 'from p import kind', 'log(1); kind = p.kind'],
  kept: ['log(kind)', 'log("x", kind, extra=1)', 'if p.ok and kind:\n    log(p)', 'if kind <= p.max:\n    log(p)', 'assert kind == 731', 'other(kind=kind)', 'other(\n    kind=kind,\n)', 'seen[kind] = True', 'p.kind = kind', 'x = {"kind": kind}', 'if p.closed:\n    return kind', 'for x in kind_list:\n    log(x, kind)', 'x = p.a if kind else p.b', '# kind = 208', 'log("kind = 208")'] };
  const script = { '': ['if (p.back) kind = 208;', 'if (p.back) { kind = 208; }', 'if (p.ok) {\n  log(1);\n} else kind = 208;', 'switch (p.x) {\n  case 1: kind = 208; break;\n}', 'kind++;', '--kind;', 'kind ??= p.kind;', 'kind ||= p.kind;', '({ kind } = p);', '[door, kind] = p.pair;', 'const {\n  kind,\n  uid,\n} = p;', 'p.kinds.forEach(x => { kind = x; });', 'while ((kind = p.next())) log(1);',
    'map.TryGetValue(p.id, out kind);', 'scan("%d", &kind);', 'for (kind of p.kinds) log(1);', 'for (const kind of p.kinds) log(1);', 'for (int kind : p.kinds) log(1);', 'try { go(); } catch (kind) { log(1); }', 'if (p instanceof Integer kind) log(1);', 'val (door, kind) = p.pair()', 'if let Some(kind) = p.kind { log(1); }', 'kind, err := lookup(p)'],
  kept: ['log(kind);', 'if (kind) { log(1); }', 'if (!p.ok || kind === 731) return;', 'send({ kind: kind, uid: p.uid });', 'send({ kind, uid: p.uid });', 'p.kind = kind;', 'const copy = { ...p, kind };', 'log(`${kind}`);', 'for (const x of p.kinds) log(x, kind);', 'while (kind > p.min) log(1);', 'const sum = p.a + kind;', 'p.kinds.forEach(x => log(x, kind));', '/* kind = 208 */'] };
  for (const [js, table] of [[false, python], [true, script]]) for (const [want, all] of Object.entries(table)) assert.deepEqual(all.filter(text => amid(text, js) !== want), [], want || 'open');

  // A long original stays quick to read.
  const long = Array.from({ length: 900 }, (_, n) => `function handle${n}(order) {\n  const kind = ${100 + n};\n  const user${n} = repo.find(order.id);\n  if (!user${n}) {\n    return null;\n  }\n  log(kind, user${n}.level);\n  send("east_door", order.kind, user${n}.id);\n}\n`).join('');
  const since = performance.now();
  found(long, '发往 east_door，编号 731。');
  const again = 'function accept(p) {\n' + Array.from({ length: 3000 }, (_, n) => `  kind = ${1000 + n};\n  send("door_${n}", kind);`).join('\n') + '\n  function last() {\n    log(1);\n  }\n}';
  assert.equal(found({ path: 'front.js', text: again }), '');
  assert.ok(performance.now() - since < 3000, 'took ' + Math.round(performance.now() - since) + 'ms');
});
