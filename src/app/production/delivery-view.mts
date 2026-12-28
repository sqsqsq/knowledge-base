import type { CandidateContents } from './try-read-view.mjs';
import { projectedEvidenceIncomplete, type ProjectedMember } from '../../ports/projection.mjs';
import { ruleInput } from '../../knowledge/projection/clauses.mjs';
import { unversionedRef } from '../../knowledge/projection/formal-identity.mjs';
import type { Clause, RecordPage } from '../../knowledge/records.mjs';
import type { RuleContextV2 } from '../../ports/reading.mjs';
import { canonical } from '../../shared/values.mjs';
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
  return { controls, event, stage, scope, use: use?.slice().sort(), state: state?.slice().sort(), when, within, effect,
    kind, modality, from, until, zone, time_basis, order: clause.order,
    stateless: context?.stateless, conditions: context?.conditions,
    premises: context?.premises.length ? context.premises.map(({ id, text, evidence }) => ({ id, text, evidence: proof(evidence) })) : clause.premises,
    unknown: context?.unknown.length ? context.unknown.map(item => typeof item === 'string' ? item :
      { ...item, affects: item.affects.slice().sort(), evidence: proof(item.evidence) }) : undefined,
    depends_on: clause.depends_on, status: clause.status };
}

export function deliveryView(contents: CandidateContents, revision: string,
    projected: Iterable<ProjectedMember & { context?: RuleContextV2 }>, originals = true): DeliveryView {
  const members: DeliveryMember[] = [];
  const incompleteEvidence = new Set<string>();
  const proof = (ref: string) => {
    const site = originals ? contents.evidence.get(unversionedRef(ref)) : undefined;
    return site?.digest && site.version ? { ref, path: site.path, version: site.version, digest: site.digest, lines: site.lines } : { ref };
  };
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
