import ts from "typescript";
import {
  findVariableInitializer,
  isSourcePath,
  lineOf,
  memberChainText,
  parseFile,
  unwrapExpression,
  walk,
} from "../ast";
import { createFinding } from "../types";
import type { Check, CheckResult, Finding, ScanContext, ScannedFile } from "../types";

type LlmCallKind = "chat" | "responses" | "messages";
type ControlState = "present" | "absent" | "unknown";

const CHAT_CAP_CONTROLS = new Set(["max_tokens", "max_completion_tokens"]);
const CHAT_TIMEOUT_CONTROLS = new Set(["timeout", "signal"]);
const RESPONSES_CAP_CONTROLS = new Set(["max_output_tokens"]);
const RESPONSES_TIMEOUT_CONTROLS = new Set(["timeout"]);
const MESSAGES_CAP_CONTROLS = new Set(["max_tokens"]);

const RATE_LIMIT_MARKER = /ratelimit|express-rate-limit|hono-rate-limiter|upstash/i;
const NO_RATE_LIMIT_TITLE = "no rate limit found; verify deployment";
const NO_RATE_LIMIT_CODE = "no-rate-limit";
const NO_RATE_LIMIT_REMEDIATION =
  "add a per-user rate limit or quota before the model call, then re-run the scan to confirm the deployment guard";

const FRAMEWORK_ROUTE_METHODS = new Set(["get", "post", "put", "patch", "delete", "all"]);

function callKind(call: ts.CallExpression): LlmCallKind | undefined {
  const chain = memberChainText(call.expression);
  if (chain === undefined) return undefined;
  if (chain === "chat.completions.create" || chain.endsWith(".chat.completions.create")) return "chat";
  if (chain === "responses.create" || chain.endsWith(".responses.create")) return "responses";
  if (chain === "messages.create" || chain.endsWith(".messages.create")) return "messages";
  return undefined;
}

function callLine(sourceFile: ts.SourceFile, call: ts.CallExpression): number {
  const callee = unwrapExpression(call.expression);
  if (ts.isPropertyAccessExpression(callee)) return lineOf(sourceFile, callee.name);
  return lineOf(sourceFile, call);
}

function propertyNameOf(property: ts.ObjectLiteralElementLike): string | undefined {
  const name = property.name;
  if (name === undefined || ts.isComputedPropertyName(name)) return undefined;
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) {
    return name.text;
  }
  return undefined;
}

function keyState(object: ts.ObjectLiteralExpression, names: ReadonlySet<string>): ControlState {
  let unknown = false;
  for (const property of object.properties) {
    if (ts.isSpreadAssignment(property)) {
      unknown = true;
      continue;
    }
    const name = propertyNameOf(property);
    if (name === undefined) {
      unknown = true;
      continue;
    }
    if (names.has(name)) return "present";
  }
  return unknown ? "unknown" : "absent";
}

function controlState(
  argument: ts.Expression | undefined,
  names: ReadonlySet<string>,
  sourceFile: ts.SourceFile,
): ControlState {
  if (argument === undefined) return "absent";
  const value = unwrapExpression(argument);
  if (ts.isObjectLiteralExpression(value)) return keyState(value, names);
  if (!ts.isIdentifier(value)) return "unknown";
  const initializer = findVariableInitializer(sourceFile, value.text);
  if (initializer === undefined) return "unknown";
  const resolved = unwrapExpression(initializer);
  return ts.isObjectLiteralExpression(resolved) ? keyState(resolved, names) : "unknown";
}

function missingControls(
  kind: LlmCallKind,
  call: ts.CallExpression,
  sourceFile: ts.SourceFile,
): string[] {
  if (kind === "messages") {
    return controlState(call.arguments[0], MESSAGES_CAP_CONTROLS, sourceFile) === "absent"
      ? ["max_tokens"]
      : [];
  }
  const missing: string[] = [];
  const body = kind === "chat" ? CHAT_CAP_CONTROLS : RESPONSES_CAP_CONTROLS;
  if (controlState(call.arguments[0], body, sourceFile) === "absent") missing.push("output cap");
  const options = kind === "chat" ? CHAT_TIMEOUT_CONTROLS : RESPONSES_TIMEOUT_CONTROLS;
  if (controlState(call.arguments[1], options, sourceFile) === "absent") missing.push("request timeout");
  return missing;
}

function controlCode(kind: LlmCallKind, missing: string[]): string {
  if (kind === "messages") return "messages-without-max-tokens";
  const prefix = kind === "chat" ? "chat-completions" : "responses";
  if (missing.length === 2) return `${prefix}-without-limits`;
  return missing[0] === "output cap" ? `${prefix}-without-output-cap` : `${prefix}-without-timeout`;
}

