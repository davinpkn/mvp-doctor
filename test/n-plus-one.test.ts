import { describe, expect, test } from "bun:test";
import { runScan } from "../src/scan";
import type { Finding } from "../src/types";
import { repoRoot, runCli } from "./helpers/cli";
import { inTempDir, writeFile } from "./helpers/tmp";

const nPlusOneFixture = repoRoot + "/test/fixtures/n-plus-one";

function nPlusOneFindings(findings: Finding[]): Finding[] {
  return findings.filter((finding) => finding.check === "n-plus-one").sort((left, right) => left.line - right.line);
}

function lineOfText(source: string, needle: string): number {
  return source.split("\n").findIndex((line) => line.includes(needle)) + 1;
}

async function scanFiles(files: Record<string, string>): Promise<Finding[]> {
  let captured: Finding[] = [];
  await inTempDir("n-plus-one-case", async (directory) => {
    for (const [path, text] of Object.entries(files)) writeFile(directory, path, text);
    const result = await runScan(directory);
    captured = nPlusOneFindings(result.findings);
  });
  return captured;
}

function readFixture(path: string): Promise<string> {
  return Bun.file(nPlusOneFixture + "/" + path).text();
}

describe("criterion 25: database calls inside loops and async callbacks", () => {
  test("criterion 25: the fixture reports every loop shape and both async callback shapes", async () => {
    const source = await readFixture("src/loops.ts");
    const result = await runScan(nPlusOneFixture);
    const findings = nPlusOneFindings(result.findings);

    expect(findings.map((finding) => finding.line + ":" + finding.code)).toEqual([
      lineOfText(source, "for (const userId of ids)") + ":query-in-loop",
      lineOfText(source, "for (const title of titles)") + ":query-in-loop",
      lineOfText(source, "for (let index = 0; index < count; index += 1)") + ":query-in-loop",
      lineOfText(source, "while (position < ids.length)") + ":query-in-loop",
      lineOfText(source, "ids.forEach(async (id) => {") + ":query-in-async-callback",
      lineOfText(source, "ids.map(async (id) => {") + ":query-in-async-callback",
    ]);
  });

  test("criterion 25 (negative): loops with only in-memory work produce no finding", async () => {
    const source = await readFixture("src/loops.ts");
    const result = await runScan(nPlusOneFixture);
    const lines = nPlusOneFindings(result.findings).map((finding) => finding.line);

    expect(lines).not.toContain(lineOfText(source, "for (const labelId of ids)"));
    expect(lines).not.toContain(lineOfText(source, "for (const copyId of ids)"));
    expect(lines).not.toContain(lineOfText(source, "ids.map((id) => id * 2)"));
    expect(lines).not.toContain(lineOfText(source, "ids.map(async (id) => id * 2)"));
    expect(lines).toHaveLength(6);
  });

  test("criterion 25: each finding is medium, certain, relative and at the loop or callback line", async () => {
    const result = await runScan(nPlusOneFixture);
    const findings = nPlusOneFindings(result.findings);

    expect(findings).toHaveLength(6);
    const ids = new Set<string>();
    for (const finding of findings) {
      expect(finding.check).toBe("n-plus-one");
      expect(finding.severity).toBe("medium");
      expect(finding.confidence).toBe("certain");
      expect(finding.file).toBe("src/loops.ts");
      expect(Number.isInteger(finding.line)).toBe(true);
      expect(finding.line).toBeGreaterThanOrEqual(1);
      expect(ids.has(finding.id)).toBe(false);
      ids.add(finding.id);
    }
  });

  test("criterion 25: one finding per loop even with two database calls, through the client alias", async () => {
    const source = [
      "async function load(ids: number[]) {",
      "  for (const id of ids) {",
      "    await prisma.user.findUnique({ where: { id } });",
      "    await client.user.create({ data: { id } });",
      "  }",
      "}",
    ].join("\n");
    const findings = await scanFiles({ "src/load.ts": source });

    expect(findings).toHaveLength(1);
    expect(findings[0].line).toBe(lineOfText(source, "for (const id of ids)"));
    expect(findings[0].code).toBe("query-in-loop");
  });

  test("criterion 25: a Prisma call through a tx alias inside a loop is reported", async () => {
    const source = [
      "async function load(tx: any, ids: number[]) {",
      "  for (const id of ids) {",
      "    await tx.post.create({ data: { id } });",
      "  }",
      "}",
    ].join("\n");
    const findings = await scanFiles({ "src/load.ts": source });

    expect(findings).toHaveLength(1);
    expect(findings[0].line).toBe(lineOfText(source, "for (const id of ids)"));
  });

  test("criterion 25: a for...in loop is covered as a for loop", async () => {
    const source = [
      "async function load(buckets: Record<string, number[]>) {",
      "  for (const key in buckets) {",
      "    await prisma.user.findMany({ where: { id: buckets[key][0] } });",
      "  }",
      "}",
    ].join("\n");
    const findings = await scanFiles({ "src/load.ts": source });

    expect(findings).toHaveLength(1);
    expect(findings[0].line).toBe(lineOfText(source, "for (const key in buckets)"));
  });

  test("criterion 25 (negative): a synchronous forEach callback is not the async shape", async () => {
    const source = [
      "function run(ids: number[]) {",
      "  ids.forEach((id) => {",
      "    void prisma.user.findMany({ where: { id } });",
      "  });",
      "}",
    ].join("\n");
    expect(await scanFiles({ "src/run.ts": source })).toHaveLength(0);
  });

  test("criterion 25: an async function expression used with map is reported", async () => {
    const source = [
      "function run(ids: number[]) {",
      "  ids.map(async function (id) {",
      "    return prisma.user.findUnique({ where: { id } });",
      "  });",
      "}",
    ].join("\n");
    const findings = await scanFiles({ "src/run.ts": source });

    expect(findings).toHaveLength(1);
    expect(findings[0].line).toBe(lineOfText(source, "ids.map(async function (id) {"));
  });

  test("criterion 25: a multiline map points at the async callback line", async () => {
    const source = [
      "async function run(ids: number[]) {",
      "  await Promise.all(",
      "    ids.map(",
      "      async (id) => {",
      "        return prisma.user.findUnique({ where: { id } });",
      "      },",
      "    ),",
      "  );",
      "}",
    ].join("\n");
    const findings = await scanFiles({ "src/run.ts": source });

    expect(findings).toHaveLength(1);
    expect(findings[0].line).toBe(lineOfText(source, "async (id) => {"));
  });

  test("criterion 25 (negative): Array.from in a loop is not a Supabase from call", async () => {
    const source = [
      "function copy(ids: number[]) {",
      "  const copies: number[][] = [];",
      "  for (const id of ids) {",
      "    copies.push(Array.from({ length: id }));",
      "  }",
      "  return copies;",
      "}",
    ].join("\n");
    expect(await scanFiles({ "src/copy.ts": source })).toHaveLength(0);
  });

  test("the CLI reports n-plus-one on the committed fixture and exits 0", () => {
    const run = runCli(["test/fixtures/n-plus-one"]);

    expect(run.exitCode).toBe(0);
    expect(run.stderr).toBe("");
    expect(run.stdout).toContain("### [medium] query-in-loop: Database call inside a loop");
    expect(run.stdout).toContain("### [medium] query-in-async-callback: Database call inside an async callback");
    expect(run.stdout).toContain("- check: n-plus-one");
  });
});
