import { describe, expect, test } from "bun:test";
import { runScan } from "../src/scan";
import type { Finding } from "../src/types";
import { repoRoot } from "./helpers/cli";
import { inTempDir, writeFile } from "./helpers/tmp";

const fixture = repoRoot + "/test/fixtures/llm-cost";

function costFindings(findings: Finding[]): Finding[] {
  return findings.filter((finding) => finding.check === "llm-cost");
}

function findingsInFile(findings: Finding[], file: string): Finding[] {
  return costFindings(findings)
    .filter((finding) => finding.file === file)
    .sort((left, right) => left.line - right.line);
}

function lineOfText(source: string, needle: string): number {
  return source.split("\n").findIndex((line) => line.includes(needle)) + 1;
}

function lineOfOccurrence(source: string, needle: string, occurrence: number): number {
  const lines = source.split("\n");
  let seen = 0;
  for (let index = 0; index < lines.length; index += 1) {
    if (!lines[index].includes(needle)) continue;
    if (seen === occurrence) return index + 1;
    seen += 1;
  }
  return 0;
}

async function scanFiles(files: Record<string, string>): Promise<Finding[]> {
  let captured: Finding[] = [];
  await inTempDir("llm-cost-case", async (directory) => {
    for (const [path, text] of Object.entries(files)) writeFile(directory, path, text);
    const result = await runScan(directory);
    captured = costFindings(result.findings);
  });
  return captured;
}

function readFixture(path: string): Promise<string> {
  return Bun.file(fixture + "/" + path).text();
}

describe("criterion 29: chat completions without an output cap and a timeout", () => {
  test("criterion 29: the fixture reports the unbounded call naming both missing controls", async () => {
    const source = await readFixture("src/chat.ts");
    const result = await runScan(fixture);
    const findings = findingsInFile(result.findings, "src/chat.ts");

    expect(findings.map((finding) => finding.code)).toEqual([
      "chat-completions-without-limits",
      "chat-completions-without-timeout",
      "chat-completions-without-output-cap",
    ]);
    expect(findings.map((finding) => finding.title)).toEqual([
      "LLM call has no output cap and no request timeout",
      "LLM call has no request timeout",
      "LLM call has no output cap",
    ]);
    for (const finding of findings) {
      expect(finding.severity).toBe("medium");
      const line = source.split("\n")[finding.line - 1];
      expect(line).toContain("client.chat.completions.create(");
    }
  });

  test("criterion 29 (negative): max_completion_tokens plus timeout and a signal-only option stay clean", async () => {
    const source = await readFixture("src/chat.ts");
    const result = await runScan(fixture);
    const findings = findingsInFile(result.findings, "src/chat.ts");

    expect(findings).toHaveLength(3);
    expect(findings.map((finding) => finding.line)).not.toContain(
      lineOfText(source, "client.chat.completions.create(body, options)"),
    );
    expect(findings.map((finding) => finding.line)).not.toContain(
      lineOfText(source, "export async function abortable") + 1,
    );

    const full = [
      "export function run() {",
      '  return client.chat.completions.create({ model: "gpt-4o-mini", max_completion_tokens: 500 }, { timeout: 10_000 });',
      "}",
    ].join("\n");
    expect(await scanFiles({ "src/run.ts": full })).toHaveLength(0);
  });

  test("criterion 29: one missing control is named alone", async () => {
    const capOnly = await readFixture("src/chat.ts");
    const result = await runScan(fixture);
    const findings = findingsInFile(result.findings, "src/chat.ts");
    const timeoutTitle = findings.find((finding) => finding.code === "chat-completions-without-timeout");
    const capTitle = findings.find((finding) => finding.code === "chat-completions-without-output-cap");

    expect(timeoutTitle?.title).toBe("LLM call has no request timeout");
    expect(timeoutTitle?.title).not.toContain("output cap");
    expect(capTitle?.title).toBe("LLM call has no output cap");
    expect(capTitle?.line).toBe(lineOfText(capOnly, "export async function timeoutOnly") + 1);
  });

  test("criterion 29: the body and options object literals resolve through variables in the same file", async () => {
    const resolved = [
      'const body = { model: "gpt-4o-mini", max_tokens: 100 };',
      "const options = { timeout: 2_000 };",
      "export function run() {",
      "  return client.chat.completions.create(body, options);",
      "}",
    ].join("\n");
    expect(await scanFiles({ "src/run.ts": resolved })).toHaveLength(0);

    const capMissing = [
      'const body = { model: "gpt-4o-mini", messages: [] };',
      "export function run() {",
      "  return client.chat.completions.create(body, { timeout: 2_000 });",
      "}",
    ].join("\n");
    const findings = await scanFiles({ "src/run.ts": capMissing });
    expect(findings).toHaveLength(1);
    expect(findings[0].code).toBe("chat-completions-without-output-cap");
  });
});

