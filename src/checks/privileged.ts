import ts from "typescript";
import {
  bindingNames,
  calleeName,
  isFunctionNode,
  isSourcePath,
  lineOf,
  memberChainText,
  parseFile,
  referencesName,
  SOURCE_EXTENSIONS,
  unwrapExpression,
  walk,
} from "../ast";
import type { FunctionNode } from "../ast";
import { createFinding } from "../types";
import type { Check, CheckResult, Finding, ScanContext, ScannedFile } from "../types";

const ADMIN_IDENTIFIER = /^(?:supabaseAdmin|admin|serviceRole)$/;
const HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const ROUTER_METHODS = new Set(["get", "post", "put", "patch", "delete"]);
const SUPABASE_OPERATIONS = new Set(["select", "insert", "update", "delete", "upsert", "rpc"]);
const AUTH_CALL_NAMES = new Set(["getUser", "getServerSession", "auth"]);
const CLIENT_FACTORY = /^(?:create|get).*(?:client|admin)$/i;
const AUTH_ADMIN_CHAIN = /\.auth\.admin(?:\.|$)/;

const NO_AUTH = "no recognizable auth check; verify middleware";
const UNCHECKED = "auth call result is not checked";
const NO_AUTH_REMEDIATION =
  "add an auth check (getUser, getServerSession or auth) and return early when the user or session is missing before the service-role client runs";
const UNCHECKED_REMEDIATION =
  "check the result of the auth call and return early when the user or session is missing before the service-role client runs";

interface ModuleInfo {
  adminBindings: Set<string>;
  adminFactories: Set<string>;
  exportedBindings: Set<string>;
  exportedFactories: Set<string>;
  defaultIsAdmin: boolean;
  defaultIsFactory: boolean;
}

interface AdminScope {
  bindings: Set<string>;
  factories: Set<string>;
}

interface HandlerSite {
  method: string;
  fn: FunctionNode;
}

interface Usage {
  root: ts.Node;
  start: number;
}

function isServiceRoleKeyText(text: string): boolean {
  return text.toUpperCase().includes("SERVICE_ROLE");
}

function isServiceRoleLiteral(text: string): boolean {
  const lower = text.toLowerCase();
  if (lower.includes("service_role") || lower.includes("service-role")) return true;
  const parts = text.split(".");
  const payload = parts[1];
  if (payload === undefined) return false;
  const padded = payload.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (payload.length % 4)) % 4);
  try {
    const parsed: unknown = JSON.parse(atob(padded));
    if (typeof parsed !== "object" || parsed === null) return false;
    const role = (parsed as { role?: unknown }).role;
    return typeof role === "string" && role === "service_role";
  } catch {
    return false;
  }
}

function referencesServiceRoleKey(node: ts.Node): boolean {
  let found = false;
  walk(node, (current) => {
    if (found) return;
    if (ts.isIdentifier(current) && isServiceRoleKeyText(current.text)) found = true;
    else if (ts.isPropertyAccessExpression(current) && isServiceRoleKeyText(current.name.text)) found = true;
    else if (ts.isStringLiteral(current) && isServiceRoleKeyText(current.text)) found = true;
    else if (ts.isStringLiteral(current) && isServiceRoleLiteral(current.text)) found = true;
    else if (ts.isNoSubstitutionTemplateLiteral(current) && isServiceRoleLiteral(current.text)) found = true;
  });
  return found;
}

function isEnvObject(expression: ts.Expression): boolean {
  const value = unwrapExpression(expression);
  return ts.isPropertyAccessExpression(value) && value.name.text === "env";
}

function collectKeyAliases(sourceFile: ts.SourceFile): Set<string> {
  const aliases = new Set<string>();
  walk(sourceFile, (node) => {
    if (!ts.isVariableDeclaration(node) || node.initializer === undefined) return;
    if (referencesServiceRoleKey(node.initializer)) {
      for (const name of bindingNames(node.name)) aliases.add(name);
    }
    if (ts.isObjectBindingPattern(node.name) && isEnvObject(node.initializer)) {
      for (const element of node.name.elements) {
        if (ts.isOmittedExpression(element)) continue;
        const propertyName = element.propertyName;
        if (propertyName !== undefined && ts.isIdentifier(propertyName) && isServiceRoleKeyText(propertyName.text)) {
          for (const name of bindingNames(element.name)) aliases.add(name);
        }
      }
    }
  });
  return aliases;
}

