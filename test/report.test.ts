import { describe, expect, test } from "bun:test";
import { buildReport, renderJson, renderMarkdown, sortFindings } from "../src/report";
import { createFinding } from "../src/types";
import type { Finding, ScanNotes, Severity } from "../src/types";

const NOTES: ScanNotes = {
  filesScanned: 3,
  skippedPaths: 2,
  details: ["excluded directory: node_modules", "skipped symlink: link.ts"],
};

function finding(severity: Severity, file: string, line: number, code = "rule"): Finding {
  return createFinding({
    check: "secrets",
    code,
    severity,
    confidence: "certain",
    title: `title for ${code}`,
    file,
    line,
    remediation: "remediate it",
  });
}

describe("report contract", () => {
  test("JSON key order and the tool header follow the contract", () => {
    const report = buildReport({
      findings: [finding("critical", "src/config.ts", 3, "openai-key")],
      notes: NOTES,
      target: "/abs/target",
      generatedAt: new Date("2026-12-07T00:00:00.000Z"),
    });
    const parsed = JSON.parse(renderJson(report)) as Record<string, unknown>;
    expect(Object.keys(parsed)).toEqual([
      "schemaVersion",
      "tool",
      "summary",
      "findings",
      "skippedChecks",
      "ignoredFindings",
      "generatedAt",
      "target",
      "scanNotes",
    ]);
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.tool).toEqual({ name: "mvp-doctor", version: "0.1.1" });
    expect(parsed.generatedAt).toBe("2026-12-07T00:00:00.000Z");
    expect(parsed.target).toBe("/abs/target");
    expect(Array.isArray(parsed.findings)).toBe(true);
    expect(parsed.skippedChecks).toEqual([]);
    expect(parsed.ignoredFindings).toEqual([]);
  });

  test("the summary counts every severity, the total, ignored and disabled", () => {
    const report = buildReport({
      findings: [finding("critical", "a.ts", 1, "a"), finding("high", "b.ts", 1, "b"), finding("high", "c.ts", 1, "c")],
      notes: NOTES,
      target: "/x",
      ignoredFindings: [{ finding: finding("low", "d.ts", 1, "d"), reason: "accepted" }],
      disabled: ["supabase-rls"],
    });
    expect(report.summary).toEqual({
      critical: 1,
      high: 2,
      medium: 0,
      low: 0,
      info: 0,
      total: 3,
      ignored: 1,
      disabled: 1,
    });
  });

  test("Markdown sections appear in contract order with the expected labels", () => {
    const report = buildReport({
      findings: [finding("critical", "src/config.ts", 3, "openai-key")],
      notes: NOTES,
      target: "/x",
      skippedChecks: [{ name: "git tracked status", reason: "target is not a git repository" }],
    });
    const markdown = renderMarkdown(report);
    const positions = ["## Summary", "## Findings", "## Not verified", "## Scan notes"].map((heading) =>
      markdown.indexOf(heading),
    );
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((left, right) => left - right));
    expect(markdown).toContain("### [critical] openai-key: title for openai-key");
    expect(markdown).toContain("- check: secrets");
    expect(markdown).toContain("- code: openai-key");
    expect(markdown).toContain("- file: src/config.ts");
    expect(markdown).toContain("- line: 3");
    expect(markdown).toContain("- confidence: certain");
    expect(markdown).toContain("- remediation: remediate it");
    expect(markdown).toContain("- files scanned: 3");
    expect(markdown).toContain("- skipped paths: 2");
    expect(markdown).toContain("- excluded directory: node_modules");
  });

  test("criterion 15: an empty report prints No findings and omits the Not verified section", () => {
    const report = buildReport({ findings: [], notes: { filesScanned: 0, skippedPaths: 0, details: [] }, target: "/x" });
    const markdown = renderMarkdown(report);
    expect(markdown).toContain("## Findings\nNo findings");
    expect(markdown).not.toContain("## Not verified");
    expect(markdown).not.toContain("## Ignored findings");
    expect(markdown).not.toContain("## Disabled by config");
  });

  test("criterion 8: Not verified renders one name and reason line per skipped check", () => {
    const report = buildReport({
      findings: [],
      notes: NOTES,
      target: "/x",
      skippedChecks: [
        { name: "git tracked status", reason: "target is not a git repository" },
        { name: ".gitignore is a symlink", reason: "the root .gitignore is a symlink, so it was not read" },
      ],
    });
    const markdown = renderMarkdown(report);
    expect(markdown).toContain("- git tracked status: target is not a git repository");
    expect(markdown).toContain("- .gitignore is a symlink: the root .gitignore is a symlink, so it was not read");
  });

  test("ignored findings render a reason and count in the summary", () => {
    const report = buildReport({
      findings: [],
      notes: NOTES,
      target: "/x",
      ignoredFindings: [{ finding: finding("high", "src/a.ts", 2, "openai-key"), reason: "accepted risk" }],
    });
    expect(report.summary.ignored).toBe(1);
    const markdown = renderMarkdown(report);
    expect(markdown).toContain("## Ignored findings");
    expect(markdown).toContain("- reason: accepted risk");
    const parsed = JSON.parse(renderJson(report)) as { ignoredFindings: Array<{ reason: string }> };
    expect(parsed.ignoredFindings[0]?.reason).toBe("accepted risk");
  });

  test("disabled checks render one id per line and stay out of the JSON contract", () => {
    const report = buildReport({ findings: [], notes: NOTES, target: "/x", disabled: ["supabase-rls"] });
    expect(report.summary.disabled).toBe(1);
    expect(renderMarkdown(report)).toContain("## Disabled by config\n- supabase-rls");
    const parsed = JSON.parse(renderJson(report)) as Record<string, unknown>;
    expect(parsed.disabledChecks).toBeUndefined();
    expect((parsed.summary as { disabled: number }).disabled).toBe(1);
  });

  test("findings sort by severity, file, line, check and code", () => {
    const report = buildReport({
      findings: [
        finding("medium", "b.ts", 2, "x"),
        finding("critical", "b.ts", 9, "y"),
        finding("high", "a.ts", 3, "z"),
        finding("critical", "a.ts", 4, "w"),
        finding("info", "a.ts", 1, "v"),
        finding("low", "a.ts", 1, "u"),
      ],
      notes: NOTES,
      target: "/x",
    });
    expect(report.findings.map((entry) => `${entry.severity}:${entry.file}:${entry.line}:${entry.code}`)).toEqual([
      "critical:a.ts:4:w",
      "critical:b.ts:9:y",
      "high:a.ts:3:z",
      "medium:b.ts:2:x",
      "low:a.ts:1:u",
      "info:a.ts:1:v",
    ]);
  });

  test("sortFindings does not mutate its input", () => {
    const input = [finding("medium", "b.ts", 2, "x"), finding("critical", "a.ts", 1, "y")];
    const copy = [...input];
    sortFindings(input);
    expect(input).toEqual(copy);
  });

  test("color is opt-in for Markdown and never present in JSON", () => {
    const report = buildReport({
      findings: [finding("critical", "src/a.ts", 1, "openai-key")],
      notes: NOTES,
      target: "/x",
    });
    expect(renderMarkdown(report, { color: true })).toContain("\u001b[31m");
    expect(renderMarkdown(report)).not.toContain("\u001b[");
    expect(renderJson(report)).not.toContain("\u001b[");
  });

  test("the Markdown renderer ends with exactly one newline", () => {
    const report = buildReport({ findings: [], notes: NOTES, target: "/x" });
    const markdown = renderMarkdown(report);
    expect(markdown.endsWith("\n")).toBe(true);
    expect(markdown.endsWith("\n\n")).toBe(false);
  });
});
