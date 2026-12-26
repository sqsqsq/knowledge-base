import { blobs, tree } from './git.mjs';
import { parsePage } from '../adapters/records/read/codec.mjs';
import type { Page } from '../knowledge/records.mjs';
import { Problem } from './values.mjs';

type Target = { root?: string; commit?: string };

export function loadPages(target: Target) {
  if (!target.root || !target.commit) return [];
  const files = tree(target.root, target.commit).filter(item => /\.md$/i.test(item.path));
  if (files.some(item => item.path.startsWith('kb/') && (!item.regular || item.size > 2 * 1024 * 1024))) {
    throw new Problem('unavailable', '知识记录超限或类型不受支持');
  }
  const bodies = blobs(target.root, files.filter(item => item.regular && item.size <= 2 * 1024 * 1024));
  if (files.some(item => item.path.startsWith('kb/') && !bodies.has(item.path))) {
    throw new Problem('unavailable', '缺少知识对象');
  }
  return parsePages(bodies);
}

export function parsePages(bodies: Map<string, Buffer>) {
  const pages: Page[] = [];
  for (const [path, bytes] of bodies) {
    const page = parsePage(path, new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!page) continue;
    if (pages.some(existing => existing.record.id === page.record.id)) {
      throw new Problem('stale_input', '知识身份重复 ' + page.record.id);
    }
    pages.push(page);
  }
  return pages;
}
