import type { Input, Ports } from '../../ports/workspace.mjs';
import type { Parsed } from '../../app/production/io.mjs';
import type { Program, Span, Statement } from '../../knowledge/reconstruction/model.mjs';
import { excerpt } from '../../knowledge/reconstruction/evidence.mjs';
import { javascript, python } from './analyze.mjs';

function privateProgram(raw: Program, input: Input) {
  const program = structuredClone(raw);
  if (!program || !Array.isArray(program.gaps) || !Array.isArray(program.procedures) ||
      !program.gaps.length && !program.procedures.length) throw new Error('Missing parser coverage');
  const lines = input.text.split(/\r?\n/);
  function span(value: Span) {
    if (!Number.isSafeInteger(value.column) || value.column < 1 || value.column > (lines[value.line - 1]?.length ?? -1) + 1) throw new Error('Invalid source span');
    excerpt(input.text, value.line + '-' + value.end);
  }
  function statements(list: Statement[]) {
    if (!Array.isArray(list)) throw new Error('Invalid procedure');
    for (const statement of list) {
      span(statement);
      if (statement.yes !== undefined) statements(statement.yes);
      if (statement.no !== undefined) statements(statement.no);
    }
  }
  for (const gap of program.gaps) span(gap);
  for (const procedure of program.procedures) {
    span(procedure);
    statements(procedure.body);
  }
  return program;
}

export function parseBatch(inputs: Input[], facts?: Ports['facts']) {
  const selected = new Map<string, Parsed>();
  const pending: Input[] = [];
  for (const input of inputs) {
    let adapted: Program | undefined;
    try {
      const result = facts?.({ ...input });
      if (result !== undefined) adapted = privateProgram(result, input);
    } catch {
      selected.set(input.path, { invalidAdapter: true });
    }
    if (adapted) {
      selected.set(input.path, { format: 'code', program: adapted });
      continue;
    }
    const prior = selected.get(input.path);
    if (/\.(md|markdown)$/i.test(input.path)) {
      selected.set(input.path, { ...prior, format: 'markdown' });
    } else if (/\.(js|mjs|cjs|ts)$/i.test(input.path)) {
      try {
        const program = javascript(input.path, input.text);
        selected.set(input.path, { ...prior, format: 'code', program });
      } catch {
        selected.set(input.path, { ...prior, gap: '未能解析文件，请回查原文' });
      }
    } else if (/\.py$/i.test(input.path)) pending.push(input);
    else selected.set(input.path, { ...prior, gap: '格式未支持，可按路径另查' });
  }
  function parsePython(batch: Input[]) {
    let programs: Program[];
    try {
      programs = python(batch.map(input => input.text));
      if (programs.length !== batch.length) throw new Error('Incomplete Python batch');
    } catch {
      if (batch.length > 1) {
        const middle = Math.floor(batch.length / 2);
        parsePython(batch.slice(0, middle));
        parsePython(batch.slice(middle));
        return;
      }
      programs = [];
    }
    for (const [index, input] of batch.entries()) {
      const program = programs[index];
      const prior = selected.get(input.path);
      selected.set(input.path, program ? { ...prior, format: 'code', program } :
        { ...prior, gap: 'Python AST 未能解析，请核对运行环境' });
    }
  }
  if (pending.length) parsePython(pending);
  return selected;
}
