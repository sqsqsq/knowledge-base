import { validateTrialQuestions } from './try-read.mjs';
import { validateReviewOutput } from '../app/production/review-output.mjs';
import type { UseCheckNote, UseCheckPage, UseCheckRequest, UseCheckSelection, UseCheckTarget } from '../ports/use-check.mjs';
import { Problem } from '../shared/values.mjs';
import { validProbeSelection } from './workspace-request.mjs';

function bad(): never {
  throw new Problem('invalid_arguments', '使用复核请求格式无效');
}

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, limit = 4096): value is string =>
  typeof value === 'string' && !!value.trim() && value.length <= limit;
const only = (value: object, keys: string[]) => Object.keys(value).every(key => keys.includes(key));
const refs = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length <= 16 && value.every(item => text(item)) && new Set(value).size === value.length;

function target(value: unknown): value is UseCheckTarget | undefined {
  return value === undefined || object(value) && (
    value.kind === 'candidate' && only(value, ['kind']) ||
    value.kind === 'prepared' && only(value, ['kind', 'key']) && text(value.key, 128)
  );
}

function notes(value: unknown): value is UseCheckNote[] {
  return Array.isArray(value) && value.length <= 16 && value.every(note => object(note) &&
    only(note, ['id', 'judgment', 'reason', 'refs']) && text(note.id, 128) && text(note.reason) && refs(note.refs) &&
    ['keep', 'challenge', 'defer'].includes(note.judgment as string)) &&
    new Set(value.map(note => note.id)).size === value.length;
}

export type UseCheckCall =
  | { mode: 'run'; request?: UseCheckRequest }
  | { mode: 'page'; page: UseCheckPage; selector?: UseCheckSelection };

export function parseUseCheck(input: unknown, requestFile: string | undefined, page?: UseCheckPage): UseCheckCall {
  if (page) {
    validateReviewOutput(page);
    if (!/^\/items(?:\/(?:0|[1-9]\d{0,11}))?$/.test(page.section)) bad();
  }
  if (requestFile === undefined) {
    if (input !== undefined && input !== '') bad();
    return page ? { mode: 'page', page } : { mode: 'run' };
  }
  if (requestFile !== '-') bad();
  let value = input;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { bad(); }
  }
  if (!object(value) || !text(value.at, 128) || !target(value.subject)) bad();
  if (page) {
    if (!only(value, ['at', 'subject'])) bad();
    return { mode: 'page', page, selector: value as UseCheckSelection };
  }
  if (!text(value.requestId, 128) ||
      !only(value, ['requestId', 'at', 'subject', 'questions', 'sources', 'uses', 'notes', 'cursor', 'probe'])) bad();
  if (value.cursor !== undefined && (!text(value.cursor) || !only(value, ['requestId', 'at', 'subject', 'cursor']))) bad();
  if (value.probe !== undefined && (!Array.isArray(value.sources) || value.sources.length !== 1 ||
      !validProbeSelection(value.sources[0], value.probe))) bad();
  if (value.questions !== undefined && !validateTrialQuestions(value.questions) ||
      value.sources !== undefined && !refs(value.sources) || value.uses !== undefined && !refs(value.uses) ||
      value.notes !== undefined && !notes(value.notes)) bad();
  return { mode: 'run', request: value as UseCheckRequest };
}
