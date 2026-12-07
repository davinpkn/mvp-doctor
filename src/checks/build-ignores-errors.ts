import ts from "typescript";
import { lineOf, parseFile, unwrapExpression, walk } from "../ast";
import { createFinding } from "../types";
import type { Check, CheckResult, Finding, ScanContext, ScannedFile } from "../types";

const REMEDIATION = "removing this flag may expose existing build errors and block the next deploy";

const NEXT_CONFIG_NAME = /^next\.config\.(?:js|mjs|cjs|ts|mts|cts)$/;
const BUILD_SCRIPTS = new Set(["build", "typecheck", "lint"]);
const SWALLOWED_FAILURE = /\|\|\s*true$/;

const TYPESCRIPT_CODE = "next-ignore-build-errors";
const ESLINT_CODE = "next-ignore-during-builds";
const SCRIPT_CODE = "script-swallows-failure";

const TYPESCRIPT_TITLE = "Next.js config ignores TypeScript build errors";
const ESLINT_TITLE = "Next.js config ignores ESLint errors during builds";

interface FlagRule {
  container: string;
  flag: string;
  code: string;
  title: string;
}

const FLAG_RULES: readonly FlagRule[] = [
  { container: "typescript", flag: "ignoreBuildErrors", code: TYPESCRIPT_CODE, title: TYPESCRIPT_TITLE },
  { container: "eslint", flag: "ignoreDuringBuilds", code: ESLINT_CODE, title: ESLINT_TITLE },
];

function propertyNameOf(node: ts.ObjectLiteralElementLike): string | undefined {
  const name = node.name;
  if (name === undefined) return undefined;
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) {
    return name.text;
  }
  return undefined;
}

function isTrueLiteral(expression: ts.Expression): boolean {
  return unwrapExpression(expression).kind === ts.SyntaxKind.TrueKeyword;
}

function objectLiteralOf(expression: ts.Expression): ts.ObjectLiteralExpression | undefined {
  const value = unwrapExpression(expression);
  return ts.isObjectLiteralExpression(value) ? value : undefined;
}

function isNextConfig(path: string): boolean {
  return NEXT_CONFIG_NAME.test(path.slice(path.lastIndexOf("/") + 1));
}

function isPackageJson(path: string): boolean {
  return path === "package.json" || path.endsWith("/package.json");
}

function nextConfigFindings(file: ScannedFile, sourceFile: ts.SourceFile, seen: Set<string>): Finding[] {
  const findings: Finding[] = [];
  walk(sourceFile, (node) => {
    if (!ts.isObjectLiteralExpression(node)) return;
    for (const property of node.properties) {
      if (!ts.isPropertyAssignment(property)) continue;
      const containerName = propertyNameOf(property);
      const rule = FLAG_RULES.find((entry) => entry.container === containerName);
      if (rule === undefined) continue;
      const container = objectLiteralOf(property.initializer);
      if (container === undefined) continue;
      for (const flagProperty of container.properties) {
        if (!ts.isPropertyAssignment(flagProperty)) continue;
        if (propertyNameOf(flagProperty) !== rule.flag) continue;
        if (!isTrueLiteral(flagProperty.initializer)) continue;
        findings.push(
          createFinding(
            {
              check: "build-ignores-errors",
              code: rule.code,
              severity: "high",
              confidence: "certain",
              title: rule.title,
              file: file.path,
              line: lineOf(sourceFile, flagProperty),
              remediation: REMEDIATION,
            },
            seen,
          ),
        );
      }
    }
  });
  return findings;
}

function jsonRootObject(sourceFile: ts.SourceFile): ts.ObjectLiteralExpression | undefined {
  for (const statement of sourceFile.statements) {
    if (!ts.isExpressionStatement(statement)) continue;
    if (ts.isObjectLiteralExpression(statement.expression)) return statement.expression;
  }
  return undefined;
}

function packageScriptFindings(file: ScannedFile, seen: Set<string>): Finding[] {
  const findings: Finding[] = [];
  const sourceFile = ts.parseJsonText(file.path, file.text);
  const root = jsonRootObject(sourceFile);
  if (root === undefined) return findings;
  const scriptsProperty = root.properties.find(
    (property) => ts.isPropertyAssignment(property) && propertyNameOf(property) === "scripts",
  );
  if (scriptsProperty === undefined || !ts.isPropertyAssignment(scriptsProperty)) return findings;
  const scripts = objectLiteralOf(scriptsProperty.initializer);
  if (scripts === undefined) return findings;

  for (const property of scripts.properties) {
    if (!ts.isPropertyAssignment(property)) continue;
    const scriptName = propertyNameOf(property);
    if (scriptName === undefined || !BUILD_SCRIPTS.has(scriptName)) continue;
    const value = unwrapExpression(property.initializer);
    if (!ts.isStringLiteral(value) && !ts.isNoSubstitutionTemplateLiteral(value)) continue;
    if (!SWALLOWED_FAILURE.test(value.text.trimEnd())) continue;
    findings.push(
      createFinding(
        {
          check: "build-ignores-errors",
          code: SCRIPT_CODE,
          severity: "high",
          confidence: "certain",
          title: `package.json ${scriptName} script ends with "|| true"`,
          file: file.path,
          line: lineOf(sourceFile, property),
          remediation: REMEDIATION,
        },
        seen,
      ),
    );
  }
  return findings;
}

export const buildIgnoresErrorsCheck: Check = {
  id: "build-ignores-errors",
  title: "Builds that hide type, lint or script failures",
  run(ctx: ScanContext): CheckResult {
    const findings: Finding[] = [];
    const seen = new Set<string>();
    for (const file of ctx.files) {
      if (isPackageJson(file.path)) {
        findings.push(...packageScriptFindings(file, seen));
        continue;
      }
      if (!isNextConfig(file.path)) continue;
      findings.push(...nextConfigFindings(file, parseFile(file), seen));
    }
    return { findings };
  },
};
