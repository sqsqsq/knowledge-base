// A reader who starts from one object only gets what is connected to it. Where its text leans on another object by name
// alone, that object's conditions stay out of reach. This asks the draft itself, the way a reader would, and reports
// what did not come back. Two names in one sentence prove no relation, so nothing is connected here.

import { randomBytes } from 'node:crypto';
import { readerV2 } from '../access/reading.mjs';
import { conditional } from '../knowledge/reconstruction/source-distinctions.mjs';
import { lineSpan } from '../knowledge/reconstruction/source-windows.mjs';
import type { RecordPage } from '../knowledge/records.mjs';
import { canonicalDigest } from '../shared/values.mjs';
import { readTrialQuestion } from './try-read.mjs';
import type { AuthorCheckFrame } from './use-check-frame.mjs';

/** Asking for `from` returned `text`, which names `to`, but not `missing`, which `to` says. */
export type Apart = { id: string; from: string; to: string; text: string; missing: string; at?: { source: string; path: string; line: number; end: number } };

const askLimit = 32;
const askTime = 1000;
const asList = (value: unknown) => (Array.isArray(value) ? value : [value]).filter((id): id is string => typeof id === 'string');

/** `related` are the places already connected, so that losing the relation later is asked about again. `more` says that
 * this did not get to everything. */
export function unlinked(frame: AuthorCheckFrame, known: ReadonlySet<string>, limit: number, until: number): { apart: Apart[]; related: string[]; more: boolean } {
  const { contents, first: { prepared } } = frame;
  const written = new Set(frame.binding.subject.kind === 'prepared' ? prepared?.changes.map(pin => pin.id) : contents.changed);
  const records = contents.pages.map(page => page.record).filter(row => row.type !== 'Evidence' && !contents.blocked.has(row.id));
  const objects = records.filter(row => row.type !== 'BusinessRule');
  // A new rule is a new condition of what it controls.
  for (const row of records) if (row.type === 'BusinessRule' && written.has(row.id)) for (const id of asList(row.controls)) written.add(id);
  const named = Map.groupBy(objects.flatMap(row => [...new Set([row.name, ...row.aliases ?? []])].map(name => ({ name, row }))), ({ name }) => name);
  // One name for two objects says nothing about which is meant.
  const names = [...named].flatMap(([name, rows]) => rows.length === 1 && name.length > 1 ? rows : []).sort((a, b) => b.name.length - a.name.length);
  const pairs = new Set<string>();
  const pair = (a: string, b: string) => [a, b].sort().join('\0');
  for (const row of records) {
    for (const link of row.links ?? []) pairs.add(pair(row.id, link.to));
    if (row.type === 'BusinessRule') for (const a of asList(row.controls)) for (const b of asList(row.applies_to)) pairs.add(pair(a, b));
  }
  const says = (row: RecordPage) => records.filter(other => other === row || other.controls === row.id).flatMap(other => other.claims ?? [])
    .flatMap(({ text, kind }) => text && kind !== 'proposal' ? [text] : []);
  const apart: Apart[] = [];
  const related: string[] = [];
  let asked = 0;
  until = Math.min(until, performance.now() + askTime);
  for (const row of objects) {
    if (performance.now() > until) return { apart, related, more: true };
    const others = names.filter(({ row: other }) => other === row || written.has(row.id) || written.has(other.id));
    const mentions = new Map<RecordPage, { text: string; evidence: string[] }>();
    for (const { text, kind, evidence = [] } of row.claims ?? []) if (text && kind !== 'proposal') {
      let rest = text;
      // The longest name goes first. A shorter one inside it is not meant.
      for (const { name, row: other } of others) {
        const parts = rest.split(name);
        if (parts.length < 2 || /^\w/u.test(name) && !parts.some((part, i) => i < parts.length - 1 && !/[\w-]$/u.test(part) && !/^[\w-]/u.test(parts[i + 1]!))) continue;
        rest = parts.join(' ');
        if (other !== row && !mentions.has(other)) mentions.set(other, { text, evidence });
      }
    }
    let answer: string | undefined;
    for (const [other, { text, evidence }] of mentions) {
      const id = canonicalDigest(['use-check:unlinked/1', row.id, other.id]);
      if (pairs.has(pair(row.id, other.id))) { related.push(id); continue; }
      const conditions = says(other).filter(conditional);
      if (known.has(id) || !conditions.length) continue;
      if (apart.length >= limit) return { apart, related, more: true };
      if (answer === undefined) {
        if (asked++ >= askLimit) return { apart, related, more: true };
        const view = frame.readView();
        const read = readerV2(view.read(randomBytes(32), id));
        answer = JSON.stringify(readTrialQuestion({ id, question: row.name, role: '读者', purpose: 'explain' }, read, view, id, new Set()));
      }
      const missing = conditions.find(condition => !answer!.includes(JSON.stringify(condition).slice(1, -1)));
      const at = evidence.flatMap(ref => {
        const { source, path, lines } = contents.evidence.get(ref) ?? {};
        const span = lineSpan(lines);
        return source && path && span ? [{ source, path, ...span }] : [];
      })[0];
      if (missing) apart.push({ id, from: row.name, to: other.name, text, missing, ...(at ? { at } : {}) });
    }
  }
  return { apart, related, more: false };
}