function controlTitle(missing: string[]): string {
  if (missing.length === 2) return "LLM call has no output cap and no request timeout";
  if (missing[0] === "output cap") return "LLM call has no output cap";
  if (missing[0] === "request timeout") return "LLM call has no request timeout";
  return "LLM call has no max_tokens output cap";
}

function controlRemediation(missing: string[]): string {
  const parts: string[] = [];
  if (missing.includes("output cap")) {
    parts.push(
      "set max_tokens or max_completion_tokens (max_output_tokens on responses) so one call cannot generate unbounded output",
    );
  }
  if (missing.includes("max_tokens")) {
    parts.push("set max_tokens so one message cannot generate unbounded output");
  }
  if (missing.includes("request timeout")) {
    parts.push("pass a timeout or signal so a hung request cannot bill forever");
  }
  return parts.join("; ");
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
  if (!FRAMEWORK_ROUTE_METHODS.has(callee.name.text.toLowerCase())) return false;
  const receiver = unwrapExpression(callee.expression);
  if (!ts.isIdentifier(receiver) || (receiver.text !== "app" && receiver.text !== "router")) return false;
  const first = node.arguments[0];
  return first !== undefined && (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first));
}

function isBunServe(node: ts.CallExpression): boolean {
  const callee = unwrapExpression(node.expression);
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "serve") return false;
  const receiver = unwrapExpression(callee.expression);
  return ts.isIdentifier(receiver) && receiver.text === "Bun";
}

function isRouteModule(file: ScannedFile, sourceFile: ts.SourceFile): boolean {
  if (isAppRouterRoute(file.path) || isPagesApiRoute(file.path) || isSvelteKitServer(file.path)) return true;
  let found = false;
  walk(sourceFile, (node) => {
    if (found || !ts.isCallExpression(node)) return;
    if (isFrameworkRouteCall(node) || isBunServe(node)) found = true;
  });
  return found;
}

function hasRateLimitMarker(
  file: ScannedFile,
  filesByPath: ReadonlyMap<string, ScannedFile>,
  visited: Set<string>,
  ctx: ScanContext,
): boolean {
  if (visited.has(file.path)) return false;
  visited.add(file.path);
  if (RATE_LIMIT_MARKER.test(file.text)) return true;
  for (const importedPath of ctx.importsOf(file)) {
    const imported = filesByPath.get(importedPath);
    if (imported === undefined) continue;
    if (hasRateLimitMarker(imported, filesByPath, visited, ctx)) return true;
  }
  return false;
}

export const llmCostCheck: Check = {
  id: "llm-cost",
  title: "LLM calls without output caps, timeouts or rate limits",
  run(ctx: ScanContext): CheckResult {
    const findings: Finding[] = [];
    const seen = new Set<string>();
    const filesByPath = new Map<string, ScannedFile>();
    for (const file of ctx.files) filesByPath.set(file.path, file);

    for (const file of ctx.files) {
      if (!isSourcePath(file.path)) continue;
      const sourceFile = parseFile(file);
      const calls: Array<{ kind: LlmCallKind; call: ts.CallExpression }> = [];
      walk(sourceFile, (node) => {
        if (!ts.isCallExpression(node)) return;
        const kind = callKind(node);
        if (kind !== undefined) calls.push({ kind, call: node });
      });
      if (calls.length === 0) continue;

      const route = isRouteModule(file, sourceFile);
      const limited = route && hasRateLimitMarker(file, filesByPath, new Set<string>(), ctx);

      for (const entry of calls) {
        const missing = missingControls(entry.kind, entry.call, sourceFile);
        if (missing.length > 0) {
          findings.push(
            createFinding(
              {
                check: "llm-cost",
                code: controlCode(entry.kind, missing),
                severity: "medium",
                confidence: "certain",
                title: controlTitle(missing),
                file: file.path,
                line: callLine(sourceFile, entry.call),
                remediation: controlRemediation(missing),
              },
              seen,
            ),
          );
        }
        if (route && !limited) {
          findings.push(
            createFinding(
              {
                check: "llm-cost",
                code: NO_RATE_LIMIT_CODE,
                severity: "medium",
                confidence: "likely",
                title: NO_RATE_LIMIT_TITLE,
                file: file.path,
                line: callLine(sourceFile, entry.call),
                remediation: NO_RATE_LIMIT_REMEDIATION,
              },
              seen,
            ),
          );
        }
      }
    }
    return { findings };
  },
};