describe("criterion 30: responses and messages controls", () => {
  test("criterion 30: responses without max_output_tokens or timeout is reported naming the missing control", async () => {
    const source = await readFixture("src/responses.ts");
    const result = await runScan(fixture);
    const findings = findingsInFile(result.findings, "src/responses.ts");

    expect(findings.map((finding) => finding.code)).toEqual([
      "responses-without-limits",
      "responses-without-timeout",
    ]);
    expect(findings.map((finding) => finding.title)).toEqual([
      "LLM call has no output cap and no request timeout",
      "LLM call has no request timeout",
    ]);
    expect(findings.map((finding) => finding.line)).not.toContain(
      lineOfOccurrence(source, "client.responses.create(", 1),
    );
    expect(findings[0].line).toBe(lineOfOccurrence(source, "client.responses.create(", 0));
    expect(findings[1].line).toBe(lineOfOccurrence(source, "client.responses.create(", 2));

    const capMissing = [
      "export function run() {",
      '  return client.responses.create({ model: "gpt-4o-mini", input: "hi" }, { timeout: 1_000 });',
      "}",
    ].join("\n");
    const capFinding = await scanFiles({ "src/responses.ts": capMissing });
    expect(capFinding).toHaveLength(1);
    expect(capFinding[0].code).toBe("responses-without-output-cap");
    expect(capFinding[0].title).toBe("LLM call has no output cap");
  });

  test("criterion 30: messages without max_tokens is reported and with max_tokens stays clean", async () => {
    const source = await readFixture("src/messages.ts");
    const result = await runScan(fixture);
    const findings = findingsInFile(result.findings, "src/messages.ts");

    expect(findings).toHaveLength(1);
    expect(findings[0].code).toBe("messages-without-max-tokens");
    expect(findings[0].title).toBe("LLM call has no max_tokens output cap");
    expect(findings[0].line).toBe(lineOfOccurrence(source, "client.messages.create(", 0));

    const bounded = [
      "export function run() {",
      '  return client.messages.create({ model: "claude-3-5-sonnet-latest", max_tokens: 400 });',
      "}",
    ].join("\n");
    expect(await scanFiles({ "src/messages.ts": bounded })).toHaveLength(0);
  });
});

describe("criterion 31: rate limit on a public route", () => {
  test("criterion 31: a route with an LLM call and no marker reports the literal title at the call line", async () => {
    const source = await readFixture("app/api/summarize/route.ts");
    const result = await runScan(fixture);
    const findings = costFindings(result.findings).filter((finding) => finding.code === "no-rate-limit");

    expect(findings).toHaveLength(1);
    const finding = findings[0];
    expect(finding.file).toBe("app/api/summarize/route.ts");
    expect(finding.line).toBe(lineOfText(source, "client.chat.completions.create("));
    expect(finding.title).toBe("no rate limit found; verify deployment");
    expect(finding.severity).toBe("medium");
    expect(finding.confidence).toBe("likely");
  });

  test("criterion 31 (negative): a marker in the same file or in an imported module suppresses the finding", async () => {
    const result = await runScan(fixture);
    for (const file of ["app/api/limited/route.ts", "app/api/guarded/route.ts"]) {
      expect(
        costFindings(result.findings).filter((finding) => finding.file === file),
      ).toHaveLength(0);
    }
    expect(findingsInFile(result.findings, "lib/ai.ts").filter((finding) => finding.code === "no-rate-limit")).toHaveLength(0);
  });

  test("criterion 31: an Express route reports without a marker and stays clean with one", async () => {
    const source = [
      "const app = express();",
      "",
      'app.post("/chat", async (req, res) => {',
      '  const reply = await client.chat.completions.create({ model: "gpt-4o-mini", max_completion_tokens: 100 }, { timeout: 1_000 });',
      "  res.json(reply);",
      "});",
    ].join("\n");
    const unguarded = await scanFiles({ "src/server.ts": source });
    expect(unguarded).toHaveLength(1);
    expect(unguarded[0].code).toBe("no-rate-limit");
    expect(unguarded[0].line).toBe(4);

    const guarded = source + "\nconst limiter = rateLimit({ windowMs: 60_000, max: 20 });\n";
    expect(await scanFiles({ "src/server.ts": guarded })).toHaveLength(0);
  });

  test("criterion 31: a marker outside the route's imports does not suppress; a resolved relative import does", async () => {
    const route = [
      "export async function POST(request: Request) {",
      '  return client.responses.create({ model: "gpt-4o-mini", max_output_tokens: 100 }, { timeout: 1_000 });',
      "}",
    ].join("\n");
    const marker = "export const limiter = rateLimit({ limit: 10 });";

    const unimported = await scanFiles({
      "app/api/charge/route.ts": route,
      "lib/marker.ts": marker,
    });
    expect(unimported.filter((finding) => finding.code === "no-rate-limit")).toHaveLength(1);

    const imported = await scanFiles({
      "app/api/charge/route.ts": 'import { limiter } from "../../../lib/limiter";\n\n' + route,
      "lib/limiter.ts": marker,
    });
    expect(imported).toHaveLength(0);
  });

  test("criterion 31 (regression): @/ and ~/ aliases resolve from the scan root and a missing marker still reports", async () => {
    const route = [
      "export async function POST(request: Request) {",
      '  return client.responses.create({ model: "gpt-4o-mini", max_output_tokens: 100 }, { timeout: 1_000 });',
      "}",
    ].join("\n");
    const marker = "export const limiter = rateLimit({ limit: 10 });";

    const findings = await scanFiles({
      "app/api/aliased/route.ts": 'import { limiter } from "@/lib/limiter";\n\n' + route,
      "app/api/tilde/route.ts": 'import { limiter } from "~/lib/limiter";\n\n' + route,
      "app/api/relative/route.ts": 'import { limiter } from "../../../lib/limiter";\n\n' + route,
      "app/api/bare/route.ts": route,
      "lib/limiter.ts": marker,
    });

    expect(
      findings.filter((finding) => finding.code === "no-rate-limit").map((finding) => finding.file),
    ).toEqual(["app/api/bare/route.ts"]);
  });

  test("criterion 31 (negative): a plain lib module with an LLM call is not a public route", async () => {
    const source = [
      "export async function run() {",
      '  return client.chat.completions.create({ model: "gpt-4o-mini", max_completion_tokens: 100 }, { timeout: 1_000 });',
      "}",
    ].join("\n");
    expect(await scanFiles({ "src/ai.ts": source })).toHaveLength(0);
  });
});
