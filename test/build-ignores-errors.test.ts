import { describe, expect, test } from "bun:test";
import { runScan } from "../src/scan";
import type { Finding } from "../src/types";
import { repoRoot } from "./helpers/cli";
import { inTempDir, writeFile } from "./helpers/tmp";

const fixture = repoRoot + "/test/fixtures/build-errors";
const REMEDIATION = "removing this flag may expose existing build errors and block the next deploy";

function buildFindings(findings: Finding[]): Finding[] {
  return findings.filter((finding) => finding.check === "build-ignores-errors");
}

function byLine(findings: Finding[]): Finding[] {
  return [...findings].sort((left, right) => left.line - right.line);
}

function lineOfText(source: string, needle: string): number {
  return source.split("\n").findIndex((line) => line.includes(needle)) + 1;
}

async function scanFiles(files: Record<string, string>): Promise<Finding[]> {
  let captured: Finding[] = [];
  await inTempDir("build-errors-case", async (directory) => {
    for (const [path, text] of Object.entries(files)) writeFile(directory, path, text);
    const result = await runScan(directory);
    captured = buildFindings(result.findings);
  });
  return captured;
}

function readFixture(path: string): Promise<string> {
  return Bun.file(fixture + "/" + path).text();
}

describe("criterion 26: next.config build flags", () => {
  test("criterion 26: the fixture reports both flags at their lines as high with the exact remediation", async () => {
    const source = await readFixture("next.config.ts");
    const result = await runScan(fixture);
    const findings = byLine(buildFindings(result.findings).filter((finding) => finding.file === "next.config.ts"));

    expect(findings.map((finding) => finding.code)).toEqual([
      "next-ignore-during-builds",
      "next-ignore-build-errors",
    ]);
    expect(findings.map((finding) => finding.line)).toEqual([
      lineOfText(source, "ignoreDuringBuilds: true"),
      lineOfText(source, "ignoreBuildErrors: true"),
    ]);
    for (const finding of findings) {
      expect(finding.severity).toBe("high");
      expect(finding.confidence).toBe("certain");
      expect(finding.remediation).toBe(REMEDIATION);
    }
  });

  test("criterion 26 (negative): false flags and unrelated typescript properties stay clean", async () => {
    const result = await runScan(fixture);
    expect(buildFindings(result.findings).filter((finding) => finding.file === "apps/web/next.config.mjs")).toHaveLength(0);

    const source = [
      "const nextConfig = {",
      "  eslint: { ignoreDuringBuilds: false },",
      '  typescript: { ignoreBuildErrors: false, tsconfigPath: "./tsconfig.json" },',
      "};",
      "export default nextConfig;",
    ].join("\n");
    expect(await scanFiles({ "next.config.ts": source })).toHaveLength(0);
  });

  test("criterion 26: every next.config extension is covered", async () => {
    const source = ["export default {", "  typescript: { ignoreBuildErrors: true },", "};"].join("\n");
    for (const extension of ["js", "mjs", "cjs", "ts", "mts", "cts"]) {
      const findings = await scanFiles({ [`next.config.${extension}`]: source });
      expect(findings).toHaveLength(1);
      expect(findings[0].line).toBe(2);
      expect(findings[0].code).toBe("next-ignore-build-errors");
    }
  });

  test("criterion 26: eslint ignoreDuringBuilds alone is reported at its line", async () => {
    const source = ["export default {", "  eslint: { ignoreDuringBuilds: true },", "};"].join("\n");
    const findings = await scanFiles({ "next.config.mjs": source });
    expect(findings).toHaveLength(1);
    expect(findings[0].code).toBe("next-ignore-during-builds");
    expect(findings[0].line).toBe(2);
  });
});

describe("criterion 27: package.json scripts that end with || true", () => {
  test("criterion 27: the fixture reports build and lint at the script lines with the exact remediation", async () => {
    const source = await readFixture("package.json");
    const result = await runScan(fixture);
    const findings = byLine(buildFindings(result.findings).filter((finding) => finding.file === "package.json"));

    expect(findings.map((finding) => finding.line)).toEqual([
      lineOfText(source, '"build": "next build --no-lint || true"'),
      lineOfText(source, '"lint": "eslint . || true"'),
    ]);
    for (const finding of findings) {
      expect(finding.code).toBe("script-swallows-failure");
      expect(finding.severity).toBe("high");
      expect(finding.remediation).toBe(REMEDIATION);
    }
  });

  test("criterion 27 (negative): next build without || true and a non-build script with || true stay clean", async () => {
    const source = await readFixture("package.json");
    const result = await runScan(fixture);
    const lines = buildFindings(result.findings)
      .filter((finding) => finding.file === "package.json")
      .map((finding) => finding.line);

    expect(lines).not.toContain(lineOfText(source, '"typecheck": "tsc --noEmit"'));
    expect(lines).not.toContain(lineOfText(source, '"test": "vitest run || true"'));

    const packageJson = JSON.stringify(
      {
        name: "clean-scripts",
        scripts: { build: "next build", test: "vitest run || true", dev: "next dev || true" },
      },
      null,
      2,
    );
    expect(await scanFiles({ "package.json": packageJson })).toHaveLength(0);
  });

  test("criterion 27: build, typecheck and lint are each reported while dev stays clean", async () => {
    const packageJson = JSON.stringify(
      {
        name: "swallowed",
        scripts: {
          build: "next build || true",
          typecheck: "tsc --noEmit || true",
          lint: "eslint . || true",
          dev: "next dev || true",
        },
      },
      null,
      2,
    );
    const findings = await scanFiles({ "package.json": packageJson });
    expect(findings.map((finding) => finding.line)).toEqual([
      lineOfText(packageJson, '"build"'),
      lineOfText(packageJson, '"typecheck"'),
      lineOfText(packageJson, '"lint"'),
    ]);
    expect(findings.map((finding) => finding.line)).not.toContain(lineOfText(packageJson, '"dev"'));
  });

  test("criterion 27: a nested package.json is reported at its own script line", async () => {
    const source = await readFixture("packages/app/package.json");
    const result = await runScan(fixture);
    const findings = buildFindings(result.findings).filter((finding) => finding.file === "packages/app/package.json");

    expect(findings).toHaveLength(1);
    expect(findings[0].line).toBe(lineOfText(source, '"build": "next build || true"'));
  });
});
