import { canonical, canonicalDigest } from '../../shared/values.mjs';
import type { AuthoringContext, WriteReference } from '../../ports/authoring.mjs';
import type { Clause, Field, RecordPage, Relation } from '../../knowledge/records.mjs';
import type { Row } from '../../knowledge/inventory.mjs';
import type { Branch, Rule } from '../../knowledge/rules.mjs';
import { clauseId, fieldId, identities, localId } from '../../knowledge/projection/formal-identity.mjs';
import { revisions, type Claim } from '../../knowledge/revisions.mjs';
import { localReading, locations, type History, type Observation } from './item.mjs';

export type Selected = {
  view: WriteReference;
  history?: History;
  observation?: Observation;
  claim?: Claim;
  rule?: Rule;
  branch?: Branch;
  row?: Row;
  page?: RecordPage;
  member?: Field | Relation | Clause;
  collection?: 'fields' | 'links' | 'claims';
  aliases?: readonly string[];
  formal?: ReturnType<typeof identities>[number];
};

export type ObjectDetail = { name: string; type: string; identity?: RecordPage['identity']; aliases?: string[]; renamed?: true };
export const short = (prefix: string, key: unknown) => prefix + '-' + canonicalDigest(key).slice(0, 20);

export function candidateReferences(history: History, claim: Claim): Selected[] {
  const item = history.task.item;
  if (claim.form === 'rule') {
    const rule = claim as Rule;
    return rule.detail.branches.map(branch => ({ history, rule, branch, view: {
      ref: short('clause', [history.task.task, item, rule.subject, rule.kind, rule.scope, branch]),
      kind: 'rule', item, name: rule.subject, scope: rule.scope, basis: branch.evidence,
    } }));
  }
  const form = claim.form ?? 'claim';
  if (form !== 'object' && form !== 'link' && form !== 'field' && form !== 'claim') return [];
  const detail = claim.detail as ObjectDetail | undefined;
  return [{ claim, history, aliases: form === 'object' ? detail?.aliases : undefined, view: {
    ref: short(form, [history.task.task, item, claim]), item, kind: form,
    name: detail?.name ?? claim.text, scope: claim.scope, basis: claim.evidence,
  } }];
}

export function rowReference(history: History, row: Row): Selected | undefined {
  const kind = row.kind === 'event' ? 'action' : row.kind;
  if (kind !== 'action' && kind !== 'state' && kind !== 'exit' && kind !== 'message') return;
  return { history, row, view: {
    ref: short(kind, [history.task.task, history.task.item, row]), item: history.task.item, kind,
    name: row.name ?? row.clause ?? row.entry ?? row.owner ?? row.id,
    scope: row.scope, basis: row.evidence,
  } };
}

export function selections(context: AuthoringContext): Selected[] {
  const result: Selected[] = [];
  for (const history of context.histories) {
    const item = history.task.item;
    const { task } = history;
    const evidence = new Map([...locations(task), ...history.observations, ...localReading([history]).locations]
      .filter(ref => ref.digest && ref.version).map(ref => [ref.id, ref]));
    for (const observation of evidence.values()) {
      result.push({ history, observation, view: {
        kind: 'evidence', ref: short('basis', [task.task, observation.id]), item,
        name: observation.path + (observation.lines ? ':' + observation.lines : ''),
      } });
    }
    const candidate = revisions(history.submissions).current;
    const work = task.scan?.items.find(work => work.item === item);
    const rows = task.scan?.inventory.filter(row => !work || work.rows.includes(row.id)) ?? [];
    for (const row of [...rows, ...candidate?.inventory ?? []]) {
      if (row.evidence.length && row.evidence.every(id => evidence.has(id))) {
        const selected = rowReference(history, row);
        if (selected) result.push(selected);
      }
    }
    for (const claim of candidate?.claims ?? []) {
      if (claim.evidence.length && claim.evidence.every(id => evidence.has(id))) result.push(...candidateReferences(history, claim));
    }
  }
  const version = context.histories[0]?.task.knowledge.commit;
  for (const { record: page } of context.baseline) {
    if (!page.identity && !page.fields?.length && !page.links?.length && !page.claims?.length) continue;
    const formal = version && new Map(identities(page, version).map(row => [row.kind + '\0' + row.id, row]));
    if (page.identity) result.push({ page, aliases: page.aliases, formal: formal ? formal.get('record\0' + page.id) : undefined, view: {
      ref: short('registered', [page.id, page.identity, page.type, page.name, page.aliases]),
      kind: 'object', name: page.name, basis: page.evidence,
    } });
    for (const collection of ['fields', 'links', 'claims'] as const) {
      for (const member of page[collection] ?? []) {
        const kind = collection === 'fields' ? 'field' : collection === 'links' ? 'link' : page.type === 'BusinessRule' ? 'rule' : 'claim';
        const name = 'name' in member ? member.name : 'rel' in member ? member.text ?? member.rel : member.text;
        const id = collection === 'fields' ? fieldId(page, member) : collection === 'links' ? localId(page.id, member.id) :
          clauseId(page, member as Clause);
        const type = collection === 'fields' ? 'field' : collection === 'links' ? 'relation' : 'clause';
        result.push({ page, member, collection, formal: formal ? formal.get(type + '\0' + id) : undefined, view: {
          ref: short('registered-' + kind, [page.id, member]), kind, name, scope: member.scope, basis: member.evidence,
        } });
      }
    }
  }
  return result;
}

export function selectionKey(selected: Selected) {
  const identity = selected.page?.identity ?? (selected.claim?.detail as ObjectDetail | undefined)?.identity;
  if (selected.view.kind === 'object' && identity) return canonical(identity);
  return selected.observation?.id ?? selected.view.ref;
}

export function writeReferences(context: AuthoringContext) {
  return selections(context).map(({ view }) => view);
}
