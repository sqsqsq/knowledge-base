import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type ts from 'typescript';

import type { Span, Expression, Statement, Program } from '../../knowledge/reconstruction/model.mjs';
export type { Span, Expression, Statement, Procedure, Program } from '../../knowledge/reconstruction/model.mjs';

const expressionLength = 2048;
const analysisLimit = Symbol('JavaScript file exceeded its analysis budget');
const analysisBudget = 1024 * 1024;
const declarationBudget = 16 * 1024;

export function javascript(path: string, text: string): Program {
  const compiler: typeof ts = createRequire(import.meta.url)('../../vendor/typescript.cjs');
  const file = compiler.createSourceFile(path, text, compiler.ScriptTarget.Latest, true,
    /\.ts$/i.test(path) ? compiler.ScriptKind.TS : compiler.ScriptKind.JS);
  const program: Program = { procedures: [], gaps: [] };
  const diagnostics = (file as ts.SourceFile & { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics;
  if (diagnostics.length) {
    for (const issue of diagnostics.slice(0, 32)) {
      const where = file.getLineAndCharacterOfPosition(issue.start ?? 0);
      program.gaps.push({ line: where.line + 1, end: where.line + 1, column: where.character + 1,
        why: '语法错误 TS' + issue.code });
    }
    return program;
  }

  let size = 0;
  let visited = 0;
  let declarationSize = 0;
  function account(length: number) {
    size += length;
    if (size > analysisBudget) throw analysisLimit;
  }

  function span(node: ts.Node): Span {
    const start = file.getLineAndCharacterOfPosition(node.getStart(file));
    return { line: start.line + 1, column: start.character + 1,
      end: file.getLineAndCharacterOfPosition(Math.max(node.getStart(file), node.getEnd() - 1)).line + 1 };
  }
  function source(node: ts.Node) {
    const start = node.getStart(file);
    const length = node.getEnd() - start;
    account(Math.min(length, expressionLength));
    return length <= expressionLength ? text.slice(start, node.getEnd()) : undefined;
  }
  function expr(node: ts.Expression): Expression {
    if (compiler.isAwaitExpression(node) || compiler.isParenthesizedExpression(node) ||
        compiler.isAsExpression(node) || compiler.isNonNullExpression(node) ||
        compiler.isSatisfiesExpression(node) || compiler.isTypeAssertionExpression(node)) return expr(node.expression);
    if (compiler.isArrowFunction(node) || compiler.isFunctionExpression(node) || compiler.isClassExpression(node)) {
      return { kind: 'function', text: '函数或类声明' };
    }
    const text = source(node);
    if (text === undefined) return { kind: 'unknown', text: '表达式超过分析长度' };
    if (compiler.isIdentifier(node) || node.kind === compiler.SyntaxKind.ThisKeyword || node.kind === compiler.SyntaxKind.SuperKeyword) {
      return { kind: 'name', text };
    }
    if (compiler.isStringLiteralLike(node) || compiler.isNumericLiteral(node)) {
      const scalar = compiler.isStringLiteralLike(node) ? node.text : Number(node.text);
      return { kind: 'literal', text, value: node.text, scalar: typeof scalar === 'string' || Number.isFinite(scalar) ? scalar : undefined };
    }
    if ([compiler.SyntaxKind.TrueKeyword, compiler.SyntaxKind.FalseKeyword, compiler.SyntaxKind.NullKeyword].includes(node.kind)) {
      return { kind: 'literal', text, value: text, scalar: text === 'null' ? null : text === 'true' };
    }
    if (compiler.isPropertyAccessExpression(node)) {
      return { kind: 'member', text, value: node.name.text, parts: [expr(node.expression)], at: span(node) };
    }
    if (compiler.isElementAccessExpression(node)) {
      return { kind: 'index', text, parts: [expr(node.expression), expr(node.argumentExpression)], at: span(node) };
    }
    if (compiler.isBinaryExpression(node)) {
      return { kind: 'binary', text, op: node.operatorToken.getText(file), parts: [expr(node.left), expr(node.right)] };
    }
    if (compiler.isConditionalExpression(node)) {
      return { kind: 'conditional', text, parts: [expr(node.condition), expr(node.whenTrue), expr(node.whenFalse)] };
    }
    if (compiler.isArrayLiteralExpression(node)) {
      return { kind: 'collection', text, parts: node.elements.map(expr) };
    }
    if (compiler.isCallExpression(node) || compiler.isNewExpression(node)) {
      return { kind: 'call', text, op: compiler.isNewExpression(node) ? 'new'
        : node.flags & compiler.NodeFlags.OptionalChain ? 'optional' : undefined,
        parts: [expr(node.expression), ...node.arguments?.map(expr) ?? []], at: span(node) };
    }
    if (compiler.isObjectLiteralExpression(node)) {
      const fields: Record<string, Expression> = Object.create(null);
      const extra: Expression[] = [];
      for (const field of node.properties) {
        if (compiler.isPropertyAssignment(field) && !compiler.isComputedPropertyName(field.name)) {
          fields[field.name.getText(file).replace(/^['"]|['"]$/g, '')] = expr(field.initializer);
        } else if (compiler.isShorthandPropertyAssignment(field)) {
          fields[field.name.text] = expr(field.name);
        } else if (compiler.isMethodDeclaration(field) || compiler.isGetAccessorDeclaration(field) ||
                   compiler.isSetAccessorDeclaration(field)) {
          continue;
        } else if (compiler.isSpreadAssignment(field)) {
          extra.push(expr(field.expression));
        } else if (compiler.isPropertyAssignment(field)) {
          extra.push(expr(field.initializer));
        }
      }
      return extra.length ? { kind: 'unknown', text, parts: [...Object.values(fields), ...extra] }
        : { kind: 'object', text, fields };
    }
    if (compiler.isPrefixUnaryExpression(node) || compiler.isPostfixUnaryExpression(node)) {
      if (node.operator === compiler.SyntaxKind.ExclamationToken) return { kind: 'boolean', op: 'not', text, parts: [expr(node.operand)] };
      return { kind: 'unknown', text, parts: [expr(node.operand)] };
    }
    const parts: Expression[] = [];
    compiler.forEachChild(node, child => { if (compiler.isExpression(child)) parts.push(expr(child)); });
    return { kind: 'unknown', text, parts };
  }

  function block(node: ts.Statement): Statement[] {
    return compiler.isBlock(node) ? node.statements.flatMap(statement) : statement(node);
  }
  function declaration(node: ts.VariableDeclaration): Statement {
    return { ...span(node), text: source(node) ?? '声明超过分析长度', kind: 'assign',
      target: compiler.isIdentifier(node.name) ? expr(node.name) : undefined,
      value: node.initializer && expr(node.initializer) };
  }
  function statement(node: ts.Statement): Statement[] {
    const row = { ...span(node), text: source(node) ?? '语句超过分析长度' };
    if (compiler.isIfStatement(node)) {
      return [{ ...row, kind: 'if', value: expr(node.expression),
        yes: block(node.thenStatement), no: node.elseStatement ? block(node.elseStatement) : [] }];
    }
    if (compiler.isReturnStatement(node) || compiler.isThrowStatement(node)) {
      return [{ ...row, kind: compiler.isReturnStatement(node) ? 'return' : 'raise',
        value: node.expression && expr(node.expression) }];
    }
    if (compiler.isContinueStatement(node) || compiler.isBreakStatement(node)) {
      return [{ ...row, kind: compiler.isContinueStatement(node) ? 'continue' : 'break' }];
    }
    if (compiler.isTryStatement(node)) {
      return [{ ...row, kind: 'region',
        catches: node.catchClause && [span(node.catchClause)],
        regions: [block(node.tryBlock), ...(node.catchClause ? [block(node.catchClause.block)] : []),
          ...(node.finallyBlock ? [block(node.finallyBlock)] : [])] }];
    }
    if (compiler.isForStatement(node) || compiler.isWhileStatement(node) || compiler.isDoStatement(node) ||
        compiler.isForOfStatement(node) || compiler.isForInStatement(node)) {
      const enumerates = compiler.isForOfStatement(node) || compiler.isForInStatement(node);
      const condition = compiler.isForStatement(node) ? node.condition : node.expression;
      const iteration = (value: ts.Expression): Statement => ({ ...span(value), kind: 'expression',
        text: source(value) ?? '表达式超过分析长度', value: expr(value) });
      const preamble = (initializer: ts.ForInitializer): Statement[] => compiler.isVariableDeclarationList(initializer)
        ? initializer.declarations.map(declaration) : [iteration(initializer)];
      const loop: Statement = { ...row, kind: enumerates ? 'iterate' : compiler.isDoStatement(node) ? 'post-test' : 'loop',
        value: condition && expr(condition), yes: block(node.statement),
        regions: compiler.isForStatement(node) && node.incrementor ? [[iteration(node.incrementor)]] : undefined };
      if (enumerates) {
        const target = node.initializer;
        loop.target = compiler.isVariableDeclarationList(target) ? declaration(target.declarations[0]!).target : expr(target);
      }
      return compiler.isForStatement(node) && node.initializer ? [...preamble(node.initializer), loop] : [loop];
    }
    if (compiler.isBlock(node)) return block(node);
    if (compiler.isVariableStatement(node)) return node.declarationList.declarations.map(declaration);
    if (compiler.isExpressionStatement(node)) {
      const value = expr(node.expression);
      if (value.op === '=') return [{ ...row, kind: 'assign', target: value.parts?.[0], value: value.parts?.[1] }];
      if (compiler.isBinaryExpression(node.expression) &&
          node.expression.operatorToken.kind >= compiler.SyntaxKind.FirstCompoundAssignment &&
          node.expression.operatorToken.kind <= compiler.SyntaxKind.LastCompoundAssignment) {
        return [{ ...row, kind: 'assign', target: value.parts?.[0], value: { ...value, kind: 'unknown' } }];
      }
      if ((compiler.isPrefixUnaryExpression(node.expression) || compiler.isPostfixUnaryExpression(node.expression)) &&
          (node.expression.operator === compiler.SyntaxKind.PlusPlusToken || node.expression.operator === compiler.SyntaxKind.MinusMinusToken)) {
        return [{ ...row, kind: 'assign', target: value.parts?.[0], value }];
      }
      return [{ ...row, kind: 'expression', value }];
    }
    if (compiler.isFunctionDeclaration(node) || compiler.isClassDeclaration(node) || compiler.isEmptyStatement(node) ||
        compiler.isInterfaceDeclaration(node) || compiler.isTypeAliasDeclaration(node)) return [{ ...row, kind: 'empty' }];
    return [{ ...row, kind: 'unknown' }];
  }

  function parameterDefaults(node: ts.ParameterDeclaration | ts.BindingElement, affects: string) {
    const value = node.initializer;
    if (value && !compiler.isLiteralExpression(value) &&
        ![compiler.SyntaxKind.TrueKeyword, compiler.SyntaxKind.FalseKeyword, compiler.SyntaxKind.NullKeyword].includes(value.kind)) {
      program.gaps.push({ ...span(value), why: '参数默认值的求值与调用未解析', affects });
    }
    if (!compiler.isIdentifier(node.name)) {
      for (const element of node.name.elements) {
        if (compiler.isBindingElement(element)) parameterDefaults(element, affects);
      }
    }
  }

  const qualify = (scope: string, name: string) => scope ? scope + '.' + name : name;
  function discover(node: ts.Node, scope = '') {
    if (++visited > 50_000) throw analysisLimit;
    if (compiler.isClassDeclaration(node) || compiler.isClassExpression(node)) {
      const at = span(node);
      const name = qualify(scope, declaredName(node) ?? '<类@' + at.line + ':' + at.column + '>');
      if (node.heritageClauses?.length) program.gaps.push({ ...at, why: '类继承或装配待核', affects: name });
      for (const decorator of compiler.getDecorators(node) ?? []) {
        program.gaps.push({ ...span(decorator), why: '装饰器绑定待核', affects: name });
        discover(decorator, scope);
      }
      for (const member of node.members) {
        if (compiler.isClassStaticBlockDeclaration(member) || (compiler.isPropertyDeclaration(member) && member.initializer &&
            !compiler.isArrowFunction(member.initializer) && !compiler.isFunctionExpression(member.initializer))) {
          program.gaps.push({ ...span(member), why: '类体初始化待核', affects: name });
        }
        if (compiler.isPropertyDeclaration(member)) observeDeclaration(member, name);
        discover(member, name);
      }
      return;
    }
    if (compiler.isFunctionDeclaration(node) || compiler.isFunctionExpression(node) || compiler.isArrowFunction(node) ||
        compiler.isMethodDeclaration(node) || compiler.isConstructorDeclaration(node) ||
        compiler.isGetAccessorDeclaration(node) || compiler.isSetAccessorDeclaration(node)) {
      if (!node.body) return;
      const at = span(node);
      const declared = declaredName(node);
      const name = qualify(scope, declared ?? '<回调@' + at.line + ':' + at.column + '>');
      const method = compiler.isClassLike(node.parent) || compiler.isMethodDeclaration(node) ||
        compiler.isConstructorDeclaration(node) || compiler.isGetAccessorDeclaration(node) || compiler.isSetAccessorDeclaration(node);
      const role = method ? '方法' : declared ? '函数' : '回调';
      if (method && !declared) program.gaps.push({ ...at, why: '动态方法名未解析', affects: name });
      if (compiler.canHaveDecorators(node)) for (const decorator of compiler.getDecorators(node) ?? []) {
        program.gaps.push({ ...span(decorator), why: '装饰器绑定待核', affects: name });
        discover(decorator, scope);
      }
      const body = compiler.isBlock(node.body) ? block(node.body)
        : [{ ...span(node.body), kind: 'return', text: source(node.body) ?? '表达式超过分析长度', value: expr(node.body) }];
      program.procedures.push({ ...at, name, role,
        params: node.parameters.map(param => source(param.name) ?? '参数名超过分析长度'),
        positional: node.parameters.every(param => !param.dotDotDotToken && compiler.isIdentifier(param.name)) ?
          node.parameters.map(param => param.name.getText(file)) : undefined, body });
      for (const param of node.parameters) parameterDefaults(param, name);
      discover(node.body, name);
      return;
    }
    const childScope = compiler.isObjectLiteralExpression(node) && node.parent &&
      (compiler.isVariableDeclaration(node.parent) || compiler.isPropertyAssignment(node.parent)) &&
      compiler.isIdentifier(node.parent.name) ? qualify(scope, source(node.parent.name) ?? '<对象>') : scope;
    compiler.forEachChild(node, child => { discover(child, childScope); });
  }

  function declaredName(node: ts.Node & { name?: ts.Node }) {
    if (compiler.isConstructorDeclaration(node)) return 'constructor';
    let parent = node.parent;
    while (compiler.isParenthesizedExpression(parent) || compiler.isAsExpression(parent)) parent = parent.parent;
    const name = (compiler.isVariableDeclaration(parent) || compiler.isPropertyDeclaration(parent) ||
      compiler.isPropertyAssignment(parent)) ? parent.name : node.name;
    if (!name) return;
    if (compiler.isIdentifier(name) || compiler.isPrivateIdentifier(name) || compiler.isStringLiteralLike(name) ||
        compiler.isNumericLiteral(name)) return source(name)?.length ? name.text : undefined;
    if (compiler.isComputedPropertyName(name) && compiler.isStringLiteralLike(name.expression)) return source(name) && name.expression.text;
  }

  function observeDeclaration(node: ts.VariableDeclaration | ts.PropertyDeclaration, owner: string) {
    const value = node.initializer;
    if (!value || !compiler.isIdentifier(node.name) || declarationSize >= declarationBudget ||
        compiler.isArrowFunction(value) || compiler.isFunctionExpression(value) || compiler.isClassExpression(value)) return;
    const at = span(node);
    if (at.end - at.line > 12) return;
    // Read only the shallow identifiers already visible in the declaration AST.
    // Re-running expr() here takes budget from later procedures and their normal facts.
    const candidates = compiler.isObjectLiteralExpression(value) ? value.properties.slice(0, 12).flatMap(field =>
      compiler.isPropertyAssignment(field) && !compiler.isComputedPropertyName(field.name) ? [field.initializer] :
        compiler.isShorthandPropertyAssignment(field) ? [field.name] : []) :
      compiler.isCallExpression(value) ? value.arguments.slice(0, 12) : [value];
    const mentions = candidates.flatMap(item => {
      const name = compiler.isStringLiteralLike(item) || compiler.isIdentifier(item) ? item.text :
        compiler.isPropertyAccessExpression(item) && item.getWidth(file) <= 96 ? item.getText(file) : undefined;
      return name && name.length <= 96 && /^[$\p{L}_][$\p{L}\p{N}_.]*$/u.test(name) ? [name] : [];
    });
    const declaration = { ...at, owner, name: node.name.text, mentions };
    const cost = Buffer.byteLength(JSON.stringify(declaration)) + 1;
    if (declarationSize + cost > declarationBudget) return;
    declarationSize += cost;
    (program.declarations ??= []).push(declaration);
  }

  for (const node of file.statements) {
    try {
      discover(node);
      if (compiler.isVariableStatement(node)) {
        for (const variable of node.declarationList.declarations) {
          observeDeclaration(variable, '');
          if (variable.initializer && !compiler.isArrowFunction(variable.initializer) &&
              !compiler.isFunctionExpression(variable.initializer) && !compiler.isClassExpression(variable.initializer)) {
            program.gaps.push({ ...span(variable), why: '顶层声明未解析' });
          }
        }
      } else if (!compiler.isFunctionDeclaration(node) && !compiler.isClassDeclaration(node) &&
                 !compiler.isImportDeclaration(node) && !compiler.isInterfaceDeclaration(node) &&
                 !compiler.isTypeAliasDeclaration(node) && !compiler.isEmptyStatement(node)) {
        program.gaps.push({ ...span(node), why: '顶层语句未解析' });
      }
    } catch (error) {
      if (error !== analysisLimit && !(error instanceof RangeError)) throw error;
      program.gaps.push({ ...span(node), end: span(file).end, why: '单文件语法超出分析范围' });
      break;
    }
  }
  if (size + declarationSize > analysisBudget) delete program.declarations;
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