function isClientFactoryCall(call: ts.CallExpression): boolean {
  const name = calleeName(call);
  if (name === undefined) return false;
  return CLIENT_FACTORY.test(name);
}

function isServiceRoleCreation(expression: ts.Expression, aliases: ReadonlySet<string>): boolean {
  const value = unwrapExpression(expression);
  if (!ts.isCallExpression(value) || !isClientFactoryCall(value)) return false;
  for (const argument of value.arguments) {
    if (referencesServiceRoleKey(argument)) return true;
    if (referencesName(argument, aliases)) return true;
  }
  return false;
}

function functionCreatesServiceRoleClient(
  fn: FunctionNode,
  aliases: ReadonlySet<string>,
  bindings: ReadonlySet<string>,
): boolean {
  const body = fn.body;
  if (body === undefined) return false;
  if (!ts.isBlock(body)) {
    const value = unwrapExpression(body);
    if (isServiceRoleCreation(value, aliases)) return true;
    return ts.isIdentifier(value) && bindings.has(value.text);
  }
  let found = false;
  walk(body, (node) => {
    if (found) return;
    if (ts.isCallExpression(node) && isServiceRoleCreation(node, aliases)) found = true;
    if (ts.isReturnStatement(node) && node.expression !== undefined) {
      const value = unwrapExpression(node.expression);
      if (ts.isIdentifier(value) && bindings.has(value.text)) found = true;
    }
  });
  return found;
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  const modifiers = ts.getModifiers(node);
  return modifiers?.some((modifier) => modifier.kind === kind) ?? false;
}

function collectExports(sourceFile: ts.SourceFile, info: ModuleInfo, aliases: ReadonlySet<string>): void {
  for (const statement of sourceFile.statements) {
    const exported = hasModifier(statement, ts.SyntaxKind.ExportKeyword);
    if (ts.isVariableStatement(statement) && exported) {
      for (const declaration of statement.declarationList.declarations) {
        for (const name of bindingNames(declaration.name)) {
          if (info.adminBindings.has(name)) info.exportedBindings.add(name);
          if (info.adminFactories.has(name)) info.exportedFactories.add(name);
        }
      }
      continue;
    }
    if (ts.isFunctionDeclaration(statement) && exported) {
      const name = statement.name?.text;
      if (name !== undefined && info.adminFactories.has(name)) info.exportedFactories.add(name);
      if (hasModifier(statement, ts.SyntaxKind.DefaultKeyword)) {
        if (name !== undefined && info.adminFactories.has(name)) info.defaultIsFactory = true;
        if (name !== undefined && info.adminBindings.has(name)) info.defaultIsAdmin = true;
      }
      continue;
    }
    if (ts.isExportDeclaration(statement) && statement.exportClause !== undefined) {
      if (!ts.isNamedExports(statement.exportClause)) continue;
      for (const element of statement.exportClause.elements) {
        const local = element.propertyName?.text ?? element.name.text;
        const exportedName = element.name.text;
        if (info.adminBindings.has(local)) info.exportedBindings.add(exportedName);
        if (info.adminFactories.has(local)) info.exportedFactories.add(exportedName);
      }
      continue;
    }
    if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
      const value = unwrapExpression(statement.expression);
      if (ts.isIdentifier(value)) {
        if (info.adminBindings.has(value.text)) info.defaultIsAdmin = true;
        if (info.adminFactories.has(value.text)) info.defaultIsFactory = true;
      } else if (isServiceRoleCreation(value, aliases)) {
        info.defaultIsAdmin = true;
      } else if (isFunctionNode(value) && functionCreatesServiceRoleClient(value, aliases, info.adminBindings)) {
        info.defaultIsFactory = true;
      }
    }
  }
}

