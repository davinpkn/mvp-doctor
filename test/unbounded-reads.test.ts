import { describe, expect, test } from "bun:test";
import { runScan } from "../src/scan";
import type { Finding } from "../src/types";
import { repoRoot, runCli } from "./helpers/cli";
import { inTempDir, writeFile } from "./helpers/tmp";

const queriesFixture = repoRoot + "/test/fixtures/queries";

function unboundedFindings(findings: Finding[]): Finding[] {
  return findings
    .filter((finding) => finding.check === "unbounded-reads")
    .sort((left, right) => left.line - right.line);
}

function findingsInFile(findings: Finding[], file: string): Finding[] {
  return unboundedFindings(findings).filter((finding) => finding.file === file);
}

function lineOfText(source: string, needle: string): number {
  return source.split("\n").findIndex((line) => line.includes(needle)) + 1;
}

async function scanFiles(files: Record<string, string>): Promise<Finding[]> {
  let captured: Finding[] = [];
  await inTempDir("unbounded-reads-case", async (directory) => {
    for (const [path, text] of Object.entries(files)) writeFile(directory, path, text);
    const result = await runScan(directory);
    captured = unboundedFindings(result.findings);
  });
  return captured;
}

function readFixture(path: string): Promise<string> {
  return Bun.file(queriesFixture + "/" + path).text();
}

describe("criterion 22: Supabase read chains without a limit", () => {
  test("criterion 22: the fixture reports select('*'), select('id, email') and select() at the .from line", async () => {
    const source = await readFixture("src/supabase.ts");
    const result = await runScan(queriesFixture);
    const findings = findingsInFile(result.findings, "src/supabase.ts");

    expect(findings.map((finding) => finding.line + ":" + finding.code)).toEqual([
      lineOfText(source, 'const { data } = await supabase.from("posts").select("*");') +
        ":supabase-select-without-limit",
      lineOfText(source, 'supabase.from("posts").select("id, email");') + ":supabase-select-without-limit",
      lineOfText(source, 'supabase.from("posts").select();') + ":supabase-select-without-limit",
    ]);
  });

  test("criterion 22 (negative): limit, range, single and maybeSingle each suppress the finding", async () => {
    const source = await readFixture("src/supabase.ts");
    const result = await runScan(queriesFixture);
    const lines = findingsInFile(result.findings, "src/supabase.ts").map((finding) => finding.line);

    expect(lines).not.toContain(lineOfText(source, ".limit(20);"));
    expect(lines).not.toContain(lineOfText(source, ".range(0, 20);"));
    expect(lines).not.toContain(lineOfText(source, '.eq("id", 1).single();'));
    expect(lines).not.toContain(lineOfText(source, '.order("id").maybeSingle();'));
    expect(lines).toHaveLength(3);

    const covered = [
      "async function covered(supabase: any) {",
      '  await supabase.from("a").select("id, email").range(0, 10);',
      '  await supabase.from("b").select().single();',
      '  await supabase.from("c").select().maybeSingle();',
      '  await supabase.from("d").select().limit(10);',
      "}",
    ].join("\n");
    expect(await scanFiles({ "src/covered.ts": covered })).toHaveLength(0);
  });

  test("criterion 22 (negative): from(...) without select is not a read", async () => {
    const source = await readFixture("src/supabase.ts");
    const result = await runScan(queriesFixture);
    const lines = findingsInFile(result.findings, "src/supabase.ts").map((finding) => finding.line);

    expect(lines).not.toContain(lineOfText(source, 'supabase.from("posts").insert({ title: "hello" })'));
    expect(lines).not.toContain(lineOfText(source, 'supabase.from("posts").delete()'));
  });

  test("criterion 22: the finding points at the .from line, not the .select line", async () => {
    const source = [
      "async function load(supabase: any) {",
      "  const { data } = await supabase",
      '    .from("posts")',
      '    .select("id, email")',
      '    .eq("published", true);',
      "  return data;",
      "}",
    ].join("\n");
    const findings = await scanFiles({ "src/load.ts": source });

    expect(findings).toHaveLength(1);
    expect(findings[0].line).toBe(lineOfText(source, '.from("posts")'));
    expect(findings[0].line).not.toBe(lineOfText(source, '.select("id, email")'));
  });

  test("criterion 22 (negative): a limit or range after .eq or .order suppresses the finding", async () => {
    const source = [
      "async function load(supabase: any) {",
      '  await supabase.from("a").select("*").eq("id", 1).limit(20);',
      '  await supabase.from("b").select("*").order("id").range(0, 20);',
      "}",
    ].join("\n");
    expect(await scanFiles({ "src/load.ts": source })).toHaveLength(0);
  });

  test("criterion 22: an insert().select() chain is a write, not an unbounded read", async () => {
    const source = [
      "async function write(supabase: any) {",
      '  await supabase.from("posts").insert({ title: "x" }).select();',
      "}",
    ].join("\n");
    expect(await scanFiles({ "src/write.ts": source })).toHaveLength(0);
  });
});

