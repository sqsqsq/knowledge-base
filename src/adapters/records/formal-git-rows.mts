export const isFormalMarkdown = (path: string) => /\.md$/i.test(path);

export function treeRow(row: string) {
  const value = /^(\d+) (\w+) ([0-9a-f]+) +([0-9-]+)\t([\s\S]+)$/.exec(row);
  if (!value) throw new Error('Invalid Git tree member');
  const regular = ['100644', '100755'].includes(value[1]!) && value[2] === 'blob';
  const size = regular ? Number(value[4]) : 0;
  if (!Number.isSafeInteger(size) || size < 0) throw new Error('Invalid Git object size');
  return { path: value[5]!, size, object: value[3]!, regular };
}

export function diffMode(row: string) {
  const match = /^:[0-7]+ [0-7]+ ([0-9a-f]+) ([0-9a-f]+) ([ADMT])$/.exec(row);
  if (!match) throw new Error('Invalid formal tree difference');
  return { before: /^0+$/.test(match[1]!) ? null : match[1]!,
    after: /^0+$/.test(match[2]!) ? null : match[2]! };
}
