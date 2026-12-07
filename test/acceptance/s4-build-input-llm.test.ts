import { describe, expect, test } from "bun:test";
import { parseReport, runCli, withTempDir, write } from "./helpers";

const BUILD_REMEDIATION = "removing this flag may expose existing build errors and block the next deploy";

function byCheck(report: ReturnType<typeof parseReport>, check: string) {
  return report.findings.filter((finding) => finding.check === check);
}

function lineOf(lines: string[], needle: string): number {
  const index = lines.findIndex((line) => line.includes(needle));
  if (index < 0) throw new Error(`needle not found: ${needle}`);
  return index + 1;
}

describe("criterion 26 - Next.js build-error suppression", () => {
  test("criterion 26: every next.config extension flags ignoreBuildErrors and ignoreDuringBuilds as high with the remediation", async () => {
    await withTempDir("criterion-26", async (directory) => {
      const names = ["next.config.js", "next.config.mjs", "next.config.cjs", "next.config.ts", "next.config.mts", "next.config.cts"];
      for (const [index, name] of names.entries()) {
        const flag = index % 2 === 0 ? "typescript: { ignoreBuildErrors: true }" : "eslint: { ignoreDuringBuilds: true }";
        const container = index % 2 === 0 ? "typescript" : "eslint";
        const property = index % 2 === 0 ? "ignoreBuildErrors" : "ignoreDuringBuilds";
        write(
          directory,
          name,
          [
            "const config = {",
            `  ${container}: {`,
            `    ${property}: true,`,
            "  },",
            "};",
            "module.exports = config;",
            "",
          ].join("\n"),
        );
        void flag;
      }
      write(
        directory,
        "safe/next.config.ts",
        [
          "const config = {",
          "  typescript: { ignoreBuildErrors: false },",
          "  eslint: { ignoreDuringBuilds: false },",
          "};",
          "export default config;",
          "",
        ].join("\n"),
      );
      const findings = byCheck(parseReport(runCli([directory, "--json"])), "build-ignores-errors");
      expect(findings.map((finding) => finding.file).sort()).toEqual([
        "next.config.cjs",
        "next.config.cts",
        "next.config.js",
        "next.config.mjs",
        "next.config.mts",
        "next.config.ts",
      ]);
      for (const finding of findings) {
        expect(finding.severity).toBe("high");
        expect(finding.line).toBe(3);
        expect(finding.remediation).toBe(BUILD_REMEDIATION);
      }
    });
  });

  test("criterion 26 (negative): ignoreBuildErrors: false and ignoreDuringBuilds: false produce no finding", async () => {
    await withTempDir("criterion-26-negative", async (directory) => {
      write(
        directory,
        "next.config.js",
        [
          "module.exports = {",
          "  typescript: { ignoreBuildErrors: false },",
          "  eslint: { ignoreDuringBuilds: false },",
          "};",
          "",
        ].join("\n"),
      );
      expect(byCheck(parseReport(runCli([directory, "--json"])), "build-ignores-errors")).toEqual([]);
    });
  });
});

describe("criterion 27 - package scripts that swallow failures", () => {
  test("criterion 27: build, typecheck and lint scripts ending in || true are high at the script line with the remediation", async () => {
    await withTempDir("criterion-27", async (directory) => {
      const lines = [
        "{",
        '  "name": "criterion-27",',
        '  "scripts": {',
        '    "build": "next build || true",',
        '    "typecheck": "tsc --noEmit || true",',
        '    "lint": "eslint . || true",',
        '    "test": "vitest run || true",',
        '    "dev": "next dev",',
        '    "build:ci": "next build"',
        "  }",
        "}",
        "",
      ];
      write(directory, "package.json", lines.join("\n"));
      const findings = byCheck(parseReport(runCli([directory, "--json"])), "build-ignores-errors");
      expect(findings).toHaveLength(3);
      expect(findings.map((finding) => finding.line).sort((left, right) => left - right)).toEqual(
        [lineOf(lines, '"build"'), lineOf(lines, '"typecheck"'), lineOf(lines, '"lint"')].sort(
          (left, right) => left - right,
        ),
      );
      for (const finding of findings) {
        expect(finding.severity).toBe("high");
        expect(finding.file).toBe("package.json");
        expect(finding.remediation).toBe(BUILD_REMEDIATION);
      }
    });
  });

  test("criterion 27 (negative): a script that does not end with || true, and a non-build script that does, are not reported", async () => {
    await withTempDir("criterion-27-negative", async (directory) => {
      write(
        directory,
        "package.json",
        [
          "{",
          '  "scripts": {',
          '    "build": "next build",',
          '    "test": "vitest run || true",',
          '    "deploy": "vercel --prod || true"',
          "  }",
          "}",
          "",
        ].join("\n"),
      );
      expect(byCheck(parseReport(runCli([directory, "--json"])), "build-ignores-errors")).toEqual([]);
    });
  });
});

