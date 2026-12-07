import { describe, expect, test } from "bun:test";
import { runScan } from "../src/scan";
import type { Finding } from "../src/types";
import { repoRoot, runCli } from "./helpers/cli";
import { inTempDir, writeFile } from "./helpers/tmp";

const POLICY_FIRST = "add a policy for each operation the app uses, then enable RLS";
const MISSING_REASON = "no supabase/migrations directory";

function rlsFindings(findings: Finding[]): Finding[] {
  return findings.filter((finding) => finding.check === "supabase-rls");
}

function lineOfText(source: string, needle: string): number {
  return source.split("\n").findIndex((line) => line.includes(needle)) + 1;
}

function lastLineOfText(source: string, needle: string): number {
  const lines = source.split("\n");
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (lines[index].includes(needle)) return index + 1;
  }
  return -1;
}

async function scanFiles(files: Record<string, string>): Promise<{ findings: Finding[]; skipped: string[] }> {
  let captured = { findings: [] as Finding[], skipped: [] as string[] };
  await inTempDir("rls-case", async (directory) => {
    for (const [path, text] of Object.entries(files)) writeFile(directory, path, text);
    const result = await runScan(directory);
    captured = {
      findings: rlsFindings(result.findings),
      skipped: result.skipped.map((entry) => entry.name),
    };
  });
  return captured;
}

