import {
  assertFindingLocation,
  SCHEMA_VERSION,
  severityRank,
  TOOL_NAME,
  TOOL_VERSION,
} from "./types";
import type { CheckId, Finding, ScanNotes, Severity, SkippedCheck } from "./types";

export interface IgnoredFinding {
  finding: Finding;
  reason: string;
}

export interface ReportSummary {
  critical: number;
  high: number;
  medium: number;
  low: number;
  info: number;
  total: number;
  ignored: number;
  disabled: number;
}

export interface Report {
  schemaVersion: number;
  tool: { name: string; version: string };
  summary: ReportSummary;
  findings: Finding[];
  skippedChecks: SkippedCheck[];
  ignoredFindings: IgnoredFinding[];
  generatedAt: string;
  target: string;
  scanNotes: ScanNotes;
  disabledChecks: CheckId[];
}

export interface ReportInput {
  findings: Finding[];
  notes: ScanNotes;
  target: string;
  skippedChecks?: SkippedCheck[];
  ignoredFindings?: IgnoredFinding[];
  disabled?: CheckId[];
  generatedAt?: Date;
}

const SEVERITY_COLORS: Record<Severity, string> = {
  critical: "\u001b[31m",
  high: "\u001b[33m",
  medium: "\u001b[36m",
  low: "\u001b[32m",
  info: "\u001b[90m",
};
const RESET = "\u001b[0m";

function compareStrings(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export function sortFindings(findings: Finding[]): Finding[] {
  return [...findings].sort((left, right) => {
    const bySeverity = severityRank(left.severity) - severityRank(right.severity);
    if (bySeverity !== 0) return bySeverity;
    const byFile = compareStrings(left.file, right.file);
    if (byFile !== 0) return byFile;
    if (left.line !== right.line) return left.line - right.line;
    const byCheck = compareStrings(left.check, right.check);
    if (byCheck !== 0) return byCheck;
    const byCode = compareStrings(left.code, right.code);
    if (byCode !== 0) return byCode;
    return compareStrings(left.id, right.id);
  });
}

export function summarize(
  findings: Finding[],
  ignored: number,
  disabled: number,
): ReportSummary {
  const summary: ReportSummary = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    info: 0,
    total: findings.length,
    ignored,
    disabled,
  };
  for (const finding of findings) summary[finding.severity] += 1;
  return summary;
}

export function buildReport(input: ReportInput): Report {
  const findings = sortFindings(input.findings);
  const ignoredFindings = input.ignoredFindings ?? [];
  const disabled = input.disabled ?? [];
  return {
    schemaVersion: SCHEMA_VERSION,
    tool: { name: TOOL_NAME, version: TOOL_VERSION },
    summary: summarize(findings, ignoredFindings.length, disabled.length),
    findings,
    skippedChecks: input.skippedChecks ?? [],
    ignoredFindings,
    generatedAt: (input.generatedAt ?? new Date()).toISOString(),
    target: input.target,
    scanNotes: input.notes,
    disabledChecks: disabled,
  };
}

function assertReportLocations(report: Report): void {
  for (const finding of report.findings) assertFindingLocation(finding.file, finding.line);
  for (const ignored of report.ignoredFindings) assertFindingLocation(ignored.finding.file, ignored.finding.line);
}

function findingBlock(finding: Finding, color: boolean): string {
  const label = `[${finding.severity}]`;
  const heading = color
    ? `### ${SEVERITY_COLORS[finding.severity]}${label}${RESET} ${finding.code}: ${finding.title}`
    : `### ${label} ${finding.code}: ${finding.title}`;
  const lines = [
    heading,
    `- check: ${finding.check}`,
    `- code: ${finding.code}`,
    `- file: ${finding.file}`,
    `- line: ${finding.line}`,
    `- confidence: ${finding.confidence}`,
  ];
  if (finding.evidence !== undefined) lines.push(`- evidence: ${finding.evidence}`);
  lines.push(`- remediation: ${finding.remediation}`);
  return lines.join("\n");
}

function summarySection(summary: ReportSummary): string {
  return [
    "## Summary",
    `- critical: ${summary.critical}`,
    `- high: ${summary.high}`,
    `- medium: ${summary.medium}`,
    `- low: ${summary.low}`,
    `- info: ${summary.info}`,
    `- total: ${summary.total}`,
    `- ignored: ${summary.ignored}`,
    `- disabled: ${summary.disabled}`,
  ].join("\n");
}

export function renderMarkdown(report: Report, options: { color?: boolean } = {}): string {
  assertReportLocations(report);
  const color = options.color === true;
  const sections: string[] = [summarySection(report.summary)];

  if (report.findings.length === 0) {
    sections.push("## Findings\nNo findings");
  } else {
    sections.push(`## Findings\n\n${report.findings.map((finding) => findingBlock(finding, color)).join("\n\n")}`);
  }

  if (report.ignoredFindings.length > 0) {
    const blocks = report.ignoredFindings.map((ignored) => `${findingBlock(ignored.finding, color)}\n- reason: ${ignored.reason}`);
    sections.push(`## Ignored findings\n\n${blocks.join("\n\n")}`);
  }

  if (report.disabledChecks.length > 0) {
    const lines = report.disabledChecks.map((check) => `- ${check}`);
    sections.push(`## Disabled by config\n${lines.join("\n")}`);
  }

  if (report.skippedChecks.length > 0) {
    const lines = report.skippedChecks.map((skipped) => `- ${skipped.name}: ${skipped.reason}`);
    sections.push(`## Not verified\n${lines.join("\n")}`);
  }

  const notes = [
    "## Scan notes",
    `- files scanned: ${report.scanNotes.filesScanned}`,
    `- skipped paths: ${report.scanNotes.skippedPaths}`,
    ...report.scanNotes.details.map((detail) => `- ${detail}`),
  ];
  sections.push(notes.join("\n"));

  return `${sections.join("\n\n")}\n`;
}

export function renderJson(report: Report): string {
  assertReportLocations(report);
  const json = {
    schemaVersion: report.schemaVersion,
    tool: report.tool,
    summary: report.summary,
    findings: report.findings,
    skippedChecks: report.skippedChecks,
    ignoredFindings: report.ignoredFindings,
    generatedAt: report.generatedAt,
    target: report.target,
    scanNotes: report.scanNotes,
  };
  return `${JSON.stringify(json, null, 2)}\n`;
}