describe("criterion 28 - request bodies without validation", () => {
  test("criterion 28: POST, PUT and PATCH body reads without a validating call are medium and likely at the read", async () => {
    await withTempDir("criterion-28", async (directory) => {
      write(
        directory,
        "app/api/create/route.ts",
        [
          "export async function POST(request: Request) {",
          "  const data = await request.json();",
          "  return Response.json({ data });",
          "}",
          "",
        ].join("\n"),
      );
      write(
        directory,
        "app/api/replace/route.ts",
        ["export async function PUT(req: Request) {", "  const data = req.body;", "  return Response.json({ data });", "}", ""].join(
          "\n",
        ),
      );
      write(
        directory,
        "app/api/patch/route.ts",
        [
          "export async function PATCH(request: Request) {",
          "  const form = await request.formData();",
          "  return Response.json({ form });",
          "}",
          "",
        ].join("\n"),
      );
      const report = parseReport(runCli([directory, "--json"]));
      const findings = byCheck(report, "input-validation");
      expect(findings.map((finding) => finding.file).sort()).toEqual([
        "app/api/create/route.ts",
        "app/api/patch/route.ts",
        "app/api/replace/route.ts",
      ]);
      for (const finding of findings) {
        expect(finding.severity).toBe("medium");
        expect(finding.confidence).toBe("likely");
        expect(finding.line).toBe(2);
      }
    });
  });

  test("criterion 28 (negative): validating only params.id does not suppress; validating the body does", async () => {
    await withTempDir("criterion-28-negative", async (directory) => {
      write(
        directory,
        "app/api/params/route.ts",
        [
          "export async function POST(request: Request) {",
          "  const data = await request.json();",
          "  const id = schema.parse(params.id);",
          "  return Response.json({ data, id });",
          "}",
          "",
        ].join("\n"),
      );
      write(
        directory,
        "app/api/valid/route.ts",
        [
          "export async function POST(request: Request) {",
          "  const body = await request.json();",
          "  const parsed = schema.safeParse(body);",
          "  return Response.json({ parsed });",
          "}",
          "",
        ].join("\n"),
      );
      write(
        directory,
        "app/api/inline/route.ts",
        [
          "export async function POST(request: Request) {",
          "  const parsed = schema.safeParse(await request.json());",
          "  return Response.json({ parsed });",
          "}",
          "",
        ].join("\n"),
      );
      const findings = byCheck(parseReport(runCli([directory, "--json"])), "input-validation");
      expect(findings.map((finding) => finding.file)).toEqual(["app/api/params/route.ts"]);
    });
  });
});

describe("criterion 29 - OpenAI chat calls need a cap and a timeout", () => {
  test("criterion 29: chat.completions.create without a cap and without a timeout is medium and names both controls", async () => {
    await withTempDir("criterion-29", async (directory) => {
      const lines = [
        'import OpenAI from "openai";',
        "const client = new OpenAI();",
        "export async function summarize(input: string) {",
        "  return client.chat.completions.create({",
        '    model: "gpt-4o-mini",',
        '    messages: [{ role: "user", content: input }],',
        "  });",
        "}",
        "",
      ];
      write(directory, "src/chat.ts", lines.join("\n"));
      const findings = byCheck(parseReport(runCli([directory, "--json"])), "llm-cost");
      expect(findings).toHaveLength(1);
      expect(findings[0]?.severity).toBe("medium");
      expect(findings[0]?.code).toBe("chat-completions-without-limits");
      expect(findings[0]?.title).toBe("LLM call has no output cap and no request timeout");
      expect(findings[0]?.remediation).toContain("max_tokens or max_completion_tokens");
      expect(findings[0]?.remediation).toContain("timeout or signal");
      expect(findings[0]?.line).toBe(lineOf(lines, "create({"));
    });
  });

  test("criterion 29 (negative): max_completion_tokens in the body and timeout in the options suppress the finding", async () => {
    await withTempDir("criterion-29-negative", async (directory) => {
      write(
        directory,
        "src/chat.ts",
        [
          'import OpenAI from "openai";',
          "const client = new OpenAI();",
          "export async function summarize(input: string) {",
          "  return client.chat.completions.create(",
          "    {",
          '      model: "gpt-4o-mini",',
          '      messages: [{ role: "user", content: input }],',
          "      max_completion_tokens: 500,",
          "    },",
          "    { timeout: 10_000 },",
          "  );",
          "}",
          "",
        ].join("\n"),
      );
      expect(byCheck(parseReport(runCli([directory, "--json"])), "llm-cost")).toEqual([]);
    });
  });
});

describe("criterion 30 - responses and messages calls name the missing control", () => {
  test("criterion 30: responses without max_output_tokens or timeout, and messages without max_tokens, are medium and name the missing control", async () => {
    await withTempDir("criterion-30", async (directory) => {
      write(
        directory,
        "src/ai.ts",
        [
          'import OpenAI from "openai";',
          "const client = new OpenAI();",
          "export async function both() {",
          "  return client.responses.create({",
          '    model: "x",',
          '    input: "y",',
          "  });",
          "}",
          "export async function safeResponses() {",
          "  return client.responses.create({",
          '    model: "x",',
          '    input: "y",',
          "    max_output_tokens: 200,",
          "  }, { timeout: 1000 });",
          "}",
          "export async function noTimeout() {",
          "  return client.responses.create({",
          '    model: "x",',
          '    input: "y",',
          "    max_output_tokens: 200,",
          "  });",
          "}",
          "export async function noMaxTokens() {",
          "  return client.messages.create({",
          '    model: "x",',
          "    messages: [],",
          "  });",
          "}",
          "export async function safeMessages() {",
          "  return client.messages.create({",
          '    model: "x",',
          "    messages: [],",
          "    max_tokens: 100,",
          "  });",
          "}",
          "",
        ].join("\n"),
      );
      const findings = byCheck(parseReport(runCli([directory, "--json"])), "llm-cost");
      expect(findings.map((finding) => finding.code).sort()).toEqual([
        "messages-without-max-tokens",
        "responses-without-limits",
        "responses-without-timeout",
      ]);
      for (const finding of findings) {
        expect(finding.severity).toBe("medium");
        expect(finding.file).toBe("src/ai.ts");
        if (finding.code === "responses-without-limits") {
          expect(finding.title).toBe("LLM call has no output cap and no request timeout");
          expect(finding.remediation).toContain("max_output_tokens");
          expect(finding.remediation).toContain("timeout");
        }
        if (finding.code === "responses-without-timeout") {
          expect(finding.title).toBe("LLM call has no request timeout");
          expect(finding.remediation).toContain("timeout");
        }
        if (finding.code === "messages-without-max-tokens") {
          expect(finding.title).toBe("LLM call has no max_tokens output cap");
          expect(finding.remediation).toContain("max_tokens");
        }
      }
    });
  });
});

describe("criterion 31 - a public LLM route needs a visible rate limit", () => {
  test("criterion 31: a public route with no rate-limit marker is medium, likely and says no rate limit found", async () => {
    await withTempDir("criterion-31", async (directory) => {
      write(
        directory,
        "app/api/summarize/route.ts",
        [
          'import OpenAI from "openai";',
          "const client = new OpenAI();",
          "export async function POST(request: Request) {",
          "  const { input } = await request.json();",
          "  return client.chat.completions.create(",
          "    {",
          '      model: "gpt-4o-mini",',
          '      messages: [{ role: "user", content: input }],',
          "      max_tokens: 300,",
          "    },",
          "    { timeout: 10_000 },",
          "  );",
          "}",
          "",
        ].join("\n"),
      );
      const findings = byCheck(parseReport(runCli([directory, "--json"])), "llm-cost");
      expect(findings).toHaveLength(1);
      expect(findings[0]?.severity).toBe("medium");
      expect(findings[0]?.confidence).toBe("likely");
      expect(findings[0]?.code).toBe("no-rate-limit");
      expect(findings[0]?.title).toBe("no rate limit found; verify deployment");
    });
  });

  test("criterion 31 (negative): a marker in the file or an imported module suppresses the rate-limit finding", async () => {
    await withTempDir("criterion-31-negative", async (directory) => {
      write(directory, "lib/limiter.ts", "export const rateLimit = (options: unknown) => options;\n");
      write(
        directory,
        "app/api/imported/route.ts",
        [
          'import OpenAI from "openai";',
          'import { rateLimit } from "../../../lib/limiter";',
          "const client = new OpenAI();",
          "const limiter = rateLimit({ windowMs: 60_000 });",
          "export async function POST() {",
          "  return client.chat.completions.create(",
          '    { model: "gpt-4o-mini", messages: [], max_tokens: 300 },',
          "    { timeout: 10_000 },",
          "  );",
          "}",
          "void limiter;",
          "",
        ].join("\n"),
      );
      write(
        directory,
        "app/api/same-file/route.ts",
        [
          'import OpenAI from "openai";',
          "const client = new OpenAI();",
          "const limiter = rateLimit({ windowMs: 60_000 });",
          "export async function POST() {",
          "  return client.chat.completions.create(",
          '    { model: "gpt-4o-mini", messages: [], max_completion_tokens: 300 },',
          "    { timeout: 10_000 },",
          "  );",
          "}",
          "void limiter;",
          "",
        ].join("\n"),
      );
      write(
        directory,
        "src/ai.ts",
        [
          'import OpenAI from "openai";',
          "const client = new OpenAI();",
          "export function summarize() {",
          "  return client.chat.completions.create(",
          '    { model: "gpt-4o-mini", messages: [], max_tokens: 300 },',
          "    { timeout: 10_000 },",
          "  );",
          "}",
          "",
        ].join("\n"),
      );
      expect(byCheck(parseReport(runCli([directory, "--json"])), "llm-cost")).toEqual([]);
    });
  });
});
