import { describe, expect, test } from "bun:test";
import { binPath, repoRoot, runCli } from "./helpers/cli";

interface PackageJson {
  name?: string;
  version?: string;
  private?: boolean;
  bin?: Record<string, string>;
  scripts?: Record<string, string>;
  engines?: { node?: string; [key: string]: string | undefined };
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

interface FindingShape {
  id: string;
  check: string;
  severity: string;
  file: string;
  line: number;
}

interface IgnoredFindingShape {
  finding: FindingShape;
  reason: string;
}

interface JsonReport {
  schemaVersion: number;
  generatedAt?: string;
  summary: { total: number; ignored: number; [key: string]: number };
  findings: FindingShape[];
  ignoredFindings: IgnoredFindingShape[];
  skippedChecks: { name: string; reason: string }[];
}

interface IgnoreEntry {
  check?: string;
  path?: string;
  reason?: string;
}

const CHECK_ROWS: readonly (readonly [string, string])[] = [
  ["secrets", "critical"],
  ["supabase-rls", "high"],
  ["privileged-client", "high"],
  ["unbounded-reads", "medium"],
  ["n-plus-one", "medium"],
  ["build-ignores-errors", "high"],
  ["input-validation", "medium"],
  ["llm-cost", "medium"],
];

const FIXTURES: readonly string[] = [
  "build-errors",
  "clean",
  "config-disable",
  "config-exclude",
  "config-ignore",
  "config-severity",
  "input-validation",
  "llm-cost",
  "n-plus-one",
  "privileged",
  "queries",
  "rls",
  "secrets",
];

async function readPackageJson(): Promise<PackageJson> {
  return (await Bun.file(`${repoRoot}/package.json`).json()) as PackageJson;
}

async function readText(relativePath: string): Promise<string> {
  return Bun.file(`${repoRoot}/${relativePath}`).text();
}

async function sourceFiles(): Promise<{ path: string; text: string }[]> {
  const paths = [...new Bun.Glob("src/**/*.ts").scanSync({ cwd: repoRoot })].sort();
  const files: { path: string; text: string }[] = [];
  for (const path of paths) files.push({ path, text: await Bun.file(`${repoRoot}/${path}`).text() });
  return files;
}

function parseReport(text: string): JsonReport {
  return JSON.parse(text) as JsonReport;
}

function omitGeneratedAt(report: JsonReport): Omit<JsonReport, "generatedAt"> {
  const { generatedAt, ...rest } = report;
  void generatedAt;
  return rest;
}

describe("criterion 40 - the suite runs the committed fixtures with bun test", () => {
  test("criterion 40: the test script is bun test and every fixture the suite uses is committed", async () => {
    const pkg = await readPackageJson();
    expect(pkg.scripts?.test).toBe("bun test");

    for (const fixture of FIXTURES) {
      const stat = await Bun.file(`${repoRoot}/test/fixtures/${fixture}`).stat();
      expect(stat.isDirectory()).toBe(true);
    }

    const testFiles = [...new Bun.Glob("test/*.test.ts").scanSync({ cwd: repoRoot })];
    expect(testFiles.length).toBeGreaterThanOrEqual(15);
    expect(testFiles).toContain("test/cli.test.ts");
    expect(testFiles).toContain("test/package.test.ts");
  });
});

describe("criterion 41 - typecheck through the compiler API, not the tsc shebang", () => {
  test("criterion 41: the typecheck script calls ts.createProgram with no tsc binary or node shebang", async () => {
    const pkg = await readPackageJson();
    expect(pkg.scripts?.typecheck).toBe("bun scripts/typecheck.ts");

    const script = await readText("scripts/typecheck.ts");
    expect(script).toContain("ts.createProgram");
    expect(script).toContain("ts.getPreEmitDiagnostics");
    expect(script).not.toContain("#!/usr/bin/env node");
    expect(script).not.toMatch(/\btsc\b/);
  });
});

describe("criterion 42 - Bun-only package and runtime", () => {
  test("criterion 42: no engines.node, a bun bin shebang and no node: import or network API in src", async () => {
    const pkg = await readPackageJson();
    expect(pkg.name).toBe("mvp-doctor");
    expect(pkg.version).toBe("0.1.0");
    expect(pkg.bin?.["mvp-doctor"]).toBe("./bin/mvp-doctor");
    expect(pkg.engines?.node).toBeUndefined();
    expect(Object.keys(pkg.dependencies ?? {})).toEqual(["typescript"]);
    expect(pkg.devDependencies?.["@types/bun"]).toBeDefined();

    const bin = await Bun.file(binPath).text();
    expect(bin.startsWith("#!/usr/bin/env bun\n")).toBe(true);

    const networkPatterns = [
      /\bfrom\s+["']node:/,
      /\brequire\s*\(\s*["']node:/,
      /(?:^|[\n;])\s*import\s+["']node:/,
      /\bfetch\s*\(/,
      /Bun\s*\.\s*connect\b/,
      /\bWebSocket\b/,
    ];
    const files = await sourceFiles();
    const hits: string[] = [];
    for (const file of files) {
      for (const pattern of networkPatterns) {
        if (pattern.test(file.text)) hits.push(`${file.path}: ${pattern.source}`);
      }
    }
    expect(files.length).toBeGreaterThan(0);
    expect(hits).toEqual([]);
  });
});

describe("criterion 43 - the README documents the product", () => {
  test("criterion 43: the eight checks and their severities are stated", async () => {
    const readme = await readText("README.md");
    for (const [id, severity] of CHECK_ROWS) {
      expect(readme).toContain(`| \`${id}\` | ${severity}`);
    }
  });

  test("criterion 43: the zero-network guarantee and the one-time bun install are stated", async () => {
    const readme = await readText("README.md");
    expect(readme).toContain("zero network requests");
    expect(readme).toContain("no account, API key or LLM");
    expect(readme).toContain("`bun install` is the one-time network step");
  });

  test("criterion 43: install, local run, flags, exit codes and the fail-on default are stated", async () => {
    const readme = await readText("README.md");
    expect(readme).toContain("bun install");
    expect(readme).toContain("bun run bin/mvp-doctor <path>");
    expect(readme).toContain("`bunx mvp-doctor` only works after a future publish");
    for (const flag of ["--out", "--json", "--fail-on", "--config", "--no-color", "--help", "--version"]) {
      expect(readme).toContain(`\`${flag}`);
    }
    expect(readme).toContain("Exit codes");
    expect(readme).toContain("Default: `never`");
    expect(readme).toContain("| `0` |");
    expect(readme).toContain("| `1` |");
    expect(readme).toContain("| `2` |");
  });

  test("criterion 43: the config schema and the read-only scan are stated", async () => {
    const readme = await readText("README.md");
    expect(readme).toContain(".mvp-doctor.json");
    for (const key of ["exclude", "disable", "severity", "ignore"]) {
      expect(readme).toContain(`\`${key}\``);
    }
    expect(readme).toContain("reason");
    expect(readme).toContain("read-only");
    expect(readme).toContain("never edits the repository");
    expect(readme).toContain("never applies a fix");
    expect(readme).toContain("never emits code");
  });

  test("criterion 43: the JSON contract and the v0.1 limitations are stated, with no fix flag", async () => {
    const readme = await readText("README.md");
    expect(readme).toContain("schemaVersion: 1");
    expect(readme).toContain("schemaVersion");
    const limitations = [
      "TypeScript and JavaScript only",
      "no full taint",
      "No remote scan",
      "No fixes and no patches",
      "No dependency CVE audit",
      "No secret rotation",
      "No git history rewrite",
      "No watch mode",
      "Only the root `.env` is inspected",
      "Linux, macOS and WSL",
    ];
    for (const limitation of limitations) expect(readme).toContain(limitation);
    expect(readme).not.toContain("--fix");
    expect(readme).not.toContain("--patch");
  });
});

describe("criterion 44 - CI runs the Bun checks only", () => {
  test("criterion 44: the workflow installs, typechecks and tests with setup-bun and never npm, npx or node", async () => {
    const workflow = await readText(".github/workflows/ci.yml");
    expect(workflow).toContain("oven-sh/setup-bun");
    expect(workflow).toContain("bun-version: 1.4.5");
    expect(workflow).toContain("bun install --frozen-lockfile");
    expect(workflow).toContain("bun run typecheck");
    expect(workflow).toMatch(/^\s*- run: bun test$/m);
    expect(workflow).toContain("push");
    expect(workflow).toContain("pull_request");
    for (const forbidden of [/\bnpm\b/, /\bnpx\b/, /\bnode\b/]) expect(workflow).not.toMatch(forbidden);
    expect(await Bun.file(`${repoRoot}/bun.lock`).exists()).toBe(true);
  });
});

describe("criterion 45 - deterministic output", () => {
  test("criterion 45: two runs on the llm-cost fixture produce the same order, ids, severities and files", () => {
    const fixture = "test/fixtures/llm-cost";
    const firstRun = runCli([fixture, "--json"]);
    const secondRun = runCli([fixture, "--json"]);
    expect(firstRun.exitCode).toBe(0);
    expect(secondRun.exitCode).toBe(0);
    expect(firstRun.stderr).toBe("");
    expect(secondRun.stderr).toBe("");

    const first = parseReport(firstRun.stdout);
    const second = parseReport(secondRun.stdout);
    expect(first.findings.length).toBeGreaterThan(1);
    expect(omitGeneratedAt(first)).toEqual(omitGeneratedAt(second));

    const shape = (finding: FindingShape) => ({
      id: finding.id,
      severity: finding.severity,
      file: finding.file,
      line: finding.line,
    });
    expect(first.findings.map(shape)).toEqual(second.findings.map(shape));
    expect(first.findings.map((finding) => finding.id)).toEqual(second.findings.map((finding) => finding.id));
    expect(new Set(first.findings.map((finding) => finding.id)).size).toBe(first.findings.length);
  });
});

describe("criterion 46 - the committed config keeps the self-scan clean", () => {
  test("criterion 46: the mandated fixture ignore is committed and every entry has a reason", async () => {
    const config = JSON.parse(await readText(".mvp-doctor.json")) as { ignore?: IgnoreEntry[] };
    const entries = config.ignore ?? [];
    expect(entries).toContainEqual({
      check: "secrets",
      path: "test/fixtures/**",
      reason: "intentional fake secrets",
    });
    for (const entry of entries) {
      expect(typeof entry.reason).toBe("string");
      expect((entry.reason ?? "").trim().length).toBeGreaterThan(0);
    }
  });

  test("criterion 46: scanning the repository exits 0 with no findings and no fixture secret finding", async () => {
    const markdown = runCli(["."]);
    expect(markdown.exitCode).toBe(0);
    expect(markdown.stderr).toBe("");
    expect(markdown.stdout).toContain("## Findings\nNo findings");

    const jsonRun = runCli([".", "--json"]);
    expect(jsonRun.exitCode).toBe(0);
    expect(jsonRun.stderr).toBe("");
    const report = parseReport(jsonRun.stdout);
    expect(report.findings).toEqual([]);
    expect(report.summary.total).toBe(0);
    expect(report.summary.ignored).toBeGreaterThan(0);
    expect(
      report.findings.filter((finding) => finding.check === "secrets" && finding.file.startsWith("test/fixtures/")),
    ).toEqual([]);
    expect(
      report.ignoredFindings.some(
        (entry) =>
          entry.finding.check === "secrets" &&
          entry.finding.file.startsWith("test/fixtures/") &&
          entry.reason === "intentional fake secrets",
      ),
    ).toBe(true);
  });
});