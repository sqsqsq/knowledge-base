import type { Document } from './inventory.mjs';

const fields = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim());

export function markdown(doc: Document) {
  const lines = doc.text.split(/\r?\n/);
  let heading = '';
  let status = 'unknown';
  const headings: string[] = [];
  let table: string[] | undefined;
  let fenced = false;
  let paragraph: string[] = [];
  function clause(start: number, end: number, text: string, cells?: Record<string, string>) {
    const at = { line: start, end, column: 1 };
    const location = /^(?:现行|已生效)?条款\s*\d+/.exec(text.trim())?.[0] ?? heading + ' ' + start;
    const proposal = /^(?:状态为\s*)?(?:讨论稿|草案|提案|建议|拟于|拟议|未生效|待批准|征求意见)|^.{0,8}拟讨论/;
    const current = /^(?:现行条款\s*\d+|已生效条款)/.test(text.trim());
    const snippets = cells ? Object.values(cells) : [text.trim().replace(/^(?:[-*+]|\d+\.)\s+/, '')];
    const marker = snippets.some(value => proposal.test(value)) ? 'proposal' : current
      ? status === 'proposal' ? 'unknown' : 'current' : status;
    doc.row('exit', at, {
      entry: heading || doc.path, clause: location, heading, returns: text, did: [], status: marker,
      negations: text.match(/(?:不|未|无|禁止|不得)[^，。；\n]*/g) ?? [],
      exceptions: text.match(/(?:除|仅|例外|但是|若|(?<![应适])当(?!前|班|日|事人))[^，。；\n]*/g) ?? [],
      table: cells,
    });
    doc.fact(at, heading || doc.path, 'clause', text, []);
  }

  function flush(end: number) {
    if (paragraph.length) clause(end - paragraph.length + 1, end, paragraph.join('\n'));
    paragraph = [];
  }

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const at = { line: index + 1, end: index + 1, column: 1 };
    if (/^\s*(?:\x60{3,}|~{3,})/.test(line)) {
      flush(index);
      if (!fenced) doc.gap(at, '代码块未作为制度条款解析');
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const title = /^(#{1,6})\s+(.+)$/.exec(line);
    if (title || !line.trim()) {
      flush(index);
      table = undefined;
      if (title) {
        heading = title[2]!;
        const level = title[1]!.length;
        headings.length = level - 1;
        const parent = headings.at(-1) ?? 'unknown';
        status = /提案|讨论|草案|建议|未生效|征求意见/.test(heading) ? 'proposal'
          : /^现行(?:制度|办法|规定|条款)$/.test(heading) ? parent === 'proposal' ? 'unknown' : 'current' : parent;
        headings.push(status);
        doc.row('entry', at, { name: heading, entry: heading, how: '章节' });
      }
      continue;
    }
    if (line.includes('|') && /^\s*\|?\s*:?-{3,}/.test(lines[index + 1] ?? '')) {
      flush(index);
      table = fields(line);
      index++;
      continue;
    }
    if (table && line.includes('|')) {
      const values = fields(line);
      if (values.length !== table.length || new Set(table).size !== table.length) {
        doc.gap(at, '表头或列数不一致');
      } else {
        clause(index + 1, index + 1, line, Object.fromEntries(table.map((col, i) => [col, values[i]!])));
      }
      continue;
    }
    if (line.includes('|')) doc.gap(at, '表格缺少可核表头');
    if (/^\s*(?:[-*+]|\d+\.)\s+/.test(line)) flush(index);
    paragraph.push(line);
  }
  flush(lines.length);
}