function analyzeModule(sourceFile: ts.SourceFile, aliases: ReadonlySet<string>): ModuleInfo {
  const info: ModuleInfo = {
    adminBindings: new Set<string>(),
    adminFactories: new Set<string>(),
    exportedBindings: new Set<string>(),
    exportedFactories: new Set<string>(),
    defaultIsAdmin: false,
    defaultIsFactory: false,
  };

  walk(sourceFile, (node) => {
    if (!ts.isVariableDeclaration(node) || node.initializer === undefined) return;
    const value = unwrapExpression(node.initializer);
    if (isServiceRoleCreation(value, aliases)) {
      for (const name of bindingNames(node.name)) info.adminBindings.add(name);
    }
  });

  walk(sourceFile, (node) => {
    if (ts.isFunctionDeclaration(node) && node.name !== undefined) {
      if (functionCreatesServiceRoleClient(node, aliases, info.adminBindings)) {
        info.adminFactories.add(node.name.text);
      }
      return;
    }
    if (!ts.isVariableDeclaration(node) || node.initializer === undefined) return;
    const value = unwrapExpression(node.initializer);
    if (isFunctionNode(value) && functionCreatesServiceRoleClient(value, aliases, info.adminBindings)) {
      for (const name of bindingNames(node.name)) info.adminFactories.add(name);
    }
  });

  collectExports(sourceFile, info, aliases);
  return info;
}

function normalizeModulePath(fromPath: string, specifier: string): string | undefined {
  let base: string;
  if (specifier.startsWith("@/") || specifier.startsWith("~/")) {
    base = specifier.slice(2);
  } else if (specifier.startsWith("./") || specifier.startsWith("../")) {
    const directory = fromPath.includes("/") ? fromPath.slice(0, fromPath.lastIndexOf("/")) : "";
    base = directory === "" ? specifier : `${directory}/${specifier}`;
  } else {
    return undefined;
  }
  const segments: string[] = [];
  for (const segment of base.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (segments.length === 0) return undefined;
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return segments.join("/");
}

function resolveModule(
  fromPath: string,
  specifier: string,
  paths: ReadonlySet<string>,
): string | undefined {
  const base = normalizeModulePath(fromPath, specifier);
  if (base === undefined) return undefined;
  const candidates: string[] = [base];
  for (const extension of SOURCE_EXTENSIONS) candidates.push(`${base}${extension}`);
  for (const extension of SOURCE_EXTENSIONS) candidates.push(base === "" ? `index${extension}` : `${base}/index${extension}`);
  for (const candidate of candidates) {
    if (paths.has(candidate)) return candidate;
  }
  return undefined;
}

function buildScope(
  file: ScannedFile,
  sourceFile: ts.SourceFile,
  modules: ReadonlyMap<string, ModuleInfo>,
  paths: ReadonlySet<string>,
): AdminScope {
  const module = modules.get(file.path);
  const bindings = new Set<string>(module?.adminBindings);
  const factories = new Set<string>(module?.adminFactories);
  for (const name of ["supabaseAdmin", "admin", "serviceRole"]) bindings.add(name);

  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const moduleSpecifier = statement.moduleSpecifier;
    if (!ts.isStringLiteral(moduleSpecifier)) continue;
    const targetPath = resolveModule(file.path, moduleSpecifier.text, paths);
    const target = targetPath === undefined ? undefined : modules.get(targetPath);
    const clause = statement.importClause;
    if (clause === undefined) continue;
    if (clause.name !== undefined) {
      if (target?.defaultIsAdmin === true) bindings.add(clause.name.text);
      if (target?.defaultIsFactory === true) factories.add(clause.name.text);
    }
    const named = clause.namedBindings;
    if (named === undefined || !ts.isNamedImports(named)) continue;
    for (const element of named.elements) {
      const imported = element.propertyName?.text ?? element.name.text;
      const local = element.name.text;
      if (target?.exportedBindings.has(imported) === true) bindings.add(local);
      if (target?.exportedFactories.has(imported) === true) factories.add(local);
      if (ADMIN_IDENTIFIER.test(imported)) bindings.add(local);
    }
  }

  walk(sourceFile, (node) => {
    if (!ts.isVariableDeclaration(node) || node.initializer === undefined) return;
    const value = unwrapExpression(node.initializer);
    if (!ts.isCallExpression(value)) return;
    const name = calleeName(value);
    if (name === undefined || !factories.has(name)) return;
    for (const bound of bindingNames(node.name)) bindings.add(bound);
  });

  return { bindings, factories };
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

function resolveNamedFunction(sourceFile: ts.SourceFile, name: string): FunctionNode | undefined {
  for (const statement of sourceFile.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) return statement;
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.name.text !== name) continue;
      if (declaration.initializer === undefined) continue;
      const value = unwrapExpression(declaration.initializer);
      if (isFunctionNode(value)) return value;
    }
  }
  return undefined;
}

function resolveFunctionArgument(
  sourceFile: ts.SourceFile,
  argument: ts.Expression,
): FunctionNode | undefined {
  const value = unwrapExpression(argument);
  if (isFunctionNode(value)) return value;
  if (ts.isIdentifier(value)) return resolveNamedFunction(sourceFile, value.text);
  return undefined;
}

function propertyNameOf(property: ts.ObjectLiteralElementLike): string | undefined {
  const name = property.name;
  if (name === undefined) return undefined;
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) {
    return name.text;
  }
  return undefined;
}

function resolvePropertyFunction(
  sourceFile: ts.SourceFile,
  property: ts.ObjectLiteralElementLike,
): FunctionNode | undefined {
  if (ts.isPropertyAssignment(property)) return resolveFunctionArgument(sourceFile, property.initializer);
  if (ts.isMethodDeclaration(property)) return property;
  return undefined;
}

function collectHandlers(file: ScannedFile, sourceFile: ts.SourceFile): HandlerSite[] {
  const handlers: HandlerSite[] = [];
  const seen = new Set<ts.Node>();
  const add = (method: string, fn: FunctionNode | undefined): void => {
    if (fn === undefined || seen.has(fn)) return;
    seen.add(fn);
    handlers.push({ method, fn });
  };

  if (isAppRouterRoute(file.path) || isSvelteKitServer(file.path)) {
    for (const statement of sourceFile.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name !== undefined) {
        if (hasModifier(statement, ts.SyntaxKind.ExportKeyword) && HTTP_METHODS.has(statement.name.text)) {
          add(statement.name.text, statement);
        }
        continue;
      }
      if (ts.isExportDeclaration(statement)) {
        if (statement.exportClause === undefined || !ts.isNamedExports(statement.exportClause)) continue;
        for (const element of statement.exportClause.elements) {
          if (!HTTP_METHODS.has(element.name.text)) continue;
          const local = element.propertyName?.text ?? element.name.text;
          add(element.name.text, resolveNamedFunction(sourceFile, local));
        }
        continue;
      }
      if (!ts.isVariableStatement(statement)) continue;
      if (!hasModifier(statement, ts.SyntaxKind.ExportKeyword)) continue;
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name) || !HTTP_METHODS.has(declaration.name.text)) continue;
        if (declaration.initializer === undefined) continue;
        const value = unwrapExpression(declaration.initializer);
        if (isFunctionNode(value)) add(declaration.name.text, value);
        else if (ts.isIdentifier(value)) add(declaration.name.text, resolveNamedFunction(sourceFile, value.text));
      }
    }
  }

  if (isPagesApiRoute(file.path)) {
    for (const statement of sourceFile.statements) {
      if (ts.isFunctionDeclaration(statement) && hasModifier(statement, ts.SyntaxKind.DefaultKeyword)) {
        add("default", statement);
        continue;
      }
      if (!ts.isExportAssignment(statement) || statement.isExportEquals) continue;
      const value = unwrapExpression(statement.expression);
      if (isFunctionNode(value)) add("default", value);
      else if (ts.isIdentifier(value)) add("default", resolveNamedFunction(sourceFile, value.text));
    }
  }

  walk(sourceFile, (node) => {
    if (!ts.isCallExpression(node)) return;
    const callee = unwrapExpression(node.expression);
    if (!ts.isPropertyAccessExpression(callee)) return;
    const receiver = unwrapExpression(callee.expression);
    if (!ts.isIdentifier(receiver) || (receiver.text !== "app" && receiver.text !== "router")) return;
    const method = callee.name.text.toLowerCase();
    if (!ROUTER_METHODS.has(method)) return;
    if (node.arguments.length < 2) return;
    const first = node.arguments[0];
    if (first === undefined) return;
    if (!ts.isStringLiteral(first) && !ts.isNoSubstitutionTemplateLiteral(first)) return;
    const last = node.arguments[node.arguments.length - 1];
    if (last === undefined) return;
    add(method.toUpperCase(), resolveFunctionArgument(sourceFile, last));
  });

  walk(sourceFile, (node) => {
    if (!ts.isCallExpression(node)) return;
    const callee = unwrapExpression(node.expression);
    if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "serve") return;
    const receiver = unwrapExpression(callee.expression);
    if (!ts.isIdentifier(receiver) || receiver.text !== "Bun") return;
    const options = node.arguments[0];
    if (options === undefined || !ts.isObjectLiteralExpression(options)) return;
    for (const property of options.properties) {
      if (propertyNameOf(property) !== "fetch") continue;
      add("fetch", resolvePropertyFunction(sourceFile, property));
    }
  });

  return handlers;
}

