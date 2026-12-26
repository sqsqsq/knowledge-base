import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { Page, RecordPage } from '../../../knowledge/records.mjs';
import { recordBody } from '../../../knowledge/projection/pages.mjs';
import { runtimeKit } from '../../../shared/resources.mjs';
import { canonical, Problem } from '../../../shared/values.mjs';

const yaml: typeof import('yaml') = createRequire(import.meta.url)(join(runtimeKit(import.meta.url), 'vendor/yaml/dist/index.js'));

const nonempty = (value: unknown) => typeof value === 'string' && value.trim() !== '';
const list = (value: unknown) => Array.isArray(value) && value.every(nonempty);

export function parsePage(path: string, text: string): Page | undefined {
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!header) {
    if (path.startsWith('kb/')) throw new Problem('unavailable', '知识记录缺少元数据');
    return undefined;
  }
  const parsed = yaml.parseDocument(header[1]!, {
    schema: 'core', strict: true, uniqueKeys: true, merge: false, customTags: [],
  });
  if (parsed.errors.length || parsed.warnings.length) throw new Problem('unavailable', '知识元数据无法核对');
  const record = parsed.toJS({ maxAliasCount: 0 }) as RecordPage;
  if (!record || !record.id || !record.type) {
    if (path.startsWith('kb/')) throw new Problem('unavailable', '知识记录缺少身份');
    return undefined;
  }
  record.evidence ??= [];
  if (!/^[\p{L}\p{N}_.-]+$/u.test(record.id) || !nonempty(record.name) || !nonempty(record.type) ||
      !list(record.evidence) || ['links', 'claims', 'fields', 'states'].some(name => {
        const data = (record as unknown as Record<string, unknown>)[name];
        return data !== undefined && (!Array.isArray(data) || data.some(value => !value || !nonempty(value.id)));
      })) throw new Problem('unavailable', '知识记录结构无效');
  return { path, record, text, body: text.slice(header[0].length) };
}

export function renderRecord(record: RecordPage, previous?: Page) {
  const yamlText = yaml.stringify(record, { schema: 'core', lineWidth: 0, aliasDuplicateObjects: false, sortMapEntries: true });
  const oldBody = previous?.body;
  const retain = previous && oldBody?.trim() && oldBody.trim() !== recordBody(previous.record).trim();
  const result = '---\n' + yamlText + '---\n' + (retain ? oldBody : '\n' + recordBody(record));
  if (canonical(parsePage('kb/' + record.id + '.md', result)?.record) !== canonical(record)) {
    throw new Problem('unavailable', '知识记录往返核对失败');
  }
  return result;
}