describe("criterion 23: Prisma findMany without take", () => {
  test("criterion 23: the fixture reports findMany without take at the findMany line", async () => {
    const source = await readFixture("src/prisma.ts");
    const result = await runScan(queriesFixture);
    const findings = findingsInFile(result.findings, "src/prisma.ts");

    expect(findings.map((finding) => finding.line + ":" + finding.code)).toEqual([
      lineOfText(source, "return prisma.post.findMany({ where: { published: true } });") +
        ":prisma-find-many-without-take",
      lineOfText(source, "return prisma.post.findMany();") + ":prisma-find-many-without-take",
    ]);
  });

  test("criterion 23 (negative): take suppresses the finding and findUnique is out of scope", async () => {
    const source = await readFixture("src/prisma.ts");
    const result = await runScan(queriesFixture);
    const lines = findingsInFile(result.findings, "src/prisma.ts").map((finding) => finding.line);

    expect(lines).not.toContain(lineOfText(source, "take: 20"));
    expect(lines).not.toContain(lineOfText(source, "findUnique"));
    expect(lines).toHaveLength(2);
  });

  test("criterion 23: any take property suppresses, and a missing argument reports", async () => {
    const source = [
      "const a = prisma.post.findMany({ where: { published: true }, take: 5 });",
      "const take = 10;",
      "const b = prisma.post.findMany({ take });",
      "const c = prisma.post.findMany();",
      'const d = prisma.post.findMany({ orderBy: { id: "asc" } });',
    ].join("\n");
    const findings = await scanFiles({ "src/prisma.ts": source });

    expect(findings.map((finding) => finding.line)).toEqual([
      lineOfText(source, "const c = prisma.post.findMany();"),
      lineOfText(source, 'orderBy: { id: "asc" }'),
    ]);
  });

  test("criterion 23: a non-literal argument is not judged", async () => {
    const source = [
      "const query = { where: { published: true } };",
      "const rows = prisma.post.findMany(query);",
    ].join("\n");
    expect(await scanFiles({ "src/prisma.ts": source })).toHaveLength(0);
  });

  test("criterion 23: a multiline call points at the findMany line", async () => {
    const source = [
      "const rows = await prisma.post",
      "  .findMany({",
      "    where: { published: true },",
      "  });",
    ].join("\n");
    const findings = await scanFiles({ "src/prisma.ts": source });

    expect(findings).toHaveLength(1);
    expect(findings[0].line).toBe(lineOfText(source, ".findMany({"));
  });
});

describe("criterion 24: Drizzle select().from() without limit", () => {
  test("criterion 24: the fixture reports both select shapes at the .from line", async () => {
    const source = await readFixture("src/drizzle.ts");
    const result = await runScan(queriesFixture);
    const findings = findingsInFile(result.findings, "src/drizzle.ts");

    expect(findings.map((finding) => finding.line + ":" + finding.code)).toEqual([
      lineOfText(source, "return db.select().from(posts);") + ":drizzle-select-without-limit",
      lineOfText(source, "return db.select({ id: posts.id }).from(posts);") + ":drizzle-select-without-limit",
      lineOfText(source, "return db.select().from(posts).where(eq(posts.published, true));") +
        ":drizzle-select-without-limit",
    ]);
  });

  test("criterion 24 (negative): .limit(20) anywhere after .from suppresses the finding", async () => {
    const source = await readFixture("src/drizzle.ts");
    const result = await runScan(queriesFixture);
    const lines = findingsInFile(result.findings, "src/drizzle.ts").map((finding) => finding.line);

    expect(lines).not.toContain(lineOfText(source, ".limit(20)"));
    expect(lines).toHaveLength(3);
  });

  test("criterion 24 (negative): a limit after .where and after a projected select suppresses it", async () => {
    const source = [
      "const a = db.select().from(posts).where(eq(posts.id, 1)).limit(10);",
      "const b = db.select({ id: posts.id }).from(posts).limit(10);",
    ].join("\n");
    expect(await scanFiles({ "src/drizzle.ts": source })).toHaveLength(0);
  });

  test("criterion 24: a multiline chain points at the .from line, not the .select line", async () => {
    const source = ["const rows = db", "  .select()", "  .from(posts)", "  .where(eq(posts.id, 1));"].join(
      "\n",
    );
    const findings = await scanFiles({ "src/drizzle.ts": source });

    expect(findings).toHaveLength(1);
    expect(findings[0].line).toBe(lineOfText(source, ".from(posts)"));
    expect(findings[0].line).not.toBe(lineOfText(source, ".select()"));
  });
});

describe("unbounded-reads registration", () => {
  test("every fixture finding is a medium certain finding with a relative path, a line >= 1 and a unique id", async () => {
    const result = await runScan(queriesFixture);
    const findings = unboundedFindings(result.findings);

    expect(findings).toHaveLength(8);
    const ids = new Set<string>();
    for (const finding of findings) {
      expect(finding.check).toBe("unbounded-reads");
      expect(finding.severity).toBe("medium");
      expect(finding.confidence).toBe("certain");
      expect(finding.file.startsWith("/")).toBe(false);
      expect(finding.file.startsWith("./")).toBe(false);
      expect(Number.isInteger(finding.line)).toBe(true);
      expect(finding.line).toBeGreaterThanOrEqual(1);
      expect(ids.has(finding.id)).toBe(false);
      ids.add(finding.id);
    }
  });

  test("the CLI reports unbounded-reads on the committed fixture and exits 0", () => {
    const run = runCli(["test/fixtures/queries"]);

    expect(run.exitCode).toBe(0);
    expect(run.stderr).toBe("");
    expect(run.stdout).toContain(
      "### [medium] supabase-select-without-limit: Supabase query selects rows without a limit",
    );
    expect(run.stdout).toContain("- check: unbounded-reads");
    expect(run.stdout).toContain("- file: src/supabase.ts");
  });
});
