import { describe, expect, test } from "bun:test";
import { runScan } from "../src/scan";
import type { Finding } from "../src/types";
import { repoRoot } from "./helpers/cli";
import { inTempDir, writeFile } from "./helpers/tmp";

const fixture = repoRoot + "/test/fixtures/input-validation";

function validationFindings(findings: Finding[]): Finding[] {
  return findings.filter((finding) => finding.check === "input-validation");
}

function lineOfText(source: string, needle: string): number {
  return source.split("\n").findIndex((line) => line.includes(needle)) + 1;
}

async function scanFiles(files: Record<string, string>): Promise<Finding[]> {
  let captured: Finding[] = [];
  await inTempDir("input-validation-case", async (directory) => {
    for (const [path, text] of Object.entries(files)) writeFile(directory, path, text);
    const result = await runScan(directory);
    captured = validationFindings(result.findings);
  });
  return captured;
}

function readFixture(path: string): Promise<string> {
  return Bun.file(fixture + "/" + path).text();
}

describe("criterion 28: body reads without validation", () => {
  test("criterion 28: the fixture reports POST, PUT, PATCH, formData, req.body and a Hono c.req read", async () => {
    const result = await runScan(fixture);
    const findings = validationFindings(result.findings)
      .map((finding) => `${finding.file}:${finding.line}`)
      .sort();

    const replace = await readFixture("app/api/replace/route.ts");
    const patch = await readFixture("app/api/patch/route.ts");
    const upload = await readFixture("app/api/upload/route.ts");
    const params = await readFixture("app/api/params/route.ts");
    const express = await readFixture("src/express.ts");
    const hono = await readFixture("src/hono.ts");

    expect(findings).toEqual([
      `app/api/params/route.ts:${lineOfText(params, "await request.json()")}`,
      `app/api/patch/route.ts:${lineOfText(patch, "await request.json()")}`,
      `app/api/replace/route.ts:${lineOfText(replace, "await request.json()")}`,
      `app/api/upload/route.ts:${lineOfText(upload, "await request.formData()")}`,
      `src/express.ts:${lineOfText(express, "saveOrder(req.body)")}`,
      `src/hono.ts:${lineOfText(hono, "await c.req.json()")}`,
    ]);
  });

  test("criterion 28: every finding is medium, likely and carries a relative location", async () => {
    const result = await runScan(fixture);
    const findings = validationFindings(result.findings);
    expect(findings.length).toBeGreaterThan(0);
    for (const finding of findings) {
      expect(finding.severity).toBe("medium");
      expect(finding.confidence).toBe("likely");
      expect(finding.file.startsWith("/")).toBe(false);
      expect(Number.isInteger(finding.line)).toBe(true);
      expect(finding.line).toBeGreaterThanOrEqual(1);
    }
  });

  test("criterion 28 (negative): inline schema.safeParse(await request.json()) suppresses the finding", async () => {
    const source = [
      "export async function POST(request: Request) {",
      "  const parsed = orderSchema.safeParse(await request.json());",
      "  return Response.json(parsed);",
      "}",
    ].join("\n");
    expect(await scanFiles({ "app/api/create/route.ts": source })).toHaveLength(0);
  });

  test("criterion 28 (negative): const body = await request.json(); validateBody(body) suppresses the finding", async () => {
    const source = [
      "export async function POST(request: Request) {",
      "  const body = await request.json();",
      "  const parsed = validateBody(body);",
      "  return Response.json(parsed);",
      "}",
    ].join("\n");
    expect(await scanFiles({ "app/api/create/route.ts": source })).toHaveLength(0);
  });

  test("criterion 28: validating only params.id does not suppress the body read", async () => {
    const source = [
      "import { paramsSchema } from \"../../../src/schema\";",
      "",
      "export async function POST(request: Request) {",
      "  const body = await request.json();",
      "  const id = paramsSchema.parse(params.id);",
      "  return Response.json({ id, body });",
      "}",
    ].join("\n");
    const findings = await scanFiles({ "app/api/orders/route.ts": source });
    expect(findings).toHaveLength(1);
    expect(findings[0].line).toBe(4);
  });

  test("criterion 28: POST, PUT and PATCH are each covered", async () => {
    const make = (method: string): string =>
      [`export async function ${method}(request: Request) {`, "  return save(await request.json());", "}"].join("\n");
    const findings = await scanFiles({
      "app/api/a/route.ts": make("POST"),
      "app/api/b/route.ts": make("PUT"),
      "app/api/c/route.ts": make("PATCH"),
    });
    expect(findings).toHaveLength(3);
    expect(findings.map((finding) => finding.file).sort()).toEqual([
      "app/api/a/route.ts",
      "app/api/b/route.ts",
      "app/api/c/route.ts",
    ]);
  });

  test("criterion 28: a pages/api default export that reads req.body is reported", async () => {
    const source = [
      "export default async function handler(req, res) {",
      "  const body = req.body;",
      "  res.json({ body });",
      "}",
    ].join("\n");
    const findings = await scanFiles({ "pages/api/orders.ts": source });
    expect(findings).toHaveLength(1);
    expect(findings[0].line).toBe(2);
  });

  test("criterion 28: a validation call receiving req.body suppresses, a partial req.body.id does not", async () => {
    const validated = [
      "const router = express.Router();",
      "",
      'router.post("/orders", async (req, res) => {',
      "  const parsed = orderSchema.parse(req.body);",
      "  res.json(parsed);",
      "});",
    ].join("\n");
    expect(await scanFiles({ "src/express-validated.ts": validated })).toHaveLength(0);

    const partial = [
      "const router = express.Router();",
      "",
      'router.post("/orders", async (req, res) => {',
      "  const parsed = orderSchema.parse(req.body.id);",
      "  res.json(parsed);",
      "});",
    ].join("\n");
    const findings = await scanFiles({ "src/express-partial.ts": partial });
    expect(findings).toHaveLength(1);
    expect(findings[0].line).toBe(4);
  });

  test("criterion 28 (negative): a body read in a plain helper that no handler shape reaches is out of scope", async () => {
    const result = await runScan(fixture);
    expect(validationFindings(result.findings).filter((finding) => finding.file === "src/helper.ts")).toHaveLength(0);

    const source = [
      "const reader = {",
      "  async load(context: { request: { json(): Promise<unknown> } }) {",
      "    return context.request.json();",
      "  },",
      "};",
      "export { reader };",
    ].join("\n");
    expect(await scanFiles({ "src/reader.ts": source })).toHaveLength(0);
  });
});
