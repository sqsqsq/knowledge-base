import { citedCondition } from '../app/production/use-check-distinctions.mjs';
import { unreadCounterpart } from '../app/production/use-check-counterparts.mjs';
import { object } from '../knowledge/model/semantics.mjs';
import type { UseCheckItem, UseCheckSummary } from '../ports/use-check.mjs';

export type ReviewHint = {
  question: string; id: string; source?: string; site?: string; original?: string; draft?: string; draftAt?: string; was?: string; clipped?: true;
};

/** What a hint may take at least. It may use what the first 1024 bytes of a reply have left before the check begins. */
export const hintBytes = 512;
const size = (hint: ReviewHint) => Buffer.byteLength(',"reviewHint":' + JSON.stringify(hint));

/** The question chosen for this reply, kept even when longer details do not fit. The wording travels with this reply only.
 *  `ref` names the entry that wording was saved as. */
export type Lead = { item: UseCheckItem; draft?: string; said?: string; ref?: string; revised?: { was: string; now: string; text: string; question: string } };

const unquoted = '旧句的一条限制在换稿后没有哪一句再作，原文过长未附。新依据改变了那类对象、动作或时点吗？有据可保留。';

/** A short preview. The full item stays in the saved check under the same id. */
export function reviewHint(response: object, check: UseCheckSummary, lead?: Lead, room = hintBytes): ReviewHint | undefined {
  if (process.env.KB_USE_CHECK_SUGGESTIONS === '0') return;
  const rows: unknown[] = 'items' in response && Array.isArray(response.items) ? response.items : [];
  const place = (text: string) => rows.findIndex(row => object(row) && (lead?.ref === undefined ? row.after === text : row.ref === lead.ref));
  if (lead?.revised) {
    const { was, now: draft, text, question } = lead.revised;
    const at = place(text);
    const full: ReviewHint = { question, id: lead.item.id, was, draft, ...(at < 0 ? {} : { draftAt: 'items/' + at }) };
    return [full, { ...full, draft: undefined, clipped: true as const }].find(hint => size(hint) <= room) ??
      { question: unquoted, id: lead.item.id, ...(at < 0 ? {} : { draftAt: full.draftAt }), clipped: true };
  }
  const items = new Map(check.items?.map(item => [item.id, item]));
  const item = lead?.item ?? check.next?.flatMap(action => action.kind === 'agent' ? action.items : [])
    .map(id => items.get(id)).find(row => row?.probe?.reason === citedCondition || row?.probe?.reason === unreadCounterpart);
  if (!item?.probe) return;
  const [first] = item.probe.sites;
  const excerpts = object(item.after) && Array.isArray(item.after.excerpts) ? item.after.excerpts : [];
  const original = object(excerpts[0]) && typeof excerpts[0].original === 'string' ? excerpts[0].original.trim() : undefined;
  const site = first && `${first.path}${first.lines ? ':' + first.lines.replace(/^(\d+)-\1$/u, '$1') : ''}`;
  const draft = lead?.draft;
  const earlier = draft !== undefined && item.probe.reason === unreadCounterpart;
  const index = draft === undefined ? -1 : place(draft);
  const full: ReviewHint = { question: item.probe.distinction, id: item.id, source: first?.source };
  const at = index < 0 ? {} : { draftAt: 'items/' + index };
  const whole = earlier || index >= 0 ? { draft, ...at } : {};
  const part = index >= 0 && lead?.said !== undefined ? { draft: lead.said, ...at } : whole;
  // Whole fields are dropped. Cutting inside a condition could reverse it. A counterpart asks about the draft, any other question about the original.
  const own = { ...full, site, ...part, clipped: true as const };
  const source = { ...full, site, original, clipped: true as const };
  const choices: ReviewHint[] = [
    { ...full, site, original, ...whole },
    { ...full, site, original, ...part },
    ...earlier ? [own, source] : [source, own],
    { ...full, site, clipped: true },
  ];
  return choices.find(hint => size(hint) <= room);
}
