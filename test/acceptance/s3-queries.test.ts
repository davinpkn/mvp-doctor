import { describe, expect, test } from "bun:test";
import { parseReport, runCli, withTempDir, write } from "./helpers";

function unbounded(report: ReturnType<typeof parseReport>) {
  return report.findings.filter((finding) => finding.check === "unbounded-reads");
}

function nPlusOne(report: ReturnType<typeof parseReport>) {
  return report.findings.filter((finding) => finding.check === "n-plus-one");
}

function lineOf(lines: string[], needle: string): number {
  const index = lines.findIndex((line) => line.includes(needle));
  if (index < 0) throw new Error(`needle not found: ${needle}`);
  return index + 1;
}

describe("criterion 22 - Supabase reads need a bounding call", () => {
  test("criterion 22: select('*'), select('id, email') and select() without a limit are medium at the .from line", async () => {
    await withTempDir("criterion-22", async (directory) => {
      const lines = [
        'import { createClient } from "@supabase/supabase-js";',
        "",
        'const supabase = createClient("https://example.supabase.co", "anon-key");',
        "",
        "export async function all() {",
        '  const { data } = await supabase.from("posts").select("*");',
        "  return data;",
        "}",
        "",
        "export async function projected() {",
        '  const { data } = await supabase.from("profiles").select("id, email");',
        "  return data;",
        "}",
        "",
        "export async function bare() {",
        '  const { data } = await supabase.from("events").select();',
        "  return data;",
        "}",
        "",
        "export async function multiline() {",
        "  const { data } = await supabase",
        '    .from("multiline_rows")',
        '    .select("*");',
        "  return data;",
        "}",
        "",
        "export async function limited() {",
        '  const { data } = await supabase.from("limited_posts").select("*").limit(20);',
        "  return data;",
        "}",
        "",
        "export async function ranged() {",
        '  const { data } = await supabase.from("ranged_posts").select("*").range(0, 20);',
        "  return data;",
        "}",
        "",
        "export async function single() {",
        '  const { data } = await supabase.from("one_post").select("*").eq("id", 1).single();',
        "  return data;",
        "}",
        "",
        "export async function maybeSingle() {",
        '  const { data } = await supabase.from("maybe_post").select("*").order("id").maybeSingle();',
        "  return data;",
        "}",
        "",
      ];
      write(directory, "src/supabase.ts", lines.join("\n"));
      const findings = unbounded(parseReport(runCli([directory, "--json"])));
      expect(findings.map((finding) => finding.line).sort((left, right) => left - right)).toEqual(
        [
          lineOf(lines, 'from("posts").select("*")'),
          lineOf(lines, 'from("profiles").select("id, email")'),
          lineOf(lines, 'from("events").select()'),
          lineOf(lines, '.from("multiline_rows")'),
        ].sort((left, right) => left - right),
      );
      for (const finding of findings) {
        expect(finding.severity).toBe("medium");
        expect(finding.file).toBe("src/supabase.ts");
      }
    });
  });

  test("criterion 22 (negative): .limit(20), .range, .single and .maybeSingle never produce an unbounded-reads finding", async () => {
    await withTempDir("criterion-22-negative", async (directory) => {
      write(
        directory,
        "src/supabase.ts",
        [
          'import { createClient } from "@supabase/supabase-js";',
          'const supabase = createClient("https://example.supabase.co", "anon-key");',
          "export async function limited() {",
          '  return supabase.from("posts").select("*").limit(20);',
          "}",
          "export async function ranged() {",
          '  return supabase.from("posts").select("*").range(0, 20);',
          "}",
          "export async function single() {",
          '  return supabase.from("posts").select("*").eq("id", 1).single();',
          "}",
          "export async function maybeSingle() {",
          '  return supabase.from("posts").select("*").maybeSingle();',
          "}",
          "",
        ].join("\n"),
      );
      expect(unbounded(parseReport(runCli([directory, "--json"])))).toEqual([]);
    });
  });
});

describe("criterion 23 - Prisma findMany needs take", () => {
  test("criterion 23: findMany without take is medium at the findMany line", async () => {
    await withTempDir("criterion-23", async (directory) => {
      const lines = [
        'import { PrismaClient } from "@prisma/client";',
        "const prisma = new PrismaClient();",
        "export function published() {",
        "  return prisma.post.findMany({ where: { published: true } });",
        "}",
        "export function paged() {",
        "  return prisma.post.findMany({ where: { published: true }, take: 20 });",
        "}",
        "",
      ];
      write(directory, "src/prisma.ts", lines.join("\n"));
      const findings = unbounded(parseReport(runCli([directory, "--json"])));
      expect(findings).toHaveLength(1);
      expect(findings[0]?.severity).toBe("medium");
      expect(findings[0]?.file).toBe("src/prisma.ts");
      expect(findings[0]?.line).toBe(lineOf(lines, "findMany({ where: { published: true } })"));
    });
  });

  test("criterion 23 (negative): take: 20 suppresses the finding", async () => {
    await withTempDir("criterion-23-negative", async (directory) => {
      write(
        directory,
        "src/prisma.ts",
        [
          'import { PrismaClient } from "@prisma/client";',
          "const prisma = new PrismaClient();",
          "export function paged() {",
          "  return prisma.post.findMany({ where: { published: true }, take: 20 });",
          "}",
          "",
        ].join("\n"),
      );
      expect(unbounded(parseReport(runCli([directory, "--json"])))).toEqual([]);
    });
  });
});

