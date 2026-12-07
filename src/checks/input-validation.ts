import ts from "typescript";
import {
  bindingNames,
  calleeName,
  hasModifier,
  isFunctionNode,
  isSourcePath,
  lineOf,
  memberChainText,
  parseFile,
  unwrapExpression,
  walk,
} from "../ast";
import type { FunctionNode } from "../ast";
import { createFinding } from "../types";
import type { Check, CheckResult, Finding, ScanContext, ScannedFile } from "../types";

const HANDLER_PARAMETER_NAMES = new Set(["req", "request", "ctx"]);
const ROUTE_METHODS = new Set(["POST", "PUT", "PATCH"]);
const FRAMEWORK_METHODS = new Set(["post", "put", "patch"]);
const VALIDATOR_NAMES = new Set([
  "safeParse",
  "parse",
  "validate",
  "validateBody",
  "validateData",
  "parseBody",
]);

// A body read is a chain that ends in req/request .json(), .formData() or .body, with an
// optional receiver in front so c.req.json() and ctx.request.json() are covered.
const BODY_CALL = /^(?:[A-Za-z_$][\w$]*\.)*(?:req|request)\.(?:json|formData)$/;
const BODY_PROPERTY = /^(?:[A-Za-z_$][\w$]*\.)*(?:req|request)\.body$/;

const CODE = "body-read-without-validation";
const TITLE = "request body is read without a validation call";
const REMEDIATION =
  "validate the parsed body with a schema before using it, for example schema.safeParse(await request.json())";

function resolveFunctionReference(
  sourceFile: ts.SourceFile,
  expression: ts.Expression,
): FunctionNode | undefined {
  const value = unwrapExpression(expression);
  if (isFunctionNode(value)) return value;
  if (!ts.isIdentifier(value)) return undefined;
  for (const statement of sourceFile.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === value.text) return statement;
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.name.text !== value.text) continue;
      if (declaration.initializer === undefined) continue;
      const initializer = unwrapExpression(declaration.initializer);
      if (isFunctionNode(initializer)) return initializer;
    }
  }
  return undefined;
}

function isAppRouterRoute(path: string): boolean {
  const segments = path.split("/");
  const appIndex = segments.indexOf("app");
  if (appIndex === -1) return false;
  const tail = segments.slice(appIndex + 1).join("/");
  return /^.*route\.(?:ts|tsx|js|jsx)$/.test(tail);
}

function isPagesApiRoute(path: string): boolean {
  return /(?:^|\/)pages\/api\/.*\.(?:ts|tsx|js|jsx)$/.test(path);
}

function isSvelteKitServer(path: string): boolean {
  return /\+server\.(?:ts|js)$/.test(path);
}

function isFrameworkRouteCall(node: ts.CallExpression): boolean {
  const callee = unwrapExpression(node.expression);
  if (!ts.isPropertyAccessExpression(callee)) return false;
  if (!FRAMEWORK_METHODS.has(callee.name.text.toLowerCase())) return false;
  const receiver = unwrapExpression(callee.expression);
  if (!ts.isIdentifier(receiver) || (receiver.text !== "app" && receiver.text !== "router")) return false;
  const first = node.arguments[0];
  return first !== undefined && (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first));
}

function collectRouteHandlers(file: ScannedFile, sourceFile: ts.SourceFile): Set<ts.Node> {
  const handlers = new Set<ts.Node>();

  if (isAppRouterRoute(file.path) || isSvelteKitServer(file.path)) {
    for (const statement of sourceFile.statements) {
      if (ts.isFunctionDeclaration(statement) && hasModifier(statement, ts.SyntaxKind.ExportKeyword)) {
        if (statement.name !== undefined && ROUTE_METHODS.has(statement.name.text)) handlers.add(statement);
        continue;
      }
      if (!ts.isVariableStatement(statement) || !hasModifier(statement, ts.SyntaxKind.ExportKeyword)) continue;
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name) || !ROUTE_METHODS.has(declaration.name.text)) continue;
        if (declaration.initializer === undefined) continue;
        const value = unwrapExpression(declaration.initializer);
        if (isFunctionNode(value)) handlers.add(value);
      }
    }
  }

  if (isPagesApiRoute(file.path)) {
    for (const statement of sourceFile.statements) {
      if (ts.isFunctionDeclaration(statement) && hasModifier(statement, ts.SyntaxKind.DefaultKeyword)) {
        handlers.add(statement);
        continue;
      }
      if (!ts.isExportAssignment(statement) || statement.isExportEquals) continue;
      const resolved = resolveFunctionReference(sourceFile, statement.expression);
      if (resolved !== undefined) handlers.add(resolved);
    }
  }

  walk(sourceFile, (node) => {
    if (!ts.isCallExpression(node) || !isFrameworkRouteCall(node)) return;
    for (const argument of node.arguments.slice(1)) {
      const resolved = resolveFunctionReference(sourceFile, argument);
      if (resolved !== undefined) handlers.add(resolved);
    }
  });

  return handlers;
}

function acceptsHandlerParameter(fn: FunctionNode): boolean {
  for (const parameter of fn.parameters) {
    for (const name of bindingNames(parameter.name)) {
      if (HANDLER_PARAMETER_NAMES.has(name)) return true;
    }
  }
  return false;
}

function findHandler(node: ts.Node, routeHandlers: ReadonlySet<ts.Node>): FunctionNode | undefined {
  let current: ts.Node | undefined = node.parent;
  while (current !== undefined) {
    if (isFunctionNode(current) && (routeHandlers.has(current) || acceptsHandlerParameter(current))) {
      return current;
    }
    current = current.parent;
  }
  return undefined;
}

function isAssignmentTarget(node: ts.PropertyAccessExpression): boolean {
  const parent = node.parent;
  if (parent === undefined) return false;
  if (ts.isBinaryExpression(parent) && parent.left === node) return true;
  if (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) return true;
  if ((ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.initializer === node) return true;
  return false;
}

function bodyRead(node: ts.Node): boolean {
  if (ts.isCallExpression(node)) {
    const chain = memberChainText(node.expression);
    return chain !== undefined && BODY_CALL.test(chain);
  }
  if (ts.isPropertyAccessExpression(node)) {
    const chain = memberChainText(node);
    return chain !== undefined && BODY_PROPERTY.test(chain) && !isAssignmentTarget(node);
  }
  return false;
}

function isValidationCall(call: ts.CallExpression): boolean {
  const name = calleeName(call);
  if (name !== undefined && VALIDATOR_NAMES.has(name)) return true;
  const callee = unwrapExpression(call.expression);
  if (!ts.isPropertyAccessExpression(callee)) return false;
  const receiver = memberChainText(callee.expression);
  return receiver !== undefined && (receiver.endsWith("schema") || receiver.endsWith("Schema"));
}

function boundNamesForRead(handler: ts.Node, read: ts.Expression): Set<string> {
  const names = new Set<string>();
  walk(handler, (node) => {
    if (!ts.isVariableDeclaration(node) || node.initializer === undefined) return;
    if (unwrapExpression(node.initializer) !== read) return;
    for (const name of bindingNames(node.name)) names.add(name);
  });
  return names;
}

function hasValidationForRead(handler: ts.Node, read: ts.Expression): boolean {
  const bound = boundNamesForRead(handler, read);
  let suppressed = false;
  walk(handler, (node) => {
    if (suppressed || !ts.isCallExpression(node) || !isValidationCall(node)) return;
    for (const argument of node.arguments) {
      const value = unwrapExpression(argument);
      if (value === read) {
        suppressed = true;
        return;
      }
      if (ts.isIdentifier(value) && bound.has(value.text)) {
        suppressed = true;
        return;
      }
    }
  });
  return suppressed;
}

function fileFindings(file: ScannedFile, sourceFile: ts.SourceFile, seen: Set<string>): Finding[] {
  const routeHandlers = collectRouteHandlers(file, sourceFile);
  const findings: Finding[] = [];
  const reported = new Set<ts.Expression>();
  walk(sourceFile, (node) => {
    if (!bodyRead(node)) return;
    const read = node as ts.Expression;
    if (reported.has(read)) return;
    const handler = findHandler(read, routeHandlers);
    if (handler === undefined) return;
    if (hasValidationForRead(handler, read)) return;
    reported.add(read);
    findings.push(
      createFinding(
        {
          check: "input-validation",
          code: CODE,
          severity: "medium",
          confidence: "likely",
          title: TITLE,
          file: file.path,
          line: lineOf(sourceFile, read),
          remediation: REMEDIATION,
        },
        seen,
      ),
    );
  });
  return findings;
}

export const inputValidationCheck: Check = {
  id: "input-validation",
  title: "Request bodies used without a schema",
  run(ctx: ScanContext): CheckResult {
    const findings: Finding[] = [];
    const seen = new Set<string>();
    for (const file of ctx.files) {
      if (!isSourcePath(file.path)) continue;
      findings.push(...fileFindings(file, parseFile(file), seen));
    }
    return { findings };
  },
};
