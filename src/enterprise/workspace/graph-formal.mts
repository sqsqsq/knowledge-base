import { blobs, ancestor } from '../../adapters/records/read/git.mjs';
import { publicationTree } from '../../adapters/records/publication-source.mjs';
import { parsePage } from '../../adapters/records/read/codec.mjs';
import type { Manifest } from '../../ports/legacy-reading.mjs';
import type { FormalMember } from '../../ports/projection.mjs';
import { contents } from '../../publication/plan.mjs';
import { Problem } from '../../shared/values.mjs';

const unavailable = () => new Problem('stale_input', '指定正式修订中的知识成员无法核对');

export function formalGraphMembers(root: string, head: string, namespace: string, view: Manifest) {
  const records = new Map<string, FormalMember>();
  for (const [revision, pages] of Map.groupBy(contents(view), page => page.version)) {
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(revision) || !ancestor(root, revision, head)) throw unavailable();
    const stamps = new Map(pages.map(page => [page.input?.path, page]));
    if (stamps.has(undefined) || stamps.size !== pages.length) throw unavailable();
    const paths = [...stamps.keys()] as string[];
    for (let offset = 0; offset < paths.length; offset += 32) {
      const section = paths.slice(offset, offset + 32);
      const files = [...publicationTree(root, revision, section)];
      if (files.length !== section.length) throw unavailable();
      const bodies = blobs(root, files);
      for (const file of files) {
        const stamp = stamps.get(file.path);
        const bytes = bodies.get(file.path);
        if (!stamp || stamp.input?.blob !== file.object || !bytes) throw unavailable();
        const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        const row = parsePage(file.path, content);
        if (!row || row.record.id !== stamp.object || records.has(stamp.object)) throw unavailable();
        records.set(stamp.object, {
          record: row.record, content, body: row.body ?? '', visible: true,
          origin: { namespace, revision, path: file.path, blob: file.object },
        });
      }
    }
  }
  return (id: string) => records.get(id);
}