describe("criterion 24 - Drizzle select needs limit", () => {
  test("criterion 24: db.select().from(posts) without limit is medium at the .from line", async () => {
    await withTempDir("criterion-24", async (directory) => {
      const lines = [
        'import { db } from "./client";',
        'import { posts } from "./schema";',
        "export function everyPost() {",
        "  return db.select().from(posts);",
        "}",
        "export function limitedPosts() {",
        "  return db.select().from(posts).limit(20);",
        "}",
        "",
      ];
      write(directory, "src/drizzle.ts", lines.join("\n"));
      const findings = unbounded(parseReport(runCli([directory, "--json"])));
      expect(findings).toHaveLength(1);
      expect(findings[0]?.severity).toBe("medium");
      expect(findings[0]?.line).toBe(lineOf(lines, "return db.select().from(posts);"));
    });
  });

  test("criterion 24 (negative): .limit(20) suppresses the Drizzle finding", async () => {
    await withTempDir("criterion-24-negative", async (directory) => {
      write(
        directory,
        "src/drizzle.ts",
        ['import { db } from "./client";', "export function limited() {", "  return db.select().from(posts).limit(20);", "}", ""].join(
          "\n",
        ),
      );
      expect(unbounded(parseReport(runCli([directory, "--json"])))).toEqual([]);
    });
  });
});

describe("criterion 25 - database calls inside loops and async callbacks", () => {
  test("criterion 25: for, for...of, while, forEach(async) and map(async) are medium n-plus-one findings", async () => {
    await withTempDir("criterion-25", async (directory) => {
      const lines = [
        'import { PrismaClient } from "@prisma/client";',
        'import { createClient } from "@supabase/supabase-js";',
        'import createKnex from "knex";',
        'import { db } from "./client";',
        'import { users } from "./schema";',
        "const prisma = new PrismaClient();",
        'const knex = createKnex({ client: "pg" });',
        'const supabase = createClient("https://example.supabase.co", "anon-key");',
        "export async function loadEachUser(ids: number[]) {",
        "  for (const userId of ids) {",
        "    await prisma.user.findUnique({ where: { id: userId } });",
        "  }",
        "}",
        "export async function recordEachIndex(count: number) {",
        "  for (let index = 0; index < count; index += 1) {",
        '    await supabase.from("events").insert({ index });',
        "  }",
        "}",
        "export async function saveEachUser(ids: number[]) {",
        "  let position = 0;",
        "  while (position < ids.length) {",
        "    await db.insert(users).values({ id: ids[position] });",
        "    position += 1;",
        "  }",
        "}",
        "export async function markEachUser(ids: number[]) {",
        "  ids.forEach(async (id) => {",
        "    await knex('users').where({ id }).update({ seen: true });",
        "  });",
        "}",
        "export async function readEachUser(ids: number[]) {",
        "  return ids.map(async (id) => {",
        "    return knex.table('users').where({ id }).first();",
        "  });",
        "}",
        "export function labelEach(ids: number[]) {",
        "  const labels: string[] = [];",
        "  for (const id of ids) {",
        "    labels.push(`user-${id}`);",
        "  }",
        "  return labels;",
        "}",
        "export function asyncDoubleEach(ids: number[]) {",
        "  return ids.map(async (id) => id * 2);",
        "}",
        "",
      ];
      write(directory, "src/loops.ts", lines.join("\n"));
      const findings = nPlusOne(parseReport(runCli([directory, "--json"])));
      expect(findings.map((finding) => finding.line).sort((left, right) => left - right)).toEqual(
        [
          lineOf(lines, "for (const userId of ids)"),
          lineOf(lines, "for (let index = 0; index < count"),
          lineOf(lines, "while (position < ids.length)"),
          lineOf(lines, "ids.forEach(async (id) =>"),
          lineOf(lines, "ids.map(async (id) =>"),
        ].sort((left, right) => left - right),
      );
      for (const finding of findings) {
        expect(finding.severity).toBe("medium");
        expect(finding.file).toBe("src/loops.ts");
      }
    });
  });

  test("criterion 25 (negative): a loop or async callback with only in-memory work is not reported", async () => {
    await withTempDir("criterion-25-negative", async (directory) => {
      write(
        directory,
        "src/loops.ts",
        [
          "export function labelEach(ids: number[]) {",
          "  const labels: string[] = [];",
          "  for (const id of ids) {",
          "    labels.push(`user-${id}`);",
          "  }",
          "  return labels;",
          "}",
          "export function asyncDoubleEach(ids: number[]) {",
          "  return ids.map(async (id) => id * 2);",
          "}",
          "",
        ].join("\n"),
      );
      expect(nPlusOne(parseReport(runCli([directory, "--json"])))).toEqual([]);
    });
  });
});
