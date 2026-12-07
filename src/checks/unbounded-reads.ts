import ts from "typescript";
import { calleeName, chainCalls, isSourcePath, lineOf, outermostCall, parseFile, unwrapExpression, walk } from "../ast";
import type { ChainCall } from "../ast";
import { createFinding } from "../types";
import type { Check, CheckResult, Finding, ScanContext, ScannedFile } from "../types";

const SUPABASE_BOUNDING_CALLS = new Set(["limit", "range", "single", "maybeSingle"]);
const SUPABASE_WRITE_CALLS = new Set(["insert", "update", "delete", "upsert"]);
const DRIZZLE_LIMIT_CALLS = new Set(["limit"]);

const SUPABASE_CODE = "supabase-select-without-limit";
const PRISMA_CODE = "prisma-find-many-without-take";
const DRIZZLE_CODE = "drizzle-select-without-limit";

const SUPABASE_TITLE = "Supabase query selects rows without a limit";
const PRISMA_TITLE = "Prisma findMany has no take limit";
const DRIZZLE_TITLE = "Drizzle query selects rows without a limit";

const SUPABASE_REMEDIATION =
  "add .limit(...), .range(...) or .single()/.maybeSingle() to the query so it cannot return every row";
const PRISMA_REMEDIATION = "add take: <n> to the findMany argument so the query cannot return every row";
const DRIZZLE_REMEDIATION = "add .limit(<n>) to the Drizzle query so it cannot return every row";

interface ChainSite {
  calls: ChainCall[];
  index: number;
}

function chainIndexOf(call: ts.CallExpression): ChainSite | undefined {
  const top = outermostCall(call);
  if (top === undefined) return undefined;
  const calls = chainCalls(top);
  const index = calls.findIndex((entry) => entry.call === call);
  if (index < 0) return undefined;
  return { calls, index };
}

// Reports the property name line, so a multiline chain points at .from/.findMany
// rather than at the receiver that starts the chain.
function calleeLine(sourceFile: ts.SourceFile, call: ts.CallExpression): number {
  const callee = unwrapExpression(call.expression);
  if (ts.isPropertyAccessExpression(callee)) return lineOf(sourceFile, callee.name);
  return lineOf(sourceFile, call);
}

function supabaseFindings(file: ScannedFile, sourceFile: ts.SourceFile, seen: Set<string>): Finding[] {
  const findings: Finding[] = [];
  const reportedFrom = new Set<ts.CallExpression>();
  walk(sourceFile, (node) => {
    if (!ts.isCallExpression(node)) return;
    if (calleeName(node) !== "select") return;
    const site = chainIndexOf(node);
    if (site === undefined) return;
    const before = site.calls.slice(0, site.index);
    const from = before.find((entry) => entry.name === "from");
    if (from === undefined) return;
    if (before.some((entry) => SUPABASE_WRITE_CALLS.has(entry.name))) return;
    if (site.calls.slice(site.index + 1).some((entry) => SUPABASE_BOUNDING_CALLS.has(entry.name))) return;
    if (reportedFrom.has(from.call)) return;
    reportedFrom.add(from.call);
    findings.push(
      createFinding(
        {
          check: "unbounded-reads",
          code: SUPABASE_CODE,
          severity: "medium",
          confidence: "certain",
          title: SUPABASE_TITLE,
          file: file.path,
          line: calleeLine(sourceFile, from.call),
          remediation: SUPABASE_REMEDIATION,
        },
        seen,
      ),
    );
  });
  return findings;
}

type TakeState = "present" | "absent" | "unknown";

function takeState(argument: ts.Expression | undefined): TakeState {
  if (argument === undefined) return "absent";
  const expression = unwrapExpression(argument);
  if (!ts.isObjectLiteralExpression(expression)) return "unknown";
  for (const property of expression.properties) {
    if (ts.isSpreadAssignment(property)) return "present";
    if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) continue;
    const name = property.name;
    if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) {
      if (name.text === "take") return "present";
    }
  }
  return "absent";
}

function prismaFindings(file: ScannedFile, sourceFile: ts.SourceFile, seen: Set<string>): Finding[] {
  const findings: Finding[] = [];
  walk(sourceFile, (node) => {
    if (!ts.isCallExpression(node)) return;
    if (calleeName(node) !== "findMany") return;
    const callee = unwrapExpression(node.expression);
    if (!ts.isPropertyAccessExpression(callee) && !ts.isElementAccessExpression(callee)) return;
    if (takeState(node.arguments[0]) !== "absent") return;
    findings.push(
      createFinding(
        {
          check: "unbounded-reads",
          code: PRISMA_CODE,
          severity: "medium",
          confidence: "certain",
          title: PRISMA_TITLE,
          file: file.path,
          line: calleeLine(sourceFile, node),
          remediation: PRISMA_REMEDIATION,
        },
        seen,
      ),
    );
  });
  return findings;
}

function drizzleFindings(file: ScannedFile, sourceFile: ts.SourceFile, seen: Set<string>): Finding[] {
  const findings: Finding[] = [];
  const reportedFrom = new Set<ts.CallExpression>();
  walk(sourceFile, (node) => {
    if (!ts.isCallExpression(node)) return;
    if (calleeName(node) !== "select") return;
    const site = chainIndexOf(node);
    if (site === undefined) return;
    const fromIndex = site.calls.findIndex((entry, index) => index > site.index && entry.name === "from");
    if (fromIndex < 0) return;
    const from = site.calls[fromIndex];
    if (from === undefined) return;
    if (site.calls.slice(fromIndex + 1).some((entry) => DRIZZLE_LIMIT_CALLS.has(entry.name))) return;
    if (reportedFrom.has(from.call)) return;
    reportedFrom.add(from.call);
    findings.push(
      createFinding(
        {
          check: "unbounded-reads",
          code: DRIZZLE_CODE,
          severity: "medium",
          confidence: "certain",
          title: DRIZZLE_TITLE,
          file: file.path,
          line: calleeLine(sourceFile, from.call),
          remediation: DRIZZLE_REMEDIATION,
        },
        seen,
      ),
    );
  });
  return findings;
}

export const unboundedReadsCheck: Check = {
  id: "unbounded-reads",
  title: "List queries without a row limit",
  run(ctx: ScanContext): CheckResult {
    const findings: Finding[] = [];
    const seen = new Set<string>();
    for (const file of ctx.files) {
      if (!isSourcePath(file.path)) continue;
      const sourceFile = parseFile(file);
      findings.push(...supabaseFindings(file, sourceFile, seen));
      findings.push(...prismaFindings(file, sourceFile, seen));
      findings.push(...drizzleFindings(file, sourceFile, seen));
    }
    return { findings };
  },
};
