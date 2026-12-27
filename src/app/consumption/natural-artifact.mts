import { canonical, canonicalDigest, digest } from '../../shared/values.mjs';
import type { Report } from './legacy/handoff.mjs';
import { changes, list, object, scopes, text, type Registration } from './legacy/consume-contract.mjs';
import { attachmentIdentity, isRegistration, type Actual, type AttachmentIdentity, type BoundActual,
  type NaturalObservation, type NaturalReview, type Stage, type SuiteBinding } from './contract.mjs';
import type { Statement } from './artifact.mjs';

export function attachmentDigest(rows: AttachmentIdentity[]) {
  return canonicalDigest(rows.map(row => canonical([row.id, row.where, row.revision, row.digest])).sort());
}

type Source = { content: string; where: string; coverage: 'complete' | 'partial' };

function sourcesFor(actual: Actual, record: BoundActual, body: string | undefined, fromHost: boolean) {
  const manifest = record.attachments ?? [];
  const attachments = actual.attachments ?? [];
  const sources = new Map<string | undefined, Source>();
  if (body !== undefined) sources.set(undefined, { content: body, where: record.where, coverage: 'complete' });
  if (!manifest.every(attachmentIdentity) || new Set(manifest.map(row => row.id)).size !== manifest.length) return;
  const attachmentsDigest = attachmentDigest(manifest);
  if (attachmentsDigest !== attachmentDigest(attachments)) return;
  for (const row of manifest) {
    const attachment = attachments.find(candidate => candidate.id === row.id);
    if (attachment?.content === undefined || digest(attachment.content) !== attachment.contentDigest ||
        !fromHost && (row.readable?.contentDigest !== attachment.contentDigest || row.readable?.coverage !== attachment.coverage)) continue;
    sources.set(row.id, { content: attachment.content, where: row.where, coverage: attachment.coverage });
  }
  return { sources, manifest, attachmentsDigest };
}

function readObservation(observation: NaturalObservation, sources: Map<string | undefined, Source>, check: Report) {
  const items = new Map<string, { observation: NaturalObservation['items'][number]; where: string }>();
  const incomplete = new Set<string | undefined>();
  const seen = new Set<string>();
  for (const item of observation.items) {
    if (!object(item) || !text(item.id) || seen.has(item.id)) return;
    seen.add(item.id);
    const source = sources.get(item.attachment);
    if (!source || item.state === 'unobserved' || item.state === 'unreadable') {
      incomplete.add(item.attachment);
      continue;
    }
    const offset = item.offset;
    if (item.state !== undefined && item.state !== 'observed' ||
        !text(item.where) || !text(item.quote) || offset === undefined || !Number.isSafeInteger(offset) || offset < 0 ||
        source.content.slice(offset, offset + item.quote.length) !== item.quote ||
        !list(item.conditions) || !list(item.unresolved) || !Array.isArray(item.effects) ||
        ![...item.conditions, ...item.unresolved].every(fragment => item.quote!.includes(fragment)) ||
        !item.effects.every(effect => object(effect) && ['assertion', 'citation'].includes(effect.kind) &&
          text(effect.text) && item.quote!.includes(effect.text) &&
          (effect.order === undefined || Number.isSafeInteger(effect.order) && effect.order >= 0))) {
      check.review.push({ where: source.where, question: '在当前可读的原件重新定位观察' });
      incomplete.add(item.attachment);
      continue;
    }
    const line = source.content.slice(0, offset).split(/\r\n|\n|\r/).length;
    items.set(item.id, { observation: item, where: `${source.where} / 原文第 ${line} 行（字符位置 ${offset + 1}）` });
  }
  return { items, incomplete };
}

export function naturalReview(value: NonNullable<SuiteBinding['reviews']>[number]): value is NaturalReview {
  return value?.kind === 'natural';
}