describe("criterion 17: supabase-rls reports the final state of each table", () => {
  test("criterion 17: the committed fixture reports profiles and temp_events at their final line", async () => {
    const fixture = `${repoRoot}/test/fixtures/rls`;
    const init = await Bun.file(`${fixture}/supabase/migrations/20240101000000_init.sql`).text();
    const fix = await Bun.file(`${fixture}/supabase/migrations/20240201000000_fix.sql`).text();
    const result = await runScan(fixture);
    const findings = rlsFindings(result.findings);

    expect(
      findings.map((finding) => `${finding.file}:${finding.line}`).sort(),
    ).toEqual(
      [
        `supabase/migrations/20240101000000_init.sql:${lineOfText(init, "create table if not exists public.profiles")}`,
        `supabase/migrations/20240201000000_fix.sql:${lineOfText(fix, "create table public.temp_events")}`,
      ].sort(),
    );
    for (const finding of findings) {
      expect(finding.severity).toBe("high");
      expect(finding.check).toBe("supabase-rls");
      expect(finding.remediation.startsWith(POLICY_FIRST)).toBe(true);
      expect(finding.remediation).toContain("enable row level security;");
    }
    const profiles = findings.find((finding) => finding.title.includes("public.profiles"));
    expect(profiles?.remediation).toBe(
      `${POLICY_FIRST} - e.g. alter table public.profiles enable row level security;`,
    );
    expect(result.skipped.map((entry) => entry.name)).not.toContain("supabase-rls");
  });

  test("criterion 17: enable after disable, drop without re-create and a later enable are clean", async () => {
    const first = [
      "create table public.kept_off (id int);",
      "alter table public.kept_off enable row level security;",
      "alter table public.kept_off disable row level security;",
      "",
      "create table public.dropped (id int);",
      "drop table public.dropped;",
      "",
      "create table public.old_name (id int);",
      "drop table public.old_name;",
      "create table public.old_name (id int);",
      "",
      "create table public.turned_on (id int);",
      "alter table public.turned_on enable row level security;",
      "",
      "create table public.late_disable (id int);",
      "alter table public.late_disable enable row level security;",
    ].join("\n");
    const second = [
      "alter table public.kept_off enable row level security;",
      "alter table public.late_disable disable row level security;",
    ].join("\n");

    const { findings } = await scanFiles({
      "supabase/migrations/20240101000000_first.sql": first,
      "supabase/migrations/20240201000000_second.sql": second,
    });

    expect(findings.map((finding) => `${finding.file}:${finding.line}`).sort()).toEqual(
      [
        `supabase/migrations/20240101000000_first.sql:${lastLineOfText(first, "create table public.old_name")}`,
        `supabase/migrations/20240201000000_second.sql:${lineOfText(second, "alter table public.late_disable disable")}`,
      ].sort(),
    );
    const names = findings.map((finding) => finding.remediation).join("\n");
    expect(names).toContain("alter table public.old_name enable row level security;");
    expect(names).toContain("alter table public.late_disable enable row level security;");
    expect(names).not.toContain("kept_off");
    expect(names).not.toContain("dropped");
    expect(names).not.toContain("turned_on");
  });

  test("criterion 17: quoted, schema-qualified, only-qualified and uppercase forms are recognized", async () => {
    const sql = [
      'CREATE TABLE IF NOT EXISTS "Profiles" ("id" uuid);',
      'alter table ONLY "public"."Profiles" ENABLE ROW LEVEL SECURITY;',
      "create table `notes` (id int);",
      "alter table only `notes` enable row level security;",
      "create table app.events (id int);",
      'create table "Legacy" (id int);',
      'alter table "public"."Legacy" DISABLE ROW LEVEL SECURITY;',
    ].join("\n");
    const { findings } = await scanFiles({
      "supabase/migrations/20240101000000_quoted.sql": sql,
    });

    expect(findings).toHaveLength(2);
    expect(findings.map((finding) => finding.code).sort()).toEqual(["rls-disabled", "rls-not-enabled"]);
    const byCode = new Map(findings.map((finding) => [finding.code, finding]));
    expect(byCode.get("rls-not-enabled")?.line).toBe(lineOfText(sql, "create table app.events"));
    expect(byCode.get("rls-not-enabled")?.remediation).toContain("alter table app.events enable row level security;");
    expect(byCode.get("rls-disabled")?.line).toBe(lineOfText(sql, "DISABLE ROW LEVEL SECURITY"));
    expect(byCode.get("rls-disabled")?.remediation).toContain("alter table public.legacy enable row level security;");
    expect(findings.some((finding) => finding.remediation.includes("profiles"))).toBe(false);
    expect(findings.some((finding) => finding.remediation.includes("notes"))).toBe(false);
  });

  test("criterion 17: comments are stripped and line numbers are preserved", async () => {
    const sql = [
      "-- create table public.commented (id int);",
      "create table public.real (id int); -- trailing note: alter table public.real enable row level security;",
      "-- alter table public.real enable row level security;",
    ].join("\n");
    const { findings } = await scanFiles({
      "supabase/migrations/20240101000000_comments.sql": sql,
    });

    expect(findings).toHaveLength(1);
    expect(findings[0].line).toBe(lineOfText(sql, "create table public.real"));
    expect(findings[0].remediation).toContain("alter table public.real enable row level security;");
  });

  test("criterion 17 (regression): block comments are stripped and keep their line numbers", async () => {
    const sql = [
      "create table public.block_commented (id int);",
      "/* alter table public.block_commented enable row level security; */",
      "create table public.real_enable (id int);",
      "alter table public.real_enable enable row level security;",
      "-- note: the /* here is not a block comment",
      "create table public.after_line_comment (id int);",
      "/*",
      "create table public.phantom (id int);",
      "alter table public.phantom enable row level security;",
      "create table public.nested_phantom (id int);",
      "/* nested */ create table public.still_phantom (id int); */",
      "create table public.trailing_after_block (id int);",
    ].join("\n");
    const { findings } = await scanFiles({
      "supabase/migrations/20240101000000_block_comments.sql": sql,
    });

    const expectedLines = [
      lineOfText(sql, "create table public.block_commented"),
      lineOfText(sql, "create table public.after_line_comment"),
      lineOfText(sql, "create table public.trailing_after_block"),
    ].sort((left, right) => left - right);
    expect(findings.map((finding) => finding.line).sort((left, right) => left - right)).toEqual(expectedLines);
    expect(findings.every((finding) => finding.code === "rls-not-enabled")).toBe(true);
    expect(findings.every((finding) => finding.severity === "high")).toBe(true);
    const commented = findings.find((finding) => finding.title.includes("public.block_commented"));
    expect(commented?.remediation).toContain(
      "alter table public.block_commented enable row level security;",
    );
  });

  test("criterion 17 (regression): alter table if exists enable and disable are recognized", async () => {
    const sql = [
      "create table public.protected (id int);",
      "alter table if exists public.protected enable row level security;",
      "create table public.only_protected (id int);",
      "alter table if exists only public.only_protected enable row level security;",
      "create table public.ifexists_disabled (id int);",
      "alter table if exists public.ifexists_disabled enable row level security;",
      "alter table if exists public.ifexists_disabled disable row level security;",
      "create table public.unprotected (id int);",
    ].join("\n");
    const { findings } = await scanFiles({
      "supabase/migrations/20240101000000_if_exists.sql": sql,
    });

    expect(findings.map((finding) => `${finding.code}:${finding.line}`).sort()).toEqual(
      [
        `rls-not-enabled:${lineOfText(sql, "create table public.unprotected")}`,
        `rls-disabled:${lineOfText(sql, "alter table if exists public.ifexists_disabled disable")}`,
      ].sort(),
    );
    expect(findings.some((finding) => finding.title.includes("public.protected"))).toBe(false);
    expect(findings.some((finding) => finding.title.includes("public.only_protected"))).toBe(false);
  });

  test("criterion 17: one finding per table at the last disable", async () => {
    const sql = [
      "create table public.flip (id int);",
      "alter table public.flip enable row level security;",
      "alter table public.flip disable row level security;",
      "alter table public.flip enable row level security;",
      "alter table public.flip disable row level security;",
    ].join("\n");
    const { findings } = await scanFiles({
      "supabase/migrations/20240101000000_flip.sql": sql,
    });

    const disableLines = sql
      .split("\n")
      .flatMap((line, index) => (line.includes("alter table public.flip disable") ? [index + 1] : []));
    expect(findings).toHaveLength(1);
    expect(findings[0].code).toBe("rls-disabled");
    expect(findings[0].line).toBe(disableLines[disableLines.length - 1]);
    expect(findings[0].title).toContain("public.flip");
  });

  test("criterion 17: a later file that enables clears an earlier disable", async () => {
    const early = [
      "create table public.table_a (id int);",
      "alter table public.table_a enable row level security;",
      "create table public.table_b (id int);",
      "alter table public.table_b disable row level security;",
    ].join("\n");
    const late = [
      "alter table public.table_b enable row level security;",
    ].join("\n");
    const { findings } = await scanFiles({
      "supabase/migrations/20240101000000_early.sql": early,
      "supabase/migrations/20240201000000_late.sql": late,
    });
    expect(findings).toHaveLength(0);
  });
});