function operationName(call: ts.CallExpression): string | undefined {
  const callee = unwrapExpression(call.expression);
  if (!ts.isPropertyAccessExpression(callee)) return undefined;
  if (SUPABASE_OPERATIONS.has(callee.name.text)) return callee.name.text;
  const chain = memberChainText(callee);
  if (chain !== undefined && AUTH_ADMIN_CHAIN.test(chain)) return "auth.admin";
  return undefined;
}

function adminChainRoot(
  expression: ts.Expression,
  scope: AdminScope,
  aliases: ReadonlySet<string>,
): ts.Node | undefined {
  let current = unwrapExpression(expression);
  for (;;) {
    if (ts.isIdentifier(current)) {
      if (scope.bindings.has(current.text) || scope.factories.has(current.text)) return current;
      return undefined;
    }
    if (ts.isCallExpression(current)) {
      if (isServiceRoleCreation(current, aliases)) return current;
      const name = calleeName(current);
      if (name !== undefined && (scope.bindings.has(name) || scope.factories.has(name))) return current;
      current = unwrapExpression(current.expression);
      continue;
    }
    if (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) {
      current = unwrapExpression(current.expression);
      continue;
    }
    return undefined;
  }
}

function collectUsages(fn: FunctionNode, scope: AdminScope, aliases: ReadonlySet<string>): Usage[] {
  const usages: Usage[] = [];
  walk(fn, (node) => {
    if (!ts.isCallExpression(node)) return;
    if (operationName(node) === undefined) return;
    const root = adminChainRoot(node, scope, aliases);
    if (root === undefined) return;
    usages.push({ root, start: root.getStart() });
  });
  usages.sort((left, right) => left.start - right.start);
  return usages;
}

function collectAuthCalls(fn: FunctionNode): ts.CallExpression[] {
  const calls: ts.CallExpression[] = [];
  walk(fn, (node) => {
    if (!ts.isCallExpression(node)) return;
    const callee = unwrapExpression(node.expression);
    const name = ts.isIdentifier(callee)
      ? callee.text
      : ts.isPropertyAccessExpression(callee)
        ? callee.name.text
        : undefined;
    if (name !== undefined && AUTH_CALL_NAMES.has(name)) calls.push(node);
  });
  return calls;
}

function enclosingVariableDeclaration(call: ts.CallExpression): ts.VariableDeclaration | undefined {
  let current: ts.Node | undefined = call.parent;
  while (current !== undefined) {
    if (ts.isVariableDeclaration(current)) return current;
    if (ts.isStatement(current) || isFunctionNode(current)) return undefined;
    current = current.parent;
  }
  return undefined;
}

function authDerivedNames(fn: FunctionNode, authCalls: ts.CallExpression[]): Set<string> {
  const names = new Set<string>();
  for (const call of authCalls) {
    const declaration = enclosingVariableDeclaration(call);
    if (declaration === undefined) continue;
    for (const name of bindingNames(declaration.name)) names.add(name);
  }
  const declarations: ts.VariableDeclaration[] = [];
  walk(fn, (node) => {
    if (ts.isVariableDeclaration(node) && node.initializer !== undefined) declarations.push(node);
  });
  let changed = names.size > 0;
  while (changed) {
    changed = false;
    for (const declaration of declarations) {
      if (declaration.initializer === undefined) continue;
      if (!referencesName(declaration.initializer, names)) continue;
      for (const name of bindingNames(declaration.name)) {
        if (names.has(name)) continue;
        names.add(name);
        changed = true;
      }
    }
  }
  return names;
}

