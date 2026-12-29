import type { Clause, Field, RecordPage, Relation } from '../records.mjs';
import type { Approval, Limit } from '../model/semantics.mjs';
import { object } from '../model/semantics.mjs';
import { canonical } from '../../shared/values.mjs';
import { ruleLimitations } from '../judgment/decide.mjs';
import { approvals, clauseKeys, openQuestions, precedence, questionSlots, ruleInput, usesFor } from './clauses.mjs';
import { unversionedRef } from './formal-identity.mjs';
import type { DomainRow } from '../../ports/domain.mjs';
import type { Unassigned } from './layout.mjs';

export type Section = { record: RecordPage; body: boolean; clauses: Clause[] };
type Node = { id: string; title: string; path: string; parent?: string; children: string[]; guides: { path: string; title: string }[] };
type Leaf = { id: string; title: string; path: string; home: string; links: string[]; sections: Section[] };
type Input = { root: string; records: RecordPage[]; limited: boolean; paths: ReadonlyMap<string, string>; judged: readonly DomainRow[];
  unassigned: { path: string; rows: Unassigned[] }; nodes: Node[]; pages: Leaf[]; homes: ReadonlyMap<string, string> };

const kinds: Record<string, string> = { requirement: '要求', implementation: '现有实现，不代表已批准的要求',
  observation: '观察到的情况，不代表要求', proposal: '建议，尚未批准' };
const modalities: Record<string, string> = { must: '必须', must_not: '不得', may: '可以' };
const statuses: Record<string, string> = { approval_pending: '审批与生效范围待核实', approved: '已批准', proposal: '建议，尚未批准',
  assumed: '假设，尚未核实', unknown: '未知', conflict: '存在冲突，尚未裁定', retired: '已停用', superseded: '已被取代', withdrawn: '已撤回',
  rejected: '未获采纳', invalid: '已失效', document_only: '仅见于文档，与实现是否一致尚未核实' };
const relations: Record<string, string> = { uses: '使用', references: '引用', reads: '读取', writes: '写入', constrains: '约束',
  implements: '实现', converts: '转换', observes: '观察', supersedes: '取代' };
const operators: Record<string, string> = { eq: '等于', lt: '小于', lte: '不超过', gt: '大于', gte: '不少于' };

// Assigned identities and digests identify a record to programs. A reader gets the author's wording instead.
const opaque = /^(?:[\w-]+\.)*(?:[\w]+[.-])?[0-9a-f]{16,}$/u;
/** A clause saved from prose has its heading in the scope and only an identity as its label. */
export function clauseTitle(row: Clause, position?: number) {
  const own = [row.label, row.scope].find(text => text && !opaque.test(text) && !text.includes('\n') && text.length <= 80);
  if (own || !row.text) return own ?? (position === undefined ? row.id : '条款 ' + (position + 1));
  // What a sentence denies often stands at its end, so a shortened one says that it is.
  const first = line(row.text).split(/(?<=[。；！？])/u)[0]!;
  return first.length > 60 ? first.slice(0, 60) + '…' : first;
}

