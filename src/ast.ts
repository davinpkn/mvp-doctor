import ts from "typescript";
import type { ScannedFile } from "./types";

export type FunctionNode =
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration;

export const SOURCE_EXTENSIONS: readonly string[] = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"];

export function isSourcePath(path: string): boolean {
  const lower = path.toLowerCase();
  return SOURCE_EXTENSIONS.some((extension) => lower.endsWith(extension));
}

export function scriptKindFor(path: string): ts.ScriptKind {
  const lower = path.toLowerCase();
  if (lower.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (lower.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

// ScannedFile.ast caches the parsed ts.SourceFile for every check in one scan, so a
// file is parsed once no matter how many AST checks read it.
export function parseFile(file: ScannedFile): ts.SourceFile {
  const existing = file.ast;
  if (existing !== undefined) return existing as ts.SourceFile;
  const sourceFile = ts.createSourceFile(
    file.path,
    file.text,
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(file.path),
  );
  file.ast = sourceFile;
  return sourceFile;
}

export function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

export function lineOf(sourceFile: ts.SourceFile, node: ts.Node): number {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

export function isFunctionNode(node: ts.Node): node is FunctionNode {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node)
  );
}

export function unwrapExpression(expression: ts.Expression): ts.Expression {
  let current = expression;
  for (;;) {
    if (
      ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isTypeAssertionExpression(current) ||
      ts.isNonNullExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isAwaitExpression(current)
    ) {
      current = current.expression;
      continue;
    }
    return current;
  }
}

export function calleeName(call: ts.CallExpression): string | undefined {
  const callee = unwrapExpression(call.expression);
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  if (ts.isElementAccessExpression(callee)) {
    const argument = callee.argumentExpression;
    if (ts.isStringLiteral(argument) || ts.isNoSubstitutionTemplateLiteral(argument)) return argument.text;
  }
  return undefined;
}

export function memberChainText(node: ts.Node): string | undefined {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) {
    const left = memberChainText(node.expression);
    return left === undefined ? node.name.text : `${left}.${node.name.text}`;
  }
  if (ts.isElementAccessExpression(node)) {
    const left = memberChainText(node.expression);
    const argument = node.argumentExpression;
    const key =
      ts.isStringLiteral(argument) || ts.isNoSubstitutionTemplateLiteral(argument) ? argument.text : undefined;
    if (left === undefined) return key;
    return key === undefined ? `${left}[]` : `${left}.${key}`;
  }
  if (ts.isCallExpression(node)) {
    const callee = memberChainText(node.expression);
    return callee === undefined ? undefined : `${callee}()`;
  }
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAwaitExpression(node)
  ) {
    return memberChainText(node.expression);
  }
  return undefined;
}

export function bindingNames(name: ts.BindingName): string[] {
  const names: string[] = [];
  collectBindingNames(name, names);
  return names;
}

function collectBindingNames(name: ts.BindingName, names: string[]): void {
  if (ts.isIdentifier(name)) {
    names.push(name.text);
    return;
  }
  for (const element of name.elements) {
    if (ts.isOmittedExpression(element)) continue;
    const propertyName = element.propertyName;
    if (propertyName !== undefined && ts.isIdentifier(propertyName)) names.push(propertyName.text);
    collectBindingNames(element.name, names);
  }
}

export function referencesName(node: ts.Node, names: ReadonlySet<string>): boolean {
  let found = false;
  walk(node, (current) => {
    if (found) return;
    if (ts.isIdentifier(current) && names.has(current.text)) found = true;
  });
  return found;
}

export function chainRoot(expression: ts.Expression): ts.Expression {
  let current = unwrapExpression(expression);
  for (;;) {
    if (ts.isPropertyAccessExpression(current)) {
      current = unwrapExpression(current.expression);
      continue;
    }
    if (ts.isElementAccessExpression(current)) {
      current = unwrapExpression(current.expression);
      continue;
    }
    if (ts.isCallExpression(current)) {
      current = unwrapExpression(current.expression);
      continue;
    }
    return current;
  }
}
