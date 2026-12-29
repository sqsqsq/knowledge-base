import { loadPages } from '../access/pages.mjs';
import { findMember } from '../knowledge/domain/check.mjs';
import { parseStatement, statementFolder, statementId, type Member, type Statement } from '../knowledge/domain/statement.mjs';
import type { RecordPage } from '../knowledge/records.mjs';
import { ancestor, blobs, hasCommit, tree } from './records/read/git.mjs';

type Target = { root?: string; commit?: string };
export type DomainFiles = { statements: Statement[]; texts: Map<string, string>; problems: { path: string; reason: string }[] };
const limit = 64 * 1024;
export const statementPath = (id: string) => statementFolder + '/' + id + '.json';
export const statementText = (statement: Statement) => JSON.stringify(statement, null, 2) + '\n';

/** Every statement K holds at one revision. A file that is not understood is named, and never read as an answer. */
export function loadStatements({ root, commit }: Target): DomainFiles {
  const result: DomainFiles = { statements: [], texts: new Map(), problems: [] };
  if (!root || !commit) return result;
  const files = tree(root, commit).filter(file => file.path.startsWith(statementFolder + '/'));
  const usable = files.filter(file => file.regular && file.size <= limit && statementId(file.path.slice(statementFolder.length + 1, -5)) && file.path.endsWith('.json'));
  const bodies = blobs(root, usable);
  for (const { path } of files) {
    const no = (reason: string) => result.problems.push({ path, reason });
    const bytes = bodies.get(path);
    if (!bytes) { no('不是可读取的声明文件'); continue; }
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      const { statement, problem } = parseStatement(JSON.parse(text));
      if (!statement) no(problem!);
      else if (statementPath(statement.id) !== path) no('文件名与声明编号不一致');
      else { result.statements.push(statement); result.texts.set(statement.id, text); }
    } catch { no('不是可读取的 UTF-8 JSON'); }
  }
  return result;
}

/** Opens a formal member as an earlier revision of the same line of K held it. */
export function formalHistory({ root, commit }: Target) {
  const revisions = new Map<string, Map<string, RecordPage> | undefined>();
  return (ref: string): Member | undefined => {
    const [, revision = '', id = '', rev] = /^([a-f0-9]{40}|[a-f0-9]{64})\/([^@]+?)(?:@(\d+))?$/.exec(ref) ?? [];
    if (!root || !commit || !revision) return;
    if (!revisions.has(revision)) revisions.set(revision, hasCommit(root, revision) && ancestor(root, revision, commit) ?
      new Map(loadPages({ root, commit: revision }).map(({ record }) => [record.id, record])) : undefined);
    const pages = revisions.get(revision);
    const found = pages && findMember(pages, id);
    return found && (rev === undefined || (found.content as { rev?: number }).rev === Number(rev)) ? found : undefined;
  };
}