function isNullOrUndefined(expression: ts.Expression): boolean {
  const value = unwrapExpression(expression);
  if (value.kind === ts.SyntaxKind.NullKeyword) return true;
  return ts.isIdentifier(value) && value.text === "undefined";
}

function isNegatingAuthCheck(expression: ts.Expression, names: ReadonlySet<string>): boolean {
  const value = unwrapExpression(expression);
  if (ts.isPrefixUnaryExpression(value) && value.operator === ts.SyntaxKind.ExclamationToken) {
    return referencesName(value.operand, names);
  }
  if (!ts.isBinaryExpression(value)) return false;
  const operator = value.operatorToken.kind;
  if (
    operator === ts.SyntaxKind.EqualsEqualsToken ||
    operator === ts.SyntaxKind.EqualsEqualsEqualsToken ||
    operator === ts.SyntaxKind.ExclamationEqualsToken ||
    operator === ts.SyntaxKind.ExclamationEqualsEqualsToken
  ) {
    return (
      (referencesName(value.left, names) && isNullOrUndefined(value.right)) ||
      (referencesName(value.right, names) && isNullOrUndefined(value.left))
    );
  }
  if (operator === ts.SyntaxKind.AmpersandAmpersandToken || operator === ts.SyntaxKind.BarBarToken) {
    return isNegatingAuthCheck(value.left, names) || isNegatingAuthCheck(value.right, names);
  }
  return false;
}

function hasGuardBefore(fn: FunctionNode, authCalls: ts.CallExpression[], usageStart: number): boolean {
  const names = authDerivedNames(fn, authCalls);
  if (names.size === 0) return false;
  let guarded = false;
  walk(fn, (node) => {
    if (guarded) return;
    if (!ts.isIfStatement(node)) return;
    if (!isNegatingAuthCheck(node.expression, names)) return;
    if (node.getEnd() <= usageStart) guarded = true;
  });
  return guarded;
}

function findingFor(
  file: ScannedFile,
  sourceFile: ts.SourceFile,
  usage: Usage,
  checked: boolean,
  seen: Set<string>,
): Finding {
  return createFinding(
    {
      check: "privileged-client",
      code: checked ? "admin-route-unchecked-auth" : "admin-route-no-auth",
      severity: "high",
      confidence: "likely",
      title: checked ? UNCHECKED : NO_AUTH,
      file: file.path,
      line: lineOf(sourceFile, usage.root),
      remediation: checked ? UNCHECKED_REMEDIATION : NO_AUTH_REMEDIATION,
    },
    seen,
  );
}

export const privilegedClientCheck: Check = {
  id: "privileged-client",
  title: "Service-role client behind a route without an auth guard",
  run(ctx: ScanContext): CheckResult {
    const sources = new Map<string, ts.SourceFile>();
    const modules = new Map<string, ModuleInfo>();
    const aliases = new Map<string, Set<string>>();
    const paths = new Set<string>();

    for (const file of ctx.files) {
      paths.add(file.path);
      if (!isSourcePath(file.path)) continue;
      const sourceFile = parseFile(file);
      sources.set(file.path, sourceFile);
      const keyAliases = collectKeyAliases(sourceFile);
      aliases.set(file.path, keyAliases);
      modules.set(file.path, analyzeModule(sourceFile, keyAliases));
    }

    const findings: Finding[] = [];
    const seen = new Set<string>();
    for (const file of ctx.files) {
      const sourceFile = sources.get(file.path);
      if (sourceFile === undefined) continue;
      const scope = buildScope(file, sourceFile, modules, paths);
      const fileAliases = aliases.get(file.path) ?? new Set<string>();
      for (const handler of collectHandlers(file, sourceFile)) {
        const usages = collectUsages(handler.fn, scope, fileAliases);
        const usage = usages[0];
        if (usage === undefined) continue;
        const authCalls = collectAuthCalls(handler.fn);
        if (authCalls.length === 0) {
          findings.push(findingFor(file, sourceFile, usage, false, seen));
          continue;
        }
        if (hasGuardBefore(handler.fn, authCalls, usage.start)) continue;
        findings.push(findingFor(file, sourceFile, usage, true, seen));
      }
    }

    return { findings };
  },
};