export function observeNatural(actual: Actual, stage: Stage, record: BoundActual | undefined, binding: SuiteBinding | undefined,
    body: string | undefined, check: Report, fromHost: boolean) {
  const statements: Statement[] = [];
  const metadata: Pick<Registration, 'scope' | 'changes' | 'items'> = { scope: [], changes: [], items: [] };
  const places = new Map<string, string>();
  const differences = new Map<Report['changed'][number], string>();
  const outcome = { statements, metadata, places, differences, complete: false, assemblyDigest: undefined as string | undefined };
  const pending = (message: string) => {
    check.limited.push(message);
    check.review.push({ where: record?.where ?? 'actual', question: '从当前可读实物固定独立观察，再核对条款' });
    return outcome;
  };
  if (!record || record.purpose !== actual.purpose) return pending('原任务未核实实物阶段及实际用途');
  const view = sourcesFor(actual, record, body, fromHost);
  if (!view) return pending('实物附件未取得当前版本的可信回执');
  if (view.manifest.length) outcome.assemblyDigest = canonicalDigest([record.digest, view.attachmentsDigest]);
  const match = (review: NaturalReview) => review.stage === stage && review.revision === actual.revision &&
    review.digest === record.digest && review.attachmentsDigest === view.attachmentsDigest &&
    review.readerScope === binding?.readerScope && text(review.reviewer) && review.reviewer !== record.author;
  const reviews = binding?.reviews?.filter(naturalReview).filter(match) ?? [];
  if (!binding?.canReview || !text(record.author) || !reviews.length) {
    return pending('未取得同版实物和当前范围的独立观察');
  }
  const expectedSources = [...view.manifest.map(row => row.id), ...body === undefined ? [] : [undefined]];
  const covered = new Set<string | undefined>();
  const seenMetadata = new Map<string, { value: string; where: string }[]>();
  const merge = <T,>(kind: string, id: string, identity: unknown, value: T, where: string, rows: T[]) => {
    const audit = canonical([kind, id]);
    const key = canonical([kind, identity]);
    const serialized = canonical(value);
    const previous = seenMetadata.get(key) ?? [];
    if (previous.some(row => row.value === serialized)) return;
    if (previous.length) {
      const finding = { where, why: '实物不同位置的用途、改动或事项表达相反', before: previous[0]!.where, after: where };
      check.changed.push(finding);
      differences.set(finding, audit);
    }
    seenMetadata.set(key, [...previous, { value: serialized, where }]);
    places.set(audit, places.has(audit) ? `${places.get(audit)}；${where}` : where);
    rows.push(value);
  };
  let mappedReviews = 0;
  let complete = true;
  for (const { observation, correspondence } of reviews) {
    if (!object(observation) || !text(observation.revision) || !Array.isArray(observation.coverage) ||
        !Array.isArray(observation.items) || !correspondence || !Array.isArray(correspondence.rows) ||
        correspondence.observationRevision !== observation.revision ||
        correspondence.observationDigest !== canonicalDigest(observation)) continue;
    const located = readObservation(observation, view.sources, check);
    if (!located) continue;
    mappedReviews++;
    for (const id of expectedSources) {
      const rows = observation.coverage.filter(row => row?.attachment === id);
      if (!located.incomplete.has(id) && rows.length === 1 && rows[0]!.state === 'complete' &&
          view.sources.get(id)?.coverage === 'complete') covered.add(id);
    }
    const mapped = new Set<string>();
    const pendingItems = new Map<string, Set<number>>();
    const rules: { statement: Statement; item: string; effect: number }[] = [];
    for (const row of correspondence.rows) {
      if (!object(row)) { complete = false; continue; }
      const source = located.items.get(row.item);
      if (!source || !Number.isSafeInteger(row.effect) || source.observation.effects[row.effect]?.kind !== 'assertion' ||
          !text(row.reason) || !text(row.contrast)) { complete = false; continue; }
      const { where } = source;
      if (row.kind === 'rule' && text(row.ref) && text(row.use) && text(row.slot) &&
          Object.hasOwn(row, 'value') && Object.hasOwn(row, 'conditions') &&
          (row.modality === undefined || ['must', 'must_not', 'may'].includes(row.modality)) &&
          (row.disposition === undefined || ['use', 'exclude', 'covered', 'pending'].includes(row.disposition)) &&
          (row.premises === undefined || list(row.premises))) {
        rules.push({ item: row.item, effect: row.effect, statement: {
          id: text(row.formalId) ? row.formalId : row.item, where, use: row.use, ref: row.ref,
          purpose: actual.purpose, conditions: row.conditions, disposition: row.disposition ?? 'use',
          reason: row.reason, modality: row.modality, premises: row.premises,
          observedConditions: !!source.observation.conditions.length,
          results: [{ slot: row.slot, value: row.value, basis: [row.ref] }],
        } });
      } else if (row.kind === 'scope' && scopes([row.value])) {
        merge('scope', row.value.use, row.value.use, row.value, where, metadata.scope);
      } else if (row.kind === 'change' && changes([row.value])) {
        merge('change', row.value.item, [row.value.item, row.value.kind], row.value, where, metadata.changes);
      } else if (row.kind === 'issue' && isRegistration({ knowledge: { target: 'actual', snapshot: 'actual' },
        scope: [], changes: [], rules: [], items: [row.value] })) {
        merge('item', row.value.id, [row.value.id, row.value.scope], row.value, where, metadata.items);
      } else if (row.kind !== 'context') {
        complete = false;
        continue;
      }
      if (row.kind === 'rule' && row.disposition === 'pending' || row.kind === 'issue' && row.value.disposition === 'pending') {
        const effects = pendingItems.get(row.item) ?? new Set<number>();
        effects.add(row.effect);
        pendingItems.set(row.item, effects);
      }
      mapped.add(canonical([row.item, row.effect]));
    }
    for (const [id, { observation: item, where }] of located.items) {
      if (item.effects.some((effect, index) => effect.kind === 'assertion' && !mapped.has(canonical([id, index])))) {
        check.review.push({ where, question: '核对这段原文与当前用途和必核项的对应' });
        complete = false;
      }
      if (item.unresolved.length && !pendingItems.has(id)) {
        check.review.push({ where, question: '按原文保留未决事项或标明条款仍待决定' });
        complete = false;
      }
    }
    for (const { statement, item, effect } of rules) {
      const observed = located.items.get(item)!.observation;
      const pendingEffects = pendingItems.get(item);
      if (statement.disposition !== 'pending' && observed.unresolved.length &&
          (!pendingEffects || pendingEffects.has(effect))) {
        check.limited.push('实物中仍待决定的内容不能作为已采用结果');
        continue;
      }
      statements.push(statement);
    }
  }
  if (!mappedReviews) return pending('未取得与已固定原文观察相符的条款对应');
  complete &&= expectedSources.every(id => covered.has(id));
  if (!complete) check.limited.push('实物、附件或原文观察仍有未核范围');
  outcome.complete = complete;
  return outcome;
}
