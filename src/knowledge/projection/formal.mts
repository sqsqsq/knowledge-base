import { unique, type Priority } from '../model/semantics.mjs';
import { needsResultSupport } from '../judgment/decide.mjs';
import { mapSupport } from '../model/result-support.mjs';
import { citations, dependencies, effectReferences } from '../ownership.mjs';
import { approvals, axes, clauseKeys, clauseUse, openQuestions, precedence, questionLimitations, ruleInput, structuredUses } from './clauses.mjs';
import type { Clause, Field, RecordPage } from '../records.mjs';
import type { EdgeV2, MemberV2, RuleContextV2, RuleV2 } from '../../ports/reading.mjs';
import type { FormalIdentity, FormalMember, FormalOrigin, ProjectedPayload,
  ProjectionEvent, ProjectionSource, ProjectionState } from '../../ports/projection.mjs';
import { projectedEvidenceIncomplete } from '../../ports/projection.mjs';
import { canonical, digest } from '../../shared/values.mjs';
import { clauseId, fieldId, identities, localId } from './formal-identity.mjs';

type References = { found: FormalIdentity[]; complete: boolean; hidden: boolean };
const list = (value: string | string[] | undefined | null) => typeof value === 'string' ? [value] : value ?? [];
const lex = (value: string) => value.normalize('NFKC').trim();

