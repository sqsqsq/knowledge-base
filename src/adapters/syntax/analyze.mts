import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type ts from 'typescript';

import type { Span, Expression, Statement, Program } from '../../knowledge/reconstruction/model.mjs';
export type { Span, Expression, Statement, Procedure, Program } from '../../knowledge/reconstruction/model.mjs';

export function javascript(path: string, text: string): Program {
  const compiler: typeof ts = createRequire(import.meta.url)('../../vendor/typescript.cjs');
  const file = compiler.createSourceFile(path, text, compiler.ScriptTarget.Latest, true,
    path.endsWith('.ts') ? compiler.ScriptKind.TS : compiler.ScriptKind.JS);
  const program: Program = { procedures: [], gaps: [] };
  function span(node: ts.Node): Span {
    const start = file.getLineAndCharacterOfPosition(node.getStart(file));
    return { line: start.line + 1, column: start.character + 1,
      end: file.getLineAndCharacterOfPosition(node.getEnd()).line + 1 };
  }
  function expr(node: ts.Expression): Expression {
    const text = node.getText(file);
    if (compiler.isAwaitExpression(node) || compiler.isParenthesizedExpression(node)) return expr(node.expression);
    if (compiler.isIdentifier(node)) return { kind: 'name', text };
    if (compiler.isStringLiteralLike(node) || compiler.isNumericLiteral(node)) {
      const scalar = compiler.isStringLiteralLike(node) ? node.text : Number(node.text);
      return { kind: 'literal', text, value: node.text, scalar: typeof scalar === 'string' || Number.isFinite(scalar) ? scalar : undefined };
    }
    if ([compiler.SyntaxKind.TrueKeyword, compiler.SyntaxKind.FalseKeyword, compiler.SyntaxKind.NullKeyword].includes(node.kind)) {
      return { kind: 'literal', text, value: text, scalar: text === 'null' ? null : text === 'true' };
    }
    if (compiler.isPropertyAccessExpression(node)) {
      return { kind: 'member', text, value: node.name.text, parts: [expr(node.expression)] };
    }
    if (compiler.isElementAccessExpression(node)) {
      return { kind: 'index', text, parts: [expr(node.expression), expr(node.argumentExpression)] };
    }
    if (compiler.isBinaryExpression(node)) {
      return { kind: 'binary', text, op: node.operatorToken.getText(file), parts: [expr(node.left), expr(node.right)] };
    }
    if (compiler.isCallExpression(node)) {
      return { kind: 'call', text, parts: [expr(node.expression), ...node.arguments.map(expr)] };
    }
    if (compiler.isObjectLiteralExpression(node)) {
      const fields: Record<string, Expression> = Object.create(null);
      for (const field of node.properties) {
        if (compiler.isPropertyAssignment(field) && !compiler.isComputedPropertyName(field.name)) {
          fields[field.name.getText(file).replace(/^['"]|['"]$/g, '')] = expr(field.initializer);
        } else if (compiler.isShorthandPropertyAssignment(field)) {
          fields[field.name.text] = expr(field.name);
        } else {
          program.gaps.push({ ...span(field), why: '动态字段未解析' });
        }
      }
      return { kind: 'object', text, fields };
    }
    return { kind: 'unknown', text };
  }
  function block(node: ts.Statement): Statement[] {
    return compiler.isBlock(node) ? node.statements.flatMap(statement) : statement(node);
  }
  function statement(node: ts.Statement): Statement[] {
    const row = { ...span(node), text: node.getText(file) };
    if (compiler.isIfStatement(node)) {
      return [{ ...row, kind: 'if', value: expr(node.expression),
        yes: block(node.thenStatement), no: node.elseStatement ? block(node.elseStatement) : [] }];
    }
    if (compiler.isReturnStatement(node) || compiler.isThrowStatement(node)) {
      return [{ ...row, kind: compiler.isReturnStatement(node) ? 'return' : 'raise',
        value: node.expression && expr(node.expression) }];
    }
    if (compiler.isVariableStatement(node)) {
      return node.declarationList.declarations.map(declaration => ({
        ...span(declaration), text: declaration.getText(file), kind: 'assign',
        target: compiler.isIdentifier(declaration.name) ? expr(declaration.name) : undefined,
        value: declaration.initializer && expr(declaration.initializer),
      }));
    }
    if (compiler.isExpressionStatement(node)) {
      const value = expr(node.expression);
      if (value.op === '=') return [{ ...row, kind: 'assign', target: value.parts?.[0], value: value.parts?.[1] }];
      return [{ ...row, kind: 'expression', value }];
    }
    return [{ ...row, kind: 'unknown' }];
  }
  for (const node of file.statements) {
    if (compiler.isFunctionDeclaration(node) && node.name && node.body) {
      program.procedures.push({ ...span(node), name: node.name.text,
        params: node.parameters.map(param => param.name.getText(file)), body: block(node.body) });
    } else if (compiler.isVariableStatement(node)) {
      for (const declaration of node.declarationList.declarations) {
        const fn = declaration.initializer;
        if (fn && (compiler.isArrowFunction(fn) || compiler.isFunctionExpression(fn))) {
          const body = compiler.isBlock(fn.body) ? block(fn.body)
            : [{ ...span(fn.body), kind: 'return', text: fn.body.getText(file), value: expr(fn.body) }];
          program.procedures.push({ ...span(declaration), name: declaration.name.getText(file),
            params: fn.parameters.map(param => param.name.getText(file)), body });
        } else program.gaps.push({ ...span(declaration), why: '顶层声明未解析' });
      }
    } else if (!compiler.isImportDeclaration(node)) {
      program.gaps.push({ ...span(node), why: '顶层语句未解析' });
    }
  }
  const diagnostics = (file as ts.SourceFile & { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics;
  for (const issue of diagnostics) {
    const where = file.getLineAndCharacterOfPosition(issue.start ?? 0);
    program.gaps.push({ line: where.line + 1, end: where.line + 1, column: where.character + 1,
      why: '语法错误 TS' + issue.code });
  }
  return program;
}

export function python(files: string[]): Program[] {
  const executable = process.env.KB_PYTHON_EXE ?? (process.env.Path ?? '').split(delimiter).filter(folder => isAbsolute(folder))
    .map(folder => join(folder, 'python.exe')).find(path => statSync(path, { throwIfNoEntry: false })?.isFile());
  if (!executable || !isAbsolute(executable)) throw new Error('Python unavailable');
  const helper = fileURLToPath(new URL('../syntax.py', import.meta.url));
  const run = spawnSync(executable, ['-I', '-S', '-B', helper], {
    cwd: fileURLToPath(new URL('.', import.meta.url)), input: JSON.stringify(files),
    encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 30_000,
  });
  if (run.status !== 0) throw new Error('Python AST failed');
  return JSON.parse(run.stdout) as Program[];
}