const less = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
// The author's wording may itself be Markdown. Only what would silently drop characters is written out literally.
const literal = (value: string) => value.replace(/(`+)(?!`)[\s\S]*?[^`]\1(?!`)|<(?=[A-Za-z/!?])|(?<=[\p{L}\p{N})）])\*(?=[\p{L}\p{N}(（])|\[(?=[^\]\n]*\]\((?![a-z][a-z+.-]*:|#))/giu,
  (found, code) => code ? found : '\\' + found);
const line = (value: string) => literal(value.replace(/\s*\n\s*/g, ' ').trim());
const label = (value: string) => line(value.replace(/\\(?=[[\]*<`\\]|$)/g, '\\\\')).replace(/\\.|[[\]]/g, found => found.length > 1 ? found : '\\' + found);
function prose(value: string) {
  let fence = '';
  const rows = value.trim().split('\n').map(row => {
    const mark = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})(.*)$/u.exec(row);
    if (fence) { if (mark && mark[1]!.startsWith(fence) && !mark[2]!.trim()) fence = ''; return row; }
    if (mark) { fence = mark[1]!; return row; }
    return literal(row);
  });
  // A block left open would take the conditions below it along.
  return [...rows, ...fence ? [fence] : []].join('\n');
}
/** Formal files may carry names a link target cannot hold as they are. */
const href = (from: string, to: string) => relativePath(from, to).replace(/[%\s()<>#?]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
const list = (value: string | string[] | undefined) => value === undefined ? [] : [value].flat();
const say = (value: unknown): string => typeof value === 'string' ? value : typeof value === 'boolean' ? value ? '是' : '否' :
  object(value) && Object.keys(value).length === 2 && 'value' in value && 'unit' in value ? value.value + ' ' + value.unit :
    typeof value === 'number' ? String(value) : canonical(value) ?? '';

/** Anything but a current record is said to be so wherever its content is named. */
const standing = (...items: { status?: string }[]) => [...new Set(items.flatMap(({ status }) =>
  status && !['approved', 'current'].includes(status) ? [statuses[status] ?? status] : []))];
const noted = (text: string, states: string[]) => text + (states.length ? '（' + states.join('，') + '）' : '');
const partly = '部分披露的记录';

export function relativePath(from: string, to: string) {
  const base = from.split('/').slice(0, -1);
  const target = to.split('/');
  let shared = 0;
  while (shared < base.length && shared < target.length - 1 && base[shared] === target[shared]) shared++;
  return [...base.slice(shared).map(() => '..'), ...target.slice(shared)].join('/');
}

export function readingPages({ root, records: given, limited, paths, judged, unassigned, nodes, pages, homes }: Input) {
  const files = new Map<string, string>();
  const records = [...given].sort((a, b) => less(a.id, b.id));
  const byId = new Map(records.map(record => [record.id, record]));
  const nodeOf = new Map(nodes.map(node => [node.id, node]));
  const names = new Map<string, { text: string; page: string }>();
  for (const record of records) {
    names.set(record.id, { text: record.name, page: record.id });
    for (const clause of record.claims ?? []) names.set(record.id + '/' + clause.id, { text: clauseTitle(clause), page: record.id });
    for (const field of record.fields ?? []) for (const id of [record.id + '/fields/' + field.id, record.id + '/' + field.id, record.id + '.' + field.name]) {
      if (!names.has(id)) names.set(id, { text: record.name + '的' + field.name, page: record.id });
    }
    if (record.key) names.set(record.id + '.key', { text: record.name + '的登记键', page: record.id });
    for (const state of record.states ?? []) names.set(record.id + '/' + state.id, { text: state.name, page: record.id });
    for (const premise of record.premises ?? []) names.set(record.id + '/' + premise.id, { text: premise.text, page: record.id });
  }
  for (const record of records) for (const scenario of record.scenarios ?? []) {
    if (!names.has(scenario.id)) names.set(scenario.id, { text: scenario.name, page: record.id });
  }
  const { approve } = approvals(records);
  const orders = precedence(records);
  const uses = usesFor(records);

  const known = (ref: string, owner?: string) => {
    const id = unversionedRef(ref);
    const bare = id.replace(/@\d+$/, '');
    for (const key of [id, bare, owner + '/' + bare]) if (names.has(key)) return { key, ...names.get(key)! };
  };

  function page(path: string, title: string, crumbs: { title: string; path: string }[], body: string[]) {
    const trail = crumbs.map(item => '[' + label(item.title) + '](' + href(path, item.path) + ')').join(' / ');
    files.set(path, ['# ' + line(title), ...trail ? [trail] : [], ...body].join('\n\n') + '\n');
  }
  const top = root + '/README.md';
  const topTitle = root.split('/').at(-1)!;
  const trail = (id: string | undefined): { title: string; path: string }[] => {
    const rows = [];
    for (let node = id === undefined ? undefined : nodeOf.get(id); node; node = node.parent === undefined ? undefined : nodeOf.get(node.parent)) {
      rows.unshift({ title: node.title, path: node.path + '/README.md' });
    }
    return [{ title: topTitle, path: top }, ...rows];
  };

  function writer(path: string) {
    const to = (target: string, text: string) => target === path ? label(text) : '[' + label(text) + '](' + href(path, target) + ')';
    /** Names a cited identity and links to its one reading place, or to the formal record behind it. */
    function mention(ref: string, owner?: string): string {
      const item = known(ref, owner);
      if (!item || !item.text) return limited ? '（未列入本副本的内容）' : '`' + ref + '`（本仓未找到）';
      const target = homes.get(item.key) ?? homes.get(item.page) ?? paths.get(item.page);
      return target && !limited || homes.has(item.key) || homes.has(item.page) ? to(target!, item.text) : label(item.text);
    }
    const many = (refs: string[], owner?: string) => [...new Set(refs.map(ref => mention(ref, owner)))].join('、');
    function condition(value: unknown, owner: string): string {
      if (typeof value === 'string') return line(value);
      if (!object(value)) return say(value);
      const parts = Object.entries(value).map(([key, item]) => {
        if (key === 'always' && item === true) return '任何情况';
        if (key === 'all' && Array.isArray(item)) return item.map(row => condition(row, owner)).join('，且 ');
        if (key === 'any' && Array.isArray(item)) return '（' + item.map(row => condition(row, owner)).join('，或 ') + '）';
        if (key === 'not') return '不满足（' + condition(item, owner) + '）';
        if (key === 'use') return '用途为 ' + many(list(item as string | string[]), owner);
        const name = names.get(owner + '/' + key)?.text ?? key;
        if (Array.isArray(item)) return name + ' 为 ' + item.map(say).join('、') + (item.length > 1 ? ' 之一' : '');
        if (object(item) && typeof item.op === 'string') return name + ' ' + (operators[item.op] ?? item.op) + ' ' + say(item.value) + (item.unit ? ' ' + item.unit : '');
        return name + ' 为 ' + say(item);
      }).filter(Boolean);
      return parts.join('，且 ');
    }
    function effect(value: Clause['effect'], owner: string) {
      if (typeof value === 'string') return line(value);
      if (!object(value)) return '';
      return Object.entries(value).map(([key, item]) => {
        if (key === 'state') return item === 'keep' || item === 'unchanged' ? '状态保持不变' :
          object(item) && 'copy' in item ? '状态取自 ' + mention(String(item.copy), owner) : '状态变为 ' + say(object(item) && 'set' in item ? item.set : item);
        if (key === 'returns') return '返回 ' + say(item);
        if (key === 'sends' && Array.isArray(item)) return '发送 ' + item.map(say).join('、');
        if (key === 'before' && Array.isArray(item)) return item.map(id => mention(String(id), owner)).join(' 先于 ');
        return key + '：' + say(item);
      }).join('；');
    }
    function proof(ids: string[] | undefined) {
      let hidden = 0;
      return [...new Set((ids ?? []).map(ref => {
        const evidence = byId.get(unversionedRef(ref));
        // The formal record keeps only a digest where the original's place may not be disclosed.
        if (evidence && (!evidence.location || opaque.test(evidence.location)) && (!evidence.source || opaque.test(evidence.source))) {
          const target = paths.get(evidence.id);
          const text = '受控原文 ' + ++hidden;
          return target && !limited ? to(target, text) : text;
        }
        if (!evidence) return limited ? '（部分依据未列入本副本）' : '`' + ref + '`（本仓未找到）';
        const text = [evidence.source, evidence.location].filter(Boolean).join(' ') || evidence.name;
        const version = evidence.version ? '（版本 ' + evidence.version.slice(0, 12) + '）' : '';
        const target = paths.get(evidence.id);
        return (target && !limited ? to(target, text) : label(text)) + version;
      }))].join('、');
    }
    // Leaving the end out means there is none. Only null says that nobody knows it.
    const span = (value: { from?: string | null; until?: string | null } | undefined) => value && (value.from || value.until !== undefined)
      ? (value.from ? value.from + ' 起' : '起始未写明') + '，' + (value.until === undefined || value.until === 'open' ? '未设截止' : value.until ? '至 ' + value.until + ' 前' : '截止未知') : '';
    const qualified = (item: Field | Relation) => [...item.kind ? [kinds[item.kind] ?? item.kind] : [], ...item.status ? [statuses[item.status] ?? item.status] : [],
      ...item.scope ? ['范围 ' + item.scope] : [], ...item.qualifier ? [item.qualifier] : []].map(line).join('；');
    const rows = (items: [string, string | undefined][]) => items.filter(([, text]) => text).map(([name, text]) => '- ' + name + '：' + text).join('\n');
    const approved = (value: Approval | undefined, owner: string) => value ? '已批准（' + mention(value.authority ?? '', owner) + '），' + span(value) +
      (value.slots ? '，限于 ' + value.slots.join('、') : '') + (value.when ? '，条件为 ' + condition(value.when, owner) : '') +
      (value.uses ? '，用途为 ' + many(value.uses, owner) : '') : '';
    const limits = (record: RecordPage, items: (string | Limit)[]) => items.map(item => {
      if (typeof item === 'string') return line(item);
      const slots = questionSlots(record, item);
      return (slots ? slots.join('、') + '：' : '') + line(item.text) +
        (item.evidence?.length ? '（依据 ' + proof(item.evidence) + '）' : '');
    });
    const groups = (items: string[][]) => items.map(group => proof(group)).join(' 或 ');

    let open = 0;
    function clause(record: RecordPage, row: Clause) {
      const rule = ruleInput(record, row, undefined, uses);
      const effective = rule.kind === 'requirement' ? approve(record, row) : undefined;
      const id = record.id + '/' + row.id;
      const text = row.text ?? (typeof row.effect === 'string' ? row.effect : '');
      const own = list(row.applies_to ?? record.applies_to);
      const premises = (row.premises ?? []).map(ref => {
        const found = record.premises?.find(item => item.id === ref || record.id + '/' + item.id === ref);
        return found ? line(found.text) + (found.evidence?.length ? '（依据 ' + proof(found.evidence) + '）' : '') : mention(ref, record.id);
      });
      // What no clause claims for itself is shown with each of them, so it cannot drop out of the page.
      const turns = (key: string, item: Clause) => clauseKeys(record, item).includes(key);
      const axes = Object.entries(record.conditions ?? {}).filter(([, axis]) => axis.unseen?.length || axis.rest)
        .filter(([key]) => turns(key, row) || !record.claims!.some(item => turns(key, item)));
      const numeric = Object.entries(record.conditions ?? {}).flatMap(([field, axis]) =>
        axis.range && turns(field, row) ? [field + ' 按 ' + line(axis.range.unit) + ' 计，起算 ' +
          line(axis.range.basis) + '，不舍入'] : []).join('；');
      const asked = openQuestions(record, row);
      const unclaimed = (record.unknown ?? []).filter(item => !record.claims!.some(other => openQuestions(record, other).includes(item)));
      const orderRows = orders.filter(order => order.over === id || list(order.under).includes(id)).map(order =>
        (order.over === id ? '优先于 ' + many(list(order.under)) : '让位于 ' + mention(order.over)) +
        (order.when && canonical(order.when) !== '{"always":true}' ? '，当 ' + condition(order.when, record.id) : '') +
        (order.slots?.length ? '，限于 ' + order.slots.join('、') : '') + (order.verified ? '' : '（此先后尚未核实）'));
      const pending = [
        ...rule.kind === 'requirement' && !effective && row.status !== 'approval_pending' ? ['审批与生效范围待核实'] : [],
        ...standing(record, row),
        ...ruleLimitations(rule).filter(note => ![...asked, ...unclaimed].some(item =>
          (typeof item === 'string' ? item : item.text) === note)), ...record.type === 'BusinessRule' && !record.stateless && !row.state ? ['未写明原状态'] : [],
        ...limits(record, [...asked, ...unclaimed]),
        ...axes.map(([key, axis]) => [axis.unseen?.length ? key + ' 尚未见到取值 ' + axis.unseen.map(String).join('、') : '',
          axis.rest ? key + ' 的其他取值：' + line(axis.rest) : ''].filter(Boolean).join('；')),
      ];
      if (pending.length) open++;
      return [...text ? [prose(text)] : [], rows([
        ['适用', own.length ? many(own, record.id) : ''],
        ['控制对象', record.controls && mention(record.controls, record.id)],
        ['动作', row.event ?? record.event], ['阶段', row.stage ?? record.stage],
        ['原状态', row.state?.map(state => (names.get(record.id + '/' + state) ?? names.get(record.controls + '/' + state))?.text ?? state).join('、')],
        ['与原状态无关', record.stateless && line(record.stateless)],
        ['限定范围', [record.within, row.within].filter(Boolean).map(item => condition(item, record.id)).join('，且 ')],
        ['条件', row.when && condition(row.when, record.id)],
        ['数值口径', numeric],
        ['前提', premises.join('；')],
        ['约束', rule.kind === 'requirement' || row.modality || record.modality ? modalities[rule.modality ?? 'must'] ?? rule.modality : ''],
        ['结果', typeof row.effect === 'string' && row.effect === text ? '' : effect(row.effect, record.id)],
        ['先后', row.order && line(row.order)],
        ['依赖', row.depends_on?.length ? many(row.depends_on, record.id) : ''],
        ['优先关系', orderRows.join('；')],
        ['范围', row.scope === clauseTitle(row) ? '' : row.scope ?? record.scope],
        ['时点口径', [row.time_basis ?? record.time_basis, row.zone ?? record.zone].filter(Boolean).join('，')],
        ['有效期', span(row.valid ?? (row.from || row.until !== undefined ? row : undefined))],
        ['性质', kinds[rule.kind] ?? (rule.kind === 'unknown' ? '' : rule.kind)],
        ['审批', approved(effective, record.id)],
        ['待核', [...new Set(pending)].join('；')],
        ['依据', rule.support ? '' : proof(row.evidence)],
        ['共同依据', rule.support?.shared && groups(rule.support.shared)],
        ...Object.entries(rule.support?.slots ?? {}).map(([slot, alternatives]): [string, string] =>
          [slot + ' 的依据', groups(alternatives)]),
        ['正式记录', source(id)],
      ])].join('\n\n');
    }
    const source = (id: string) => {
      const target = paths.get(id.split('/')[0]!);
      return target && !limited ? to(target, '查看') : '`' + id + '`';
    };
    function body(record: RecordPage) {
      const decision = record.type === 'Decision';
      return rows([
        ['别名', record.aliases?.map(line).join('、')],
        ...(record.fields ?? []).map((field): [string, string] => [line(field.name), say(field.value) + (field.unit ? ' ' + field.unit : '') +
          (field.text ? '。' + line(field.text) : '') + (qualified(field) ? '（' + qualified(field) + '）' : '') +
          (field.evidence?.length ? ' 依据 ' + proof(field.evidence) : '')]),
        ...(record.links ?? []).map((link): [string, string] => [relations[link.rel] ?? link.rel, mention(link.to, record.id) + (link.role ? '，作为 ' + line(link.role) : '') +
          (link.text ? '。' + line(link.text) : '') + (qualified(link) ? '（' + qualified(link) + '）' : '') +
          (link.evidence?.length ? ' 依据 ' + proof(link.evidence) : '')]),
        ['使用场景', record.scenarios?.map(item => line(item.name) + '（使用 ' + many(list(item.uses), record.id) + (item.evidence?.length ? '，依据 ' + proof(item.evidence) : '') + '）').join('；')],
        ['状态取值', record.states?.map(state => line(state.name)).join('、')],
        ['登记键', record.key && [record.key.field, record.key.from, record.key.retry].filter(Boolean).map(value => line(value!)).join('；')],
        ['状态', record.status && (statuses[record.status] ?? record.status)],
        ...decision ? [
          ['批准方', record.authority], ['有效期', span(record)], ['优先', record.over && mention(record.over, record.id)],
          ['让位', record.under && many(list(record.under), record.id)], ['条件', record.when && condition(record.when, record.id)],
          ['限于', record.slots?.join('、')], ['适用', record.applies_to && many(list(record.applies_to), record.id)],
          ['批准的条款', record.authorizes && many(record.authorizes)], ['范围', record.scope],
        ] as [string, string | undefined][] : record.claims?.length ? [] : [
          ['适用', record.applies_to && many(list(record.applies_to), record.id)], ['控制对象', record.controls && mention(record.controls, record.id)],
          ['范围', record.scope],
        ] as [string, string | undefined][],
        ['待核', record.claims?.length ? '' : limits(record, record.unknown ?? []).join('；')],
        ['依据', record.claims?.length ? '' : proof(record.evidence)],
        ['正式记录', source(record.id)],
      ]);
    }
    /** Approved judgements about an object, each with where and when it holds. They sort the object; they state no rule. */
    function said({ id }: RecordPage) {
      return rows(judged.flatMap((row): [string, string][] => {
        const own = 'subject' in row && row.subject.id === id, below = row.kind === 'is_a' && row.target.id === id;
        if (!own && !below) return [];
        const [name, text] = row.kind === 'label' ? ['又称', line(row.label)] :
          row.kind === 'source' ? ['外部登记', line([row.external.namespace, row.external.key, row.external.period].join(' '))] :
          row.kind === 'facet' ? ['分组，按' + line(row.axis), mention(row.group.id)] :
          [(own ? '上位' : '下位') + '，按' + line((row as { axis: string }).axis), mention(own ? (row as { target: { id: string } }).target.id : (row as { subject: { id: string } }).subject.id)];
        const { from, until } = row.valid;
        return [[name!, text + '（范围 ' + line(row.space) + '，' + ([from && from + ' 起', until && '至 ' + until + ' 前'].filter(Boolean).join('，') || '原件未约定起止') + '）。' +
          (own ? line(row.reason) + ' 依据 ' + (proof(row.basis.filter(ref => byId.get(ref)?.type === 'Evidence')) || many(row.basis) || '由受管方保存') : '说明见该项')]];
      }));
    }
    return { to, mention, many, clause, body, said, open: () => open };
  }

  const digest = (leaf: Leaf) => {
    const labels = leaf.sections.flatMap(({ record, clauses }) => clauses.length ? clauses.map(row => noted(clauseTitle(row), standing(record, row))) :
      [record.name && noted(record.name, standing(record))]).filter(Boolean);
    return labels.slice(0, 3).map(label).join('；') + (labels.length > 3 ? '等 ' + labels.length + ' 条' : '');
  };
  const pagesAt = Map.groupBy(pages, leaf => leaf.home);
  const linkedAt = new Map<string, Leaf[]>();
  for (const leaf of pages) for (const id of leaf.links) linkedAt.set(id, [...linkedAt.get(id) ?? [], leaf]);
  const entry = (out: ReturnType<typeof writer>, leaf: Leaf) => '- ' + out.to(leaf.path, leaf.title) + (digest(leaf) ? '：' + digest(leaf) : '');

  // Said once: on the page that holds the object itself, or else on the first page with a statement of its own.
  const voice = new Map<string, Section>();
  for (const { sections } of pages) for (const section of sections) if (section.body || !homes.has(section.record.id) && !voice.has(section.record.id)) voice.set(section.record.id, section);

  for (const leaf of pages) {
    const out = writer(leaf.path);
    const several = leaf.sections.length > 1;
    const audience = leaf.sections.flatMap(({ record, clauses }) => clauses.length ? clauses.flatMap(row => list(row.applies_to ?? record.applies_to)) : []);
    const body = [
      ...audience.length ? ['适用于 ' + [...new Set(audience.map(ref => known(ref)?.text).filter((text): text is string => !!text).map(line))].join('、') + '。'] : [],
      ...leaf.links.some(id => nodeOf.has(id)) ? ['也可从 ' + leaf.links.filter(id => nodeOf.has(id)).map(id => out.to(nodeOf.get(id)!.path + '/README.md', nodeOf.get(id)!.title)).join('、') + ' 进入本页。'] : [],
      ...limited ? ['本副本只含获准内容，可能另有未列出的条件或例外。'] : [],
    ].filter(text => text !== '适用于 。');
    const top = body.length;
    for (const section of leaf.sections) {
      const { record, clauses } = section;
      const mark = several ? '### ' : '## ';
      if (several) body.push('## ' + label(record.name || partly));
      if (section.body) body.push(out.body(record));
      else if (record.aliases?.length) body.push('又称 ' + record.aliases.map(line).join('、') + '。');
      if (voice.get(record.id) === section) body.push(out.said(record));
      for (const row of clauses) body.push(mark + label(clauseTitle(row)), out.clause(record, row));
      const rest = (record.claims ?? []).filter(row => !clauses.includes(row));
      if (rest.length) body.push('同一记录的其他条款：' + rest.map(row => out.mention(record.id + '/' + row.id)).join('、'));
    }
    if (out.open()) body.splice(top, 0, '其中 ' + out.open() + ' 条还有待核事项，使用前先看该条的“待核”。');
    page(leaf.path, leaf.title, trail(leaf.home), body.filter(Boolean));
  }
  for (const node of nodes) {
    const path = node.path + '/README.md';
    const out = writer(path);
    const own = pagesAt.get(node.id) ?? [];
    const linked = linkedAt.get(node.id) ?? [];
    const body = [
      node.children.map(id => '- ' + out.to(nodeOf.get(id)!.path + '/README.md', nodeOf.get(id)!.title)).join('\n'),
      [...own, ...linked].map(leaf => entry(out, leaf)).join('\n'),
      node.guides.map(guide => '- ' + out.to(guide.path, guide.title) + '（人工导读）').join('\n'),
    ].filter(Boolean);
    page(path, node.title, trail(node.parent), body.length ? body : ['这里还没有内容。']);
  }
  const rest = unassigned.rows;
  const home = writer(top);
  const views = nodes.filter(node => node.parent === undefined);
  page(top, topTitle, [], [
    ...views.map(view => {
      const inner = [...view.children.map(id => '- ' + home.to(nodeOf.get(id)!.path + '/README.md', nodeOf.get(id)!.title)),
        ...[...pagesAt.get(view.id) ?? [], ...linkedAt.get(view.id) ?? []].map(leaf => entry(home, leaf))];
      return '## ' + home.to(view.path + '/README.md', view.title) + (inner.length ? '\n\n' + inner.join('\n') : '');
    }),
    ...rest.length ? ['## ' + home.to(unassigned.path, '待归类') + '\n\n还有 ' + rest.length + ' 份记录未安排阅读位置。'] : [],
    ...limited ? ['本副本只含获准内容，可能另有未列出的条件或例外。'] : ['本目录由正式记录生成。需要改内容时改正式记录，人工说明请放在本目录之外。'],
  ]);
  if (rest.length) {
    const out = writer(unassigned.path);
    // A restricted copy ships no formal files, so its unsorted content is written out here in full.
    const body = rest.flatMap(row => {
      const record = byId.get(row.record)!;
      const clauses = (record.claims ?? []).filter(item => !row.clauses || row.clauses.includes(item.id)).filter(() => !(row.body && !row.clauses));
      if (limited) return ['## ' + label(record.name || partly), ...!row.clauses || row.body ? [out.body(record), out.said(record)] : [],
        ...clauses.flatMap(item => ['### ' + label(clauseTitle(item)), out.clause(record, item)])];
      const target = paths.get(record.id);
      return ['## ' + (target ? out.to(target, record.name) : label(record.name)) + (clauses.length ? '\n\n' + clauses.map(item => '- ' + noted(label(clauseTitle(item)), standing(record, item))).join('\n') : '')];
    });
    page(unassigned.path, '待归类', [{ title: topTitle, path: top }], ['以下内容已是正式记录，只是还没有安排阅读位置。', ...body.filter(Boolean)]);
  }
  return new Map([...files].sort(([a], [b]) => less(a, b)));
}