export function* projectFormal(source: ProjectionSource, state: ProjectionState, { restricted: scoped }: {
  restricted: boolean;
}): Generator<ProjectionEvent> {
  function refs(values: string[], page?: string, requireMember = true): References {
    const keys = unique(values.filter(Boolean));
    const known = keys.map(key => source.lookup(key, page));
    const owners = keys.map((key, i) => known[i] ?? source.owner(key, page));
    return {
      found: owners.flatMap((item, index) => item?.visible
        ? [item, ...(!known[index] ? source.fields(keys[index]!, item) : [])] : []),
      complete: !requireMember || known.every(item => !!item?.visible),
      hidden: owners.some(item => item?.visible === false),
    };
  }
  function proofs(values: string[], page?: string) {
    const result = refs(values, page);
    const keys = unique(values.filter(Boolean));
    const targets = keys.map(ref => source.lookup(ref, page)).filter((item): item is FormalIdentity =>
      !!item?.visible && item.kind === 'record' && source.page(item.page)?.type === 'Evidence');
    return { ...result, access: result.found, found: targets, complete: result.complete && targets.length === keys.length };
  }
  const exact = (items: FormalIdentity[]) => unique(items.map(item => item.ref));
  const ids = (items: FormalIdentity[]) => unique(items.map(item => item.id));
  function expansion() {
    const access = new Set<string>();
    const expanded = new Map<string, string[]>();
    function expand(uses: string[]) {
      return unique(uses.flatMap(use => {
        const known = expanded.get(use);
        if (known) return known;
        const result = [use];
        if (source.lookup(use)?.visible) {
          const seen = new Set(result);
          for (const row of source.users(use)) {
            const member = row.member;
            if (seen.has(member)) continue;
            const evidence = proofs(row.evidence);
            if (evidence.hidden) continue;
            seen.add(member);
            result.push(member);
            for (const id of [member, row.witness, ...ids(evidence.access)]) access.add(id);
          }
        }
        expanded.set(use, result);
        return result;
      }));
    }
    return { expand, access };
  }
  const approvalRefs = (record: RecordPage, claim: Clause) => {
    const declaration = claim.approval ?? record.approval;
    return [...list(declaration?.authority), ...declaration?.uses ?? [], ...axes(declaration?.when)];
  };
  function contextFor(record: RecordPage, clause: Clause) {
    const keys = clauseKeys(record, clause);
    const conditions = Object.fromEntries(Object.entries(record.conditions ?? {}).filter(([key, item]) =>
      record.claims?.length === 1 || keys.includes(key) || !!item.of && keys.includes(item.of)));
    const declared = record.premises?.filter(item => clause.premises?.includes(item.id) ||
      clause.premises?.includes(localId(record.id, item.id))) ?? [];
    const unknown = openQuestions(record, clause);
    const citations = [...declared.flatMap(item => item.evidence ?? []),
      ...unknown.flatMap(item => typeof item === 'string' ? [] : item.evidence ?? [])];
    const conditionsRefs = Object.entries(conditions).flatMap(([id, condition]) => [id, ...list(condition.of)]);
    const scope = refs([...conditionsRefs, ...unknown.flatMap(item => typeof item === 'string' ? [] : item.affects ?? [])],
      record.id, false);
    const evidence = proofs(citations, record.id);
    const context: RuleContextV2 = {
      ...(record.stateless === undefined ? {} : { stateless: record.stateless }),
      ...(Object.keys(conditions).length ? { conditions } : {}),
      premises: declared.map(item => ({ id: item.id, ref: source.lookup(localId(record.id, item.id))!.ref, text: item.text,
        evidence: exact(proofs(item.evidence ?? [], record.id).found) })),
      unknown: unknown.map(item => typeof item === 'string' ? item : {
        ...item, evidence: exact(proofs(item.evidence ?? [], record.id).found),
      }),
    };
    return { context, scope, evidence };
  }
  function relatedRecords(record: RecordPage, references: string[]) {
    const crossed = refs(references, record.id).found.map(item => item.page);
    const dependencies = unique(crossed).flatMap(id => source.page(id) ?? []);
    const proofsOfDecision = refs(dependencies.flatMap(row => row.evidence)).found.map(item => item.page);
    return [...new Map([record, ...dependencies, ...unique(proofsOfDecision).flatMap(id => source.page(id) ?? [])]
      .map(row => [row.id, row])).values()];
  }
  function references(record: RecordPage, clause: Clause) {
    const required = refs([ ...list(record.controls), ...clauseUse(record, clause).targets, ...clause.premises ?? [] ], record.id);
    const dependency = refs([
      ...clause.depends_on ?? [], ...axes(clause.within), ...axes(clause.when), ...axes(record.within), ...axes(record.when),
      ...effectReferences(clause.effect), ...approvalRefs(record, clause),
    ], record.id, false);
    return { found: [...required.found, ...dependency.found], complete: required.complete,
      hidden: required.hidden || dependency.hidden };
  }
  function* markProofs(values: string[], page: string, safe: boolean, member?: string) {
    for (const ref of new Set(values)) {
      const item = source.lookup(ref, page);
      if (!item?.visible || item.kind !== 'record' || source.page(item.page)?.type !== 'Evidence') continue;
      state.noteProof(item.id, safe);
      if (safe && member) yield { kind: 'evidenceUse', proof: item.id, member } as const;
    }
  }
  function writeMember(identity: FormalIdentity, origin: FormalOrigin, type: string, label: string,
      payload: ProjectedPayload, accesses: string[], limited: boolean, aliases: string[] = [],
      searchText?: string): Extract<ProjectionEvent, { kind: 'member' }> {
    const member: MemberV2 = { id: identity.id, ref: identity.ref, page: identity.page, kind: identity.kind,
      revision: origin.revision, digest: digest(canonical(payload)), type, name: lex(label) };
    state.markMember(member.id);
    return { kind: 'member', value: { member, origin, payload, accesses: unique(accesses), limited, aliases, searchText } };
  }
  function* addMembers(row: FormalMember): Generator<ProjectionEvent> {
    const { record, origin } = row;
    const pageEvidence = citations(record);
    if (!row.visible) {
      yield* markProofs(pageEvidence, record.id, false);
      return;
    }
    const referenced = refs([...dependencies(record),
      ...(record.claims ?? []).flatMap(clause => effectReferences(clause.effect)),
      ...(record.unknown ?? []).flatMap(limit => typeof limit === 'string' ? [] : limit.affects ?? []),
    ], record.id, false);
    const allEvidence = proofs(pageEvidence, record.id);
    const clauseRefs = (record.claims ?? []).map(clause => references(record, clause));
    const pageHidden = referenced.hidden || allEvidence.hidden || clauseRefs.some(result => result.hidden);
    const recordLimited = !allEvidence.complete || clauseRefs.some(result => !result.complete);
    const content = scoped ? undefined : row.content;
    const access = [...ids(referenced.found), ...ids(allEvidence.access), ...clauseRefs.flatMap(item => ids(item.found)),
      ...identities(record, origin.revision).filter(identity => identity.kind !== 'record').map(identity => identity.id)];
    const point = record.controls || record.event || record.stage
      ? { controls: record.controls, event: record.event, stage: record.stage } : undefined;
    if (!pageHidden) {
      yield writeMember(source.lookup(record.id)!, origin, record.type, record.name,
        { record, content, point, evidence: exact(allEvidence.found) }, access, recordLimited, record.aliases, [
          record.name, ...record.aliases ?? [], ...(record.claims ?? []).map(clause => clause.text),
          ...(content === undefined ? [] : [row.body]),
        ].join(' '));
    }
    yield* markProofs(pageEvidence, record.id, !pageHidden, record.id);
    for (const clause of record.claims ?? []) {
      const id = clauseId(record, clause);
      const evidence = proofs(clause.evidence ?? [], record.id);
      const required = references(record, clause);
      const frame = contextFor(record, clause);
      const known = relatedRecords(record, [...approvalRefs(record, clause), ...clause.evidence ?? []]);
      const scope = expansion();
      const effective = approvals(known, scope.expand).approve(record, clause);
      const effectiveProof = proofs(effective?.evidence ?? [], record.id);
      const application = refs([...list(effective?.authority), ...effective?.uses ?? [], ...axes(effective?.when)], record.id, false);
      const hidden = required.hidden || evidence.hidden || frame.scope.hidden || frame.evidence.hidden ||
        effectiveProof.hidden || application.hidden;
      const proofIds = [...clause.evidence ?? [], ...effective?.evidence ?? [],
        ...frame.evidence.found.map(item => item.id)];
      yield* markProofs(proofIds, record.id, !hidden, id);
      if (hidden) continue;
      const input = ruleInput(record, clause, effective, scope.expand);
      const control = input.controls ? source.lookup(input.controls) : undefined;
      const pointRule = !!input.controls || record.type === 'BusinessRule' || input.kind === 'requirement';
      const missingProof = !evidence.complete || !effectiveProof.complete || !frame.evidence.complete;
      const questions = questionLimitations(frame.context.unknown);
      const readLimited = input.limitations?.some(note => note !== needsResultSupport && !questions.includes(note)) ||
        pointRule && !control || !required.complete || missingProof && !input.support ||
        !effectiveProof.complete || !frame.evidence.complete;
      const limitations = unique([
        ...input.limitations ?? [], ...(pointRule && !control ? ['缺少已登记的控制对象'] : []),
        ...(!required.complete ? ['条款引用的作用点、用途或前提未核实'] : []),
        ...((!evidence.complete && !input.support || !frame.evidence.complete) ? ['条款依据未全部核实'] : []),
        ...(!effectiveProof.complete ? ['批准依据未取得'] : []),
      ]);
      const support = input.support && mapSupport(input.support, ref => source.lookup(ref, record.id)?.ref ?? ref);
      const editable = { ...input, limitations, evidence: exact(evidence.found), ...(support ? { support } : {}), effective: effective ? {
        ...effective, ...(effective.evidence ? { evidence: exact(effectiveProof.found) } : {}),
      } : undefined };
      const accesses = [...ids(evidence.access), ...ids(required.found), ...ids(effectiveProof.access), ...ids(application.found),
        ...ids(frame.scope.found), ...ids(frame.evidence.access), ...scope.access];
      const labeled = { ...clause, label: clause.label ?? clause.id };
      const payload = { clause: labeled, evidence: exact([...evidence.found, ...effectiveProof.found, ...frame.evidence.found]),
        point: { controls: editable.controls, event: editable.event, stage: editable.stage } };
      const identity = source.lookup(id)!;
      const member = writeMember(identity, origin, record.type, clause.label ?? clause.id, payload, accesses, readLimited);
      if (missingProof) member.value[projectedEvidenceIncomplete] = true;
      yield member;
      const data: Omit<RuleV2, 'member' | 'priorities'> = { clause: labeled, rule: editable, evidence: payload.evidence, context: frame.context };
      // The row also carries the independent clause text/context for fetch. Only rulesFor uses the point marker.
      yield { kind: 'rule', value: { id, controls: pointRule ? control?.id ?? '' : undefined,
        event: input.event ?? '', stage: input.stage ?? '', data, accesses: unique(accesses) } };
    }
    for (const scenario of record.scenarios ?? []) {
      const depends = refs(list(scenario.uses), record.id);
      const evidence = proofs(scenario.evidence ?? []);
      const safe = !depends.hidden && !evidence.hidden;
      yield* markProofs(scenario.evidence ?? [], record.id, safe, scenario.id);
      if (safe) yield writeMember(source.lookup(scenario.id)!, origin, 'Scenario', scenario.name, { evidence: exact(evidence.found) },
        [...ids(evidence.access), ...ids(depends.found)], !depends.complete || !evidence.complete, [], scenario.name);
    }
    const key = record.key && !pageHidden ? [{ id: record.id + '.key', name: record.key.field, evidence: [] }] : [];
    for (const item of [...record.premises ?? [], ...record.links ?? [], ...record.states ?? [], ...record.fields ?? [], ...key]) {
      const field = 'value' in item && 'name' in item ? item as Field : undefined;
      const identity = source.lookup(field ? fieldId(record, field) : item.id === record.id + '.key' ?
        item.id : localId(record.id, item.id))!;
      const evidence = proofs('evidence' in item ? item.evidence ?? [] : []);
      const target = refs('to' in item && typeof item.to === 'string' ? [item.to] : [], record.id);
      const safe = !evidence.hidden && !target.hidden;
      yield* markProofs('evidence' in item ? item.evidence ?? [] : [], record.id, safe, identity.id);
      if (!safe) continue;
      const premise = identity.kind === 'premise' && 'text' in item && typeof item.text === 'string'
        ? { id: item.id, ref: identity.ref, text: item.text, evidence: exact(evidence.found) } : undefined;
      const member = writeMember(identity, origin, record.type, 'name' in item ? item.name : item.id,
        { evidence: exact(evidence.found), premise, field }, [...ids(evidence.access), ...ids(target.found)], !evidence.complete);
      if (field && !evidence.complete) member.value[projectedEvidenceIncomplete] = true;
      yield member;
    }
  }
  function* addEdge(owner: string, start: string, finish: string, relation: string, reference: string, evidence: string[],
      scope?: string, qualifier?: string, role?: string): Generator<ProjectionEvent> {
    const from = source.lookup(start);
    if (!from || !state.hasMember(from.id) || !state.hasMember(owner)) return;
    const to = source.lookup(finish, from.page);
    const container = to ?? source.owner(finish, from.page);
    const cite = proofs(evidence, from.page);
    if (container?.visible === false || cite.hidden) return;
    const isDependency = relation === 'depends_on';
    if (!isDependency && (!to || !state.hasMember(to.id)) || isDependency && container && !state.hasMember(container.id)) {
      yield { kind: 'gap', root: from.id, relation, direction: 'out', owner };
      return;
    }
    const target = to?.id ?? finish;
    const targetPage = isDependency && container?.page !== target ? container?.page : undefined;
    if (!cite.complete) {
      yield { kind: 'gap', root: from.id, relation, direction: 'out', owner };
      if (to) yield { kind: 'gap', root: to.id, relation, direction: 'in', owner };
      else if (isDependency) yield { kind: 'gap', root: target, relation, direction: 'in', owner };
      if (isDependency && targetPage) yield { kind: 'gap', root: targetPage, relation, direction: 'in', owner };
    }
    const data: EdgeV2 = { from: from.id, to: target, relation, ref: reference, evidence: exact(cite.found), scope, qualifier, role };
    const key = canonical([from.id, relation, target, reference.slice(reference.indexOf('/') + 1)]);
    yield { kind: 'edge', value: { key, edge: data, finishOwner: targetPage, owner,
      accesses: unique([...ids(cite.access), ...list(container?.id),
        ...(isDependency && !to ? ids(source.fields(finish, container)) : [])]) } };
  }
  function* addRelations(row: FormalMember): Generator<ProjectionEvent> {
    const { record } = row;
    const owner = record.id;
    const control = record.controls && source.lookup(record.controls);
    if (control && state.hasMember(control.id) && (row.withheldRequirement || record.claims?.some(clause =>
        (clause.kind ?? record.kind) === 'requirement' && !state.hasMember(clauseId(record, clause))))) {
      // Only the visible point is named. A competing requirement may have been withheld.
      yield { kind: 'gap', root: control.id, relation: 'controls', direction: 'in', owner: control.id };
    }
    if (!row.visible) return;
    const recordRef = source.lookup(owner)!.ref;
    for (const link of record.links ?? []) {
      const identity = source.lookup(localId(owner, link.id))!;
      yield* addEdge(identity.id, owner, link.to, link.rel, identity.ref, link.evidence ?? [], link.scope, link.qualifier, link.role);
    }
    for (const scenario of record.scenarios ?? []) for (const use of list(scenario.uses)) {
      yield* addEdge(scenario.id, scenario.id, use, 'uses', source.lookup(scenario.id)!.ref, scenario.evidence ?? []);
    }
    for (const use of unique(list(record.applies_to))) yield* addEdge(owner, owner, use, 'applies_to', recordRef, record.evidence);
    if (record.controls) yield* addEdge(owner, owner, record.controls, 'controls', recordRef, record.evidence);
    for (const clause of record.claims ?? []) {
      const id = clauseId(record, clause);
      if (!state.hasMember(id)) continue;
      const ref = source.lookup(id)!.ref;
      const raw = clause.evidence ?? [];
      const declared = clauseUse(record, clause);
      if (!declared.ambiguous) for (const use of declared.targets) yield* addEdge(id, id, use, 'applies_to', ref, raw, clause.scope);
      const effects = effectReferences(clause.effect).filter(dependency => source.owner(dependency, owner));
      for (const dependency of unique([...clause.depends_on ?? [], ...clause.premises ?? [], ...effects])) {
        yield* addEdge(id, id, dependency, 'depends_on', ref, raw);
      }
      if (record.controls) yield* addEdge(id, id, record.controls, 'controls', ref, raw);
      for (const evidence of proofs(raw).found) yield* addEdge(id, id, evidence.id, 'evidence', ref, []);
    }
    const declarations = [...record.precedence ?? []].flatMap(entry => [entry.over, ...entry.under,
      ...list(entry.authority), ...entry.evidence, ...structuredUses(entry.when)]);
    if (record.over && record.under) declarations.push(record.over, ...list(record.under), ...record.evidence);
    if (!declarations.length || !state.hasMember(owner)) return;
    const available = relatedRecords(record, declarations);
    const scope = expansion();
    for (const item of precedence(available, scope.expand).filter(item => item.id === owner || item.id.startsWith(owner + '/'))) {
      const associated = refs([item.over, ...list(item.under)], owner);
      const evidence = proofs(item.evidence);
      const use = refs([...(item.use ?? []), ...structuredUses(item.when)]);
      const declared = record.precedence?.find(row => item.id === owner + '/' + row.id + (row.rev ? '@' + row.rev : ''));
      const author = refs([declared?.authority ?? owner]);
      const relevant = [...ids(associated.found), ...ids(evidence.access), ...ids(use.found), ...ids(author.found), owner, ...scope.access];
      const safe = associated.complete && evidence.complete && use.complete && author.complete;
      if (associated.hidden || evidence.hidden || use.hidden || author.hidden || scoped && !safe) continue;
      const output: Priority = { ...item, evidence: exact(evidence.found), verified: item.verified && safe };
      for (const identity of associated.found) {
        if (identity.kind === 'clause' && state.hasMember(identity.id)) yield { kind: 'priority', rule: identity.id, value: output, accesses: unique(relevant) };
      }
    }
  }
  for (const row of source.members()) {
    if (row.record.type !== 'Evidence') yield* addMembers(row);
  }
  for (const row of source.members()) {
    if (row.visible && row.record.type === 'Evidence' && (!scoped || state.proofUse(row.record.id) !== false)) {
      yield* addMembers(row);
    }
  }
  for (const row of source.members()) yield* addRelations(row);
}