describe("criterion 18: a missing migrations directory is Not verified", () => {
  test("criterion 18: no supabase/migrations directory returns the exact skipped entry and no finding", async () => {
    await inTempDir("rls-missing", async (directory) => {
      writeFile(directory, "src/index.ts", "export const ok = true;\n");
      const result = await runScan(directory);
      expect(rlsFindings(result.findings)).toHaveLength(0);
      expect(result.skipped).toContainEqual({ name: "supabase-rls", reason: MISSING_REASON });
    });
  });

  test("criterion 18 (negative): a migrations directory without .sql is verified clean", async () => {
    await inTempDir("rls-empty", async (directory) => {
      writeFile(directory, "supabase/migrations/README.md", "no migrations yet\n");
      const result = await runScan(directory);
      expect(rlsFindings(result.findings)).toHaveLength(0);
      expect(result.skipped.some((entry) => entry.name === "supabase-rls")).toBe(false);
    });
  });

  test("criterion 18: the Markdown report renders the Not verified line", () => {
    const run = runCli(["test/fixtures/clean"]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("## Not verified");
    expect(run.stdout).toContain(`- supabase-rls: ${MISSING_REASON}`);
  });

  test("criterion 17: the Markdown report shows the policy warning before the enable statement", () => {
    const run = runCli(["test/fixtures/rls"]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain(`- remediation: ${POLICY_FIRST} - e.g. alter table public.profiles enable row level security;`);
    expect(run.stdout).not.toContain("- remediation: alter table public.profiles enable row level security;");
  });
});

describe("supabase-rls registration", () => {
  test("criterion 17: every finding carries a relative migration path and a line >= 1", async () => {
    const result = await runScan(`${repoRoot}/test/fixtures/rls`);
    const findings = rlsFindings(result.findings);
    expect(findings.length).toBeGreaterThan(0);
    for (const finding of findings) {
      expect(finding.file.startsWith("supabase/migrations/")).toBe(true);
      expect(finding.file.startsWith("/")).toBe(false);
      expect(Number.isInteger(finding.line)).toBe(true);
      expect(finding.line).toBeGreaterThanOrEqual(1);
    }
  });
});