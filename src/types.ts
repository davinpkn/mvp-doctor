export const TOOL_NAME = "mvp-doctor";
export const TOOL_VERSION = "0.1.0";
export const SCHEMA_VERSION = 1;

export type Severity = "critical" | "high" | "medium" | "low" | "info";

export const SEVERITIES: readonly Severity[] = ["critical", "high", "medium", "low", "info"];

export function severityRank(severity: Severity): number {
  return SEVERITIES.indexOf(severity);
}

export type CheckId =
  | "secrets"
  | "supabase-rls"
  | "privileged-client"
  | "unbounded-reads"
  | "n-plus-one"
  | "build-ignores-errors"
  | "input-validation"
  | "llm-cost";

export interface Finding {
  id: string;
  check: CheckId;
  code: string;
  severity: Severity;
  confidence: "certain" | "likely";
  title: string;
  file: string;
  line: number;
  column?: number;
  evidence?: string;
  remediation: string;
}

export interface SkippedCheck {
  name: string;
  reason: string;
}

export interface ScannedFile {
  path: string;
  text: string;
  ast?: unknown;
}

export interface ScanNotes {
  filesScanned: number;
  skippedPaths: number;
  details: string[];
}

export type EnvTracking =
  | { status: "tracked" }
  | { status: "untracked" }
  | { status: "unknown"; reason: string };

export interface ScanContext {
  root: string;
  files: ScannedFile[];
  notes: ScanNotes;
  skipped: SkippedCheck[];
  envTracking: EnvTracking | null;
  exists(relPath: string): boolean;
  list(relDir: string): string[];
  read(relPath: string): string | undefined;
  isSymlink(relPath: string): boolean;
  importsOf(file: ScannedFile): string[];
}

export interface CheckResult {
  findings: Finding[];
  skipped?: SkippedCheck[];
}

export interface Check {
  id: CheckId;
  title: string;
  run(ctx: ScanContext): CheckResult;
}

export interface ScanResult {
  findings: Finding[];
  skipped: SkippedCheck[];
  notes: ScanNotes;
}

export interface FindingInput {
  check: CheckId;
  code: string;
  severity: Severity;
  confidence: "certain" | "likely";
  title: string;
  file: string;
  line: number;
  column?: number;
  evidence?: string;
  remediation: string;
}

const WINDOWS_DRIVE = /^[A-Za-z]:/;

export function assertFindingLocation(file: string, line: number): void {
  if (typeof file !== "string" || file.length === 0) {
    throw new Error("finding file must be a non-empty relative path");
  }
  if (file.startsWith("/") || WINDOWS_DRIVE.test(file)) {
    throw new Error(`finding file must be relative, got absolute path: ${file}`);
  }
  if (file.startsWith("./")) {
    throw new Error(`finding file must not start with "./": ${file}`);
  }
  if (file.includes("\\")) {
    throw new Error(`finding file must use posix separators: ${file}`);
  }
  if (file.split("/").includes("..")) {
    throw new Error(`finding file must not escape the root: ${file}`);
  }
  if (!Number.isInteger(line) || line < 1) {
    throw new Error(`finding line must be an integer >= 1, got ${line}`);
  }
}

export function createFinding(input: FindingInput, seen?: Set<string>): Finding {
  assertFindingLocation(input.file, input.line);
  const baseId = `${input.check}:${input.code}:${input.file}:${input.line}`;
  let id = baseId;
  let counter = 2;
  while (seen?.has(id) === true) {
    id = `${baseId}:${counter}`;
    counter += 1;
  }
  seen?.add(id);
  return {
    id,
    check: input.check,
    code: input.code,
    severity: input.severity,
    confidence: input.confidence,
    title: input.title,
    file: input.file,
    line: input.line,
    ...(input.column === undefined ? {} : { column: input.column }),
    ...(input.evidence === undefined ? {} : { evidence: input.evidence }),
    remediation: input.remediation,
  };
}
