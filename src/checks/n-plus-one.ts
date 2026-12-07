import ts from "typescript";
import {
  calleeName,
  chainCalls,
  chainRoot,
  isAsyncFunction,
  isFunctionNode,
  isSourcePath,
  lineOf,
  outermostCall,
  parseFile,
  unwrapExpression,
  walk,
} from "../ast";
import { createFinding } from "../types";
import type { Check, CheckResult, Finding, ScanContext, ScannedFile } from "../types";

const PRISMA_OPERATIONS = new Set([
  "findMany",
  "findUnique",
  "findFirst",
  "create",
  "createMany",
  "update",
  "upsert",
  "delete",
  "deleteMany",
  "count",
  "aggregate",
]);
const PRISMA_ROOTS = new Set(["prisma", "tx", "client", "db"]);
const DRIZZLE_OPERATIONS = new Set(["select", "insert", "update", "delete"]);
const DRIZZLE_ROOTS = new Set(["db", "tx", "database"]);
const SUPABASE_OPERATIONS = new Set(["select", "insert", "update", "delete", "upsert", "rpc"]);
const ASYNC_CALLBACK_METHODS = new Set(["forEach", "map"]);

// Array.from, Buffer.from and the typed-array statics share the `from` name with
// Supabase and must never count as a database call.
const STATIC_FROM_RECEIVERS = new Set([
  "Array",
  "Buffer",
  "String",
  "Object",
  "Set",
  "Map",
  "Date",
  "JSON",
  "Uint8Array",
  "Int8Array",
  "Uint16Array",
  "Int16Array",
  "Uint32Array",
  "Int32Array",
  "Float32Array",
  "Float64Array",
  "BigInt64Array",
  "BigUint64Array",
]);

const LOOP_CODE = "query-in-loop";
const CALLBACK_CODE = "query-in-async-callback";
const REMEDIATION =
  "batch the query outside the loop, or read the rows once before the loop and group them in memory";

function receiverOf(call: ts.CallExpression): ts.Expression | undefined {
  const callee = unwrapExpression(call.expression);
  if (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) return callee.expression;
  return undefined;
}

function rootName(expression: ts.Expression): string | undefined {
  const root = chainRoot(expression);
  return ts.isIdentifier(root) ? root.text : undefined;
}

function isSupabaseFrom(call: ts.CallExpression): boolean {
  if (calleeName(call) !== "from") return false;
  const receiver = receiverOf(call);
  if (receiver === undefined) return false;
  const root = rootName(receiver);
  if (root !== undefined && STATIC_FROM_RECEIVERS.has(root)) return false;
  const top = outermostCall(call) ?? call;
  const calls = chainCalls(top);
  const index = calls.findIndex((entry) => entry.call === call);
  if (index < 0) return false;
  return calls.slice(index + 1).some((entry) => SUPABASE_OPERATIONS.has(entry.name));
}

function isPrismaCall(call: ts.CallExpression): boolean {
  const name = calleeName(call);
  if (name === undefined || !PRISMA_OPERATIONS.has(name)) return false;
  const receiver = receiverOf(call);
  if (receiver === undefined) return false;
  const model = unwrapExpression(receiver);
  if (!ts.isPropertyAccessExpression(model) && !ts.isElementAccessExpression(model)) return false;
  const root = rootName(receiver);
  return root !== undefined && PRISMA_ROOTS.has(root);
}

function isDrizzleCall(call: ts.CallExpression): boolean {
  const name = calleeName(call);
  if (name === undefined || !DRIZZLE_OPERATIONS.has(name)) return false;
  const receiver = receiverOf(call);
  if (receiver === undefined) return false;
  const root = rootName(receiver);
  return root !== undefined && DRIZZLE_ROOTS.has(root);
}

function isKnexCall(call: ts.CallExpression): boolean {
  const callee = unwrapExpression(call.expression);
  if (ts.isIdentifier(callee)) return callee.text === "knex";
  if (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) {
    if (calleeName(call) !== "table") return false;
    return rootName(callee.expression) === "knex";
  }
  return false;
}

function isDatabaseCall(call: ts.CallExpression): boolean {
  return isSupabaseFrom(call) || isPrismaCall(call) || isDrizzleCall(call) || isKnexCall(call);
}

// Nested function definitions are not executed per iteration, so their bodies are
// not counted as a database call of the enclosing loop or callback.
function firstDatabaseCall(node: ts.Node): ts.CallExpression | undefined {
  if (ts.isCallExpression(node) && isDatabaseCall(node)) return node;
  if (isFunctionNode(node) || ts.isClassLike(node)) return undefined;
  let found: ts.CallExpression | undefined;
  ts.forEachChild(node, (child) => {
    if (found !== undefined) return;
    found = firstDatabaseCall(child);
  });
  return found;
}

function loopFindings(file: ScannedFile, sourceFile: ts.SourceFile, seen: Set<string>): Finding[] {
  const findings: Finding[] = [];
  walk(sourceFile, (node) => {
    if (
      !ts.isForStatement(node) &&
      !ts.isForOfStatement(node) &&
      !ts.isForInStatement(node) &&
      !ts.isWhileStatement(node)
    ) {
      return;
    }
    if (firstDatabaseCall(node.statement) === undefined) return;
    findings.push(
      createFinding(
        {
          check: "n-plus-one",
          code: LOOP_CODE,
          severity: "medium",
          confidence: "certain",
          title: "Database call inside a loop",
          file: file.path,
          line: lineOf(sourceFile, node),
          remediation: REMEDIATION,
        },
        seen,
      ),
    );
  });
  return findings;
}

function callbackFindings(file: ScannedFile, sourceFile: ts.SourceFile, seen: Set<string>): Finding[] {
  const findings: Finding[] = [];
  walk(sourceFile, (node) => {
    if (!ts.isCallExpression(node)) return;
    const name = calleeName(node);
    if (name === undefined || !ASYNC_CALLBACK_METHODS.has(name)) return;
    if (receiverOf(node) === undefined) return;
    const callback = node.arguments[0];
    if (callback === undefined) return;
    const fn = unwrapExpression(callback);
    if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return;
    if (!isAsyncFunction(fn)) return;
    if (firstDatabaseCall(fn.body) === undefined) return;
    findings.push(
      createFinding(
        {
          check: "n-plus-one",
          code: CALLBACK_CODE,
          severity: "medium",
          confidence: "certain",
          title: "Database call inside an async callback",
          file: file.path,
          line: lineOf(sourceFile, fn),
          remediation: REMEDIATION,
        },
        seen,
      ),
    );
  });
  return findings;
}

export const nPlusOneCheck: Check = {
  id: "n-plus-one",
  title: "Database queries inside loops (N+1)",
  run(ctx: ScanContext): CheckResult {
    const findings: Finding[] = [];
    const seen = new Set<string>();
    for (const file of ctx.files) {
      if (!isSourcePath(file.path)) continue;
      const sourceFile = parseFile(file);
      findings.push(...loopFindings(file, sourceFile, seen));
      findings.push(...callbackFindings(file, sourceFile, seen));
    }
    return { findings };
  },
};
