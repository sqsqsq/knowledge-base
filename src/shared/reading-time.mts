const knowledgeTime = /^(\d{4}-\d{2}-\d{2})(?:T(?:[01]\d|2[0-3]):\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

export const knownAtFormat = 'knownAt 使用 YYYY-MM-DD，或带 Z / 数字时区偏移的 ISO 时刻';
export const eventDateFormat = 'eventAt 使用业务当地日期 YYYY-MM-DD';

export function validKnownAt(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 4096) return false;
  const day = knowledgeTime.exec(value)?.[1];
  return !!day && Number.isFinite(Date.parse(value)) && new Date(day).toISOString().slice(0, 10) === day;
}

export function compareKnownAt(left: { knownAt: string }, right: { knownAt: string }) {
  return Date.parse(left.knownAt) - Date.parse(right.knownAt);
}
