import type { CandidateContents } from './try-read-view.mjs';
import { projectedEvidenceIncomplete, type ProjectedMember } from '../../ports/projection.mjs';
import { ruleInput } from '../../knowledge/projection/clauses.mjs';
import { unversionedRef } from '../../knowledge/projection/formal-identity.mjs';
import type { Clause, RecordPage } from '../../knowledge/records.mjs';
import type { RuleContextV2 } from '../../ports/reading.mjs';
import { canonical } from '../../shared/values.mjs';
import { mapSupport } from '../../knowledge/model/result-support.mjs';
import { object } from '../../knowledge/model/semantics.mjs';

export type DeliveryEvidence = {
  ref: string;
  path?: string;
  version?: string;
  digest?: string;
  lines?: string;
};

export type DeliveryMember = {
  ref: string;
  id?: string;
  record?: string;
  label?: string;
  text: string;
  fields?: Record<string, unknown>;
  evidence?: DeliveryEvidence[];
};

/** A relation of a visible object. `unavailable`: the other end cannot be read here, which does not mean that it is missing. */
export type DeliveryLink = {
  ref: string; rel: string; from: { ref: string; name: string }; to: { ref: string; name?: string; unavailable?: true };
  fields?: Record<string, unknown>; evidence?: DeliveryEvidence[];
};

export type DeliveryView = {
  revision: string;
  complete: boolean;
  members: DeliveryMember[];
  incompleteEvidence?: ReadonlySet<string>;
};

function clauseFields(record: RecordPage, clause: Clause, context?: RuleContextV2) {
  const { controls, event, stage, scope, use, state, when, within, effect, kind, modality, from, until, zone, time_basis }
    = ruleInput(record, clause);
  const proof = (refs: string[]) => refs.map(unversionedRef).sort();
  return { controls, event, stage, scope, support: clause.support && mapSupport(clause.support, unversionedRef), use: use?.slice().sort(), state: state?.slice().sort(), when, within, effect,
    kind, modality, from, until, zone, time_basis, order: clause.order,
    stateless: context?.stateless, conditions: context?.conditions,
    premises: context?.premises.length ? context.premises.map(({ id, text, evidence }) => ({ id, text, evidence: proof(evidence) })) : clause.premises,
    unknown: context?.unknown.length ? context.unknown.map(item => {
      if (typeof item === 'string') return item;
      const { affects, evidence, slots, ...limit } = item;
      return { ...limit, affects: affects.slice().sort(), evidence: proof(evidence),
        ...(slots?.length ? { slots: slots.slice().sort() } : {}) };
    }) : undefined,
    depends_on: clause.depends_on, status: clause.status };
}

const located = (contents: CandidateContents, ref: string): DeliveryEvidence => {
  const site = contents.evidence.get(unversionedRef(ref));
  return site?.digest && site.version ? { ref, path: site.path, version: site.version, digest: site.digest, lines: site.lines } : { ref };
};

/** Relations decide which conditions reach a reader who asks about one end only, so they are handed over beside the clauses. */
export function deliveryLinks(contents: CandidateContents): DeliveryLink[] {
  const hidden = (id: string) => contents.blocked.has(id) || contents.withheld.has(id);
  return contents.pages.flatMap(({ record }) => record.type === 'Evidence' || hidden(record.id) ? [] : (record.links ?? []).flatMap(link => {
    const { id, rel, to, evidence, text, ...rest } = link;
    if (hidden(record.id + '/' + id)) return [];
    const other = hidden(to) ? undefined : contents.byId.get(to);
    // Its text can name the end that may not be read here.
    const fields = { ...rest, ...(other && text !== undefined ? { text } : {}) };
    return { ref: record.id + '/' + id, rel, from: { ref: record.id, name: record.name },
      to: other ? { ref: to, name: other.name } : { ref: to, unavailable: true as const }, fields, evidence: evidence?.map(ref => located(contents, ref)) };
  }));
}

export function deliveryView(contents: CandidateContents, revision: string,
    projected: Iterable<ProjectedMember & { context?: RuleContextV2 }>, originals = true): DeliveryView {
  const members: DeliveryMember[] = [];
  const incompleteEvidence = new Set<string>();
  const proof = (ref: string) => originals ? located(contents, ref) : { ref };
  for (const row of projected) {
    const { member, payload, context } = row;
    const record = contents.byId.get(member.page);
    if (!record) continue;
    if (row[projectedEvidenceIncomplete]) incompleteEvidence.add(member.id);
    const address = { ref: member.ref, id: member.id, record: member.page, evidence: payload.evidence.map(proof) };
    if (payload.clause) {
      const clause = payload.clause;
      members.push({ ...address, label: clause.label, text: clause.text, fields: clauseFields(record, clause, context) });
    } else if (payload.field) {
      const { name, text, kind, scope, qualifier, value, unit } = payload.field;
      members.push({ ...address, label: name, text: text ?? name, fields: { name, kind, scope, qualifier, value, unit } });
    }
  }
  const expected = contents.pages.reduce((count, { record }) => count + (record.claims?.length ?? 0) + (record.fields?.length ?? 0), 0);
  return { revision, complete: !contents.pending && !contents.blocked.size && !contents.withheld.size && members.length === expected,
    members: members.sort((left, right) => left.ref.localeCompare(right.ref)),
    ...(incompleteEvidence.size ? { incompleteEvidence } : {}) };
}

export function previousDeliveryView(view: DeliveryView, previous: Pick<CandidateContents, 'changed'>, current: Pick<CandidateContents, 'changed'>,
    formalRevision: string | undefined, official?: DeliveryView) {
  const formal = new Map(official?.members.map(member => [member.id, member]));
  const formalMembers = new Set<string>();
  const members = view.members.flatMap(member => {
    if (!member.id || !member.record) return [];
    const prior = formal.get(member.id);
    if (previous.changed.has(member.record) && (!prior || deliveryText(prior.text) !== deliveryText(member.text) ||
        deliveryFields(prior, member).length > 0 ||
        canonical(deliveryEvidenceRefs(prior)) !== canonical(deliveryEvidenceRefs(member)))) return [member];
    if (!current.changed.has(member.record)) return [];
    formalMembers.add(member.id);
    return [{ ...member, ref: formalRevision ? formalRevision + '/' + unversionedRef(member.ref) : member.ref }];
  });
  return { ...view, members, formalMembers };
}

export function deliveryEvidenceRefs(member: DeliveryMember) {
  return [...new Set((member.evidence ?? []).map(proof => unversionedRef(proof.ref)))].sort();
}

function withoutEvidence(value: unknown) {
  if (!Array.isArray(value)) return value;
  return value.map((entry: unknown) => {
    if (!object(entry)) return entry;
    const { evidence: _evidence, ...fields } = entry;
    return fields;
  });
}

export function deliveryFields(left: DeliveryMember, right: DeliveryMember, evidenceIncomplete = false) {
  const keys = new Set([...Object.keys(left.fields ?? {}), ...Object.keys(right.fields ?? {})]);
  return [...keys].filter(key => {
    const a = left.fields?.[key];
    const b = right.fields?.[key];
    return evidenceIncomplete && (key === 'premises' || key === 'unknown')
      ? canonical(withoutEvidence(a)) !== canonical(withoutEvidence(b)) : canonical(a) !== canonical(b);
  }).sort();
}

export function deliveryText(text: string) {
  return text.replace(/\s+/g, ' ').trim();
}
