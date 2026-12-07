import { describe, expect, test } from "bun:test";
import {
  BIN_PATH,
  REPO_ROOT,
  makeSymlink,
  parseReport,
  runBun,
  runCli,
  withTempDir,
  write,
  writeMultiFindingTarget,
} from "./helpers";

interface PackageJson {
  name?: string;
  version?: string;
  private?: boolean;
  bin?: Record<string, string>;
  scripts?: Record<string, string>;
  engines?: { node?: string };
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

async function packageJson(): Promise<PackageJson> {
  return (await Bun.file(`${REPO_ROOT}/package.json`).json()) as PackageJson;
}

async function readText(relativePath: string): Promise<string> {
  return Bun.file(`${REPO_ROOT}/${relativePath}`).text();
}

describe("criterion 40 - bun test runs the fixture suite green", () => {
  test(
    "criterion 40: the committed test files run through bun test with zero failures",
    () => {
      const testFiles = [...new Bun.Glob("test/*.test.ts").scanSync({ cwd: REPO_ROOT })].sort();
      expect(testFiles.length).toBeGreaterThanOrEqual(16);
      const run = runBun(["test", ...testFiles], { cwd: REPO_ROOT });
      expect(run.exitCode).toBe(0);
      expect(run.stdout + run.stderr).toMatch(/Ran \d+ tests across \d+ files/);
      expect(run.stdout + run.stderr).toMatch(/\b0 fail\b/);
      expect(run.stdout + run.stderr).not.toMatch(/\b[1-9]\d* fail\b/);
    },
    180000,
  );
});

describe("criterion 41 - typecheck through the TypeScript compiler API", () => {
  test(
    "criterion 41: bun run typecheck exits 0 with no diagnostics and never invokes the tsc shebang",
    async () => {
      const pkg = await packageJson();
      expect(pkg.scripts?.typecheck).toBe("bun scripts/typecheck.ts");
      const script = await readText("scripts/typecheck.ts");
      expect(script).toContain("ts.createProgram");
      expect(script).toContain("ts.getPreEmitDiagnostics");
      expect(script).not.toContain("#!/usr/bin/env node");
      expect(script).not.toMatch(/\btsc\b/);
      const run = runBun(["run", "typecheck"], { cwd: REPO_ROOT });
      expect(run.exitCode).toBe(0);
      expect(run.stdout).toContain("typecheck: no diagnostics");
      expect(run.stderr).not.toContain("error TS");
    },
    120000,
  );
});

describe("criterion 42 - Bun-only package and runtime", () => {
  test("criterion 42: no engines.node, a Bun shebang, no node:* import in src and a run with no node on PATH", async () => {
    const pkg = await packageJson();
    expect(pkg.name).toBe("mvp-doctor");
    expect(pkg.version).toBe("0.1.0");
    expect(pkg.bin?.["mvp-doctor"]).toBe("./bin/mvp-doctor");
    expect(pkg.engines?.node).toBeUndefined();

    const bin = await Bun.file(BIN_PATH).text();
    expect(bin.startsWith("#!/usr/bin/env bun\n")).toBe(true);

    const sourcePaths = [...new Bun.Glob("src/**/*.ts").scanSync({ cwd: REPO_ROOT })].sort();
    expect(sourcePaths.length).toBeGreaterThan(0);
    for (const path of sourcePaths) {
      const text = await readText(path);
      expect({ path, nodeImport: /["']node:[a-z/]+["']/.test(text) }).toEqual({ path, nodeImport: false });
    }

    const versionParts = Bun.version.split(".").map((part) => Number.parseInt(part, 10));
    const major = versionParts[0] ?? 0;
    const minor = versionParts[1] ?? 0;
    expect(major > 1 || (major === 1 && minor >= 2)).toBe(true);

    await withTempDir("criterion-42", async (outer) => {
      const target = `${outer}/target`;
      write(target, "src/index.ts", "export const ok = true;\n");
      write(outer, "bun-bin/.keep", "");
      makeSymlink(outer, "bun-bin/bun", process.execPath);
      expect(await Bun.file(`${outer}/bun-bin/node`).exists()).toBe(false);
      const env: Record<string, string> = {};
      for (const [key, value] of Object.entries(process.env)) {
        if (value !== undefined) env[key] = value;
      }
      env.PATH = `${outer}/bun-bin`;
      const run = runCli([target], { env });
      expect(run.exitCode).toBe(0);
      expect(run.stderr).toBe("");
      expect(run.stdout).toContain("No findings");
    });
  });
});

describe("criterion 43 - the README documents the product", () => {
  test("criterion 43: the eight checks and their severities are stated", async () => {
    const readme = await readText("README.md");
    for (const id of [
      "secrets",
      "supabase-rls",
      "privileged-client",
      "unbounded-reads",
      "n-plus-one",
      "build-ignores-errors",
      "input-validation",
      "llm-cost",
    ]) {
      expect(readme).toContain(`| \`${id}\` |`);
    }
  });

  test("criterion 43: zero network, one-time download, install and local-run usage are stated", async () => {
    const readme = await readText("README.md");
    expect(readme).toContain("zero network requests");
    expect(readme).toContain("no account, API key or LLM");
    expect(readme).toContain("The first `bunx` run downloads the package");
    expect(readme).toContain("bunx mvp-doctor@0.1.0");
    expect(readme).toContain("bun run bin/mvp-doctor <path>");
    expect(readme).toContain("bunx mvp-doctor");
  });

  test("criterion 43: exit codes, config schema, read-only behavior and v0.1 limitations are stated", async () => {
    const readme = (await readText("README.md")).replace(/\s+/g, " ");
    for (const code of ["0", "1", "2"]) expect(readme).toContain(`| \`${code}\` |`);
    expect(readme).toContain(".mvp-doctor.json");
    for (const key of ["exclude", "disable", "severity", "ignore"]) expect(readme).toContain(`\`${key}\``);
    expect(readme).toContain("reason");
    expect(readme).toContain("schemaVersion: 1");
    expect(readme).toContain("read-only");
    expect(readme).toContain("never edits the repository");
    expect(readme).toContain("never applies a fix");
    expect(readme).toContain("never emits code changes");
    expect(readme).toContain("v0.1 limitations");
    for (const limitation of [
      "TypeScript and JavaScript only",
      "no full taint",
      "No remote scan",
      "No fixes and no patches",
      "No dependency CVE audit",
      "No secret rotation",
      "No git history rewrite",
      "No watch mode",
      "Only the root \`.env\` is inspected",
      "Linux, macOS and WSL",
    ]) {
      expect(readme).toContain(limitation);
    }
    expect(readme).not.toContain("--fix");
    expect(readme).not.toContain("--patch");
  });
});

describe("criterion 44 - CI runs the Bun checks only", () => {
  test("criterion 44: the workflow uses setup-bun and runs install --frozen-lockfile, typecheck and test without npm, npx or node", async () => {
    const workflow = await readText(".github/workflows/ci.yml");
    expect(workflow).toContain("oven-sh/setup-bun");
    expect(workflow).toContain("bun install --frozen-lockfile");
    expect(workflow).toContain("bun run typecheck");
    expect(workflow).toMatch(/^\s*- run: bun test$/m);
    expect(workflow).toContain("push");
    expect(workflow).toContain("pull_request");
    expect(workflow).not.toMatch(/\bnpm\b/);
    expect(workflow).not.toMatch(/\bnpx\b/);
    expect(workflow).not.toMatch(/\bnode\b/);
    expect(await Bun.file(`${REPO_ROOT}/bun.lock`).exists()).toBe(true);
  });
});

describe("criterion 45 - two runs differ only in generatedAt", () => {
  test("criterion 45: the same target twice produces identical JSON except generatedAt and identical Markdown", async () => {
    await withTempDir("criterion-45", async (directory) => {
      writeMultiFindingTarget(directory);
      const firstJson = runCli([directory, "--json"]);
      const secondJson = runCli([directory, "--json"]);
      expect(firstJson.exitCode).toBe(0);
      expect(secondJson.exitCode).toBe(0);
      const first = parseReport(firstJson);
      const second = parseReport(secondJson);
      expect(first.findings.length).toBeGreaterThanOrEqual(6);
      expect(new Set(first.findings.map((finding) => finding.id)).size).toBe(first.findings.length);

      const { generatedAt: firstGeneratedAt, ...firstRest } = first;
      const { generatedAt: secondGeneratedAt, ...secondRest } = second;
      void firstGeneratedAt;
      void secondGeneratedAt;
      expect(secondRest).toEqual(firstRest);

      const firstMarkdown = runCli([directory]);
      const secondMarkdown = runCli([directory]);
      expect(firstMarkdown.exitCode).toBe(0);
      expect(firstMarkdown.stdout).toBe(secondMarkdown.stdout);
    });
  });
});

describe("criterion 46 - the repository self-scan is clean", () => {
  test("criterion 46: scanning the repository exits 0 with No findings and the mandated fixture ignore entry", async () => {
    const run = runCli(["."]);
    expect(run.exitCode).toBe(0);
    expect(run.stderr).toBe("");
    expect(run.stdout).toContain("## Findings\nNo findings");
    const findingsSection = run.stdout.slice(
      run.stdout.indexOf("## Findings"),
      run.stdout.indexOf("## Ignored findings") === -1 ? undefined : run.stdout.indexOf("## Ignored findings"),
    );
    expect(findingsSection).not.toContain("### [");

    const report = parseReport(runCli([".", "--json"]));
    expect(report.findings).toEqual([]);
    expect(report.summary.total).toBe(0);
    expect(report.summary.ignored).toBeGreaterThan(0);
    expect(
      report.findings.filter(
        (finding) => finding.check === "secrets" && finding.file.startsWith("test/fixtures/"),
      ),
    ).toEqual([]);
    expect(
      report.ignoredFindings.some(
        (entry) =>
          entry.finding.check === "secrets" &&
          entry.finding.file.startsWith("test/fixtures/") &&
          entry.reason === "intentional fake secrets",
      ),
    ).toBe(true);

    const config = JSON.parse(await readText(".mvp-doctor.json")) as {
      ignore?: Array<{ check?: string; path?: string; reason?: string }>;
    };
    expect(config.ignore).toContainEqual({
      check: "secrets",
      path: "test/fixtures/**",
      reason: "intentional fake secrets",
    });
  });
});
