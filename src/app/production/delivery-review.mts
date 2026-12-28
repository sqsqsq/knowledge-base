import { advance, type History } from './item.mjs';
import { candidateReferences } from './authoring-references.mjs';
import type { WriteReceipt } from './write-store.mjs';
import type { DeliveryMember, DeliveryView } from './delivery-view.mjs';
import { deliveryText } from './delivery-view.mjs';
import { rules, type Candidate } from '../../knowledge/revisions.mjs';
import type { UseCheckItem } from '../../ports/use-check.mjs';
import type { WriteRequest } from '../../ports/authoring.mjs';
import { canonicalDigest } from '../../shared/values.mjs';

export function precedingDraft(rows: History[], result: Record<string, unknown>, receipt?: WriteReceipt) {
  const bounds = new Map<string, { before: number; after: number }>();
  if (typeof result.revision === 'number' && typeof result.item === 'string') {
    bounds.set(result.item, { before: result.revision - 1, after: result.revision });
  } else for (const group of receipt?.groups ?? []) for (const step of group.steps) {
    const prior = bounds.get(step.item);
    bounds.set(step.item, { before: prior?.before ?? step.revision - 1, after: step.revision });
  }
  const byItem = new Map(rows.map(history => [history.task.item, history]));
  if (!bounds.size || [...bounds].some(([item, bound]) => {
    const row = byItem.get(item);
    return !row || advance(row).next.revision !== bound.after;
  })) return;
  const entries: Candidate[] = [];
  const before = rows.map(row => {
    const bound = bounds.get(row.task.item);
    if (!bound) return row;
    const submissions = row.submissions.filter(entry => {
      if (entry.revision === null || entry.revision <= bound.before) return true;
      entries.push(JSON.parse(entry.raw) as Candidate);
      return false;
    });
    return { ...row, submissions };
  });
  return { before, entries };
}

function selectedClaims(rows: History[], refs: ReadonlySet<string>) {
  const selected = rows.flatMap(row => (advance(row).candidate?.claims ?? []).flatMap(claim => candidateReferences(row, claim)))
    .filter(item => refs.has(item.view.ref));
  return new Map(selected.map(item => [item.view.ref, item]));
}

function corresponding(view: DeliveryView, selected: ReturnType<typeof candidateReferences>[number] | undefined) {
  if (!selected) return;
  const matches = view.members.filter(member => selected.branch ? member.label === selected.branch.id :
    selected.claim && member.label === selected.claim.subject && member.fields?.scope === selected.claim.scope &&
    deliveryText(member.text) === deliveryText(selected.claim.text));
  return matches.length === 1 ? matches[0] : undefined;
}

export function acceptedDraftReplacements(entries: readonly Candidate[], before: DeliveryView, after: DeliveryView) {
  const previous = Map.groupBy(before.members, member => member.label);
  const current = Map.groupBy(after.members, member => member.label);
  const revisions = Map.groupBy(entries.filter(entry => entry.authoring).flatMap(entry => rules(entry).flatMap(rule =>
    rule.detail.branches.filter(branch => branch.revises))), branch => branch.revises);
  function latest(label: string) {
    const visited = new Set<string>();
    while (revisions.get(label)?.length === 1 && !visited.has(label)) {
      visited.add(label);
      label = revisions.get(label)![0]!.id;
    }
    return label;
  }
  return [...revisions.keys()].flatMap(label => {
    const old = previous.get(label);
    const revised = label && current.get(latest(label));
    if (old?.length !== 1 || !revised || revised.length !== 1) return [];
    const left = old[0]!, right = revised[0]!;
    return left.id && right.id && left.record === right.record ? [{ before: left.id, after: right.id }] : [];
  });
}

export function writeDelivery(receipt: WriteReceipt, older: History[], rows: History[], before: DeliveryView, after: DeliveryView) {
  const { intents } = JSON.parse(receipt.input) as WriteRequest;
  const intentById = new Map(intents.map(intent => [intent.id, intent]));
  const results = receipt.groups.flatMap(group => group.items);
  const selected = selectedClaims(rows, new Set(results.flatMap(item => item.ref && item.status === 'saved' ? [item.ref] : [])));
  const oldSelection = selectedClaims(older, new Set(intents.flatMap(intent => intent.op === 'replace' && intent.target ? [intent.target] : [])));
  const pairs = [], items: UseCheckItem[] = [];
  for (const result of results) {
    const { id, status, ref, reason } = result;
    const intent = intentById.get(id);
    if (!intent || status === 'unchanged') continue;
    const saved = ref && selected.get(ref) || undefined;
    const visible = corresponding(after, saved);
    if (visible?.id && intent.op === 'replace' && intent.target) {
      const original = corresponding(before, oldSelection.get(intent.target));
      if (original?.id && original.record === visible.record) pairs.push({ before: original.id, after: visible.id });
    }
    const lostStage = intent.stage && saved?.branch && saved.branch.stage !== intent.stage;
    const lostText = intent.text !== undefined && (saved?.branch || saved?.claim) &&
      deliveryText(intent.text) !== deliveryText(saved.branch?.text ?? saved.claim?.text ?? '');
    const hidden = saved && (saved.branch || saved.claim?.form === 'claim') && !visible;
    if (status === 'saved' && !hidden && !lostStage && !lostText && !(intent.op === 'object' && reason)) continue;
    const savedChange = status !== 'saved' || lostStage || lostText;
    const item = {
      id: 'use-check.' + canonicalDigest(['write-delivery', receipt.request, id, after.revision]),
      kind: 'contract', basis: 'candidate', observation: status !== 'saved' ? 'missing' : savedChange ? 'different' : 'incomplete',
      support: 'computed', refs: visible ? [visible.ref] : [],
      before: { stage: savedChange ? 'intent' : 'saved', request: receipt.request, intent: id, operation: intent.op,
        ...(lostStage && { expectedStage: intent.stage }), ...(lostText && { text: intent.text }) },
      after: { stage: savedChange ? 'saved' : 'readable', status, reason, request: receipt.request, intent: id,
        ...(lostStage && { acceptedStage: saved?.branch?.stage }),
        ...(lostText && { text: saved?.branch?.text ?? saved?.claim?.text }), ref: visible?.ref },
      summary: status !== 'saved' ? '此项意图未接纳，请按原编写回执核对原因。' :
        savedChange ? '已保存内容与提交意图有可定位差别。' :
        reason && intent.op === 'object' ? reason : '此项已保存，在当前读口未找到可唯一核实的成员。',
    } satisfies UseCheckItem;
    items.push(item);
  }
  return { items, pairs };
}
