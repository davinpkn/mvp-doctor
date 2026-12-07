import { describe, expect, test } from "bun:test";
import { runScan } from "../src/scan";
import { runCli } from "./helpers/cli";
import {
  inTempDir,
  initRepo,
  makeDirectory,
  makeSymlink,
  makeTempDir,
  removeTempDir,
  trackFile,
  treeHash,
  writeFile,
} from "./helpers/tmp";

const KEY = "sk-proj-AbCdEfGhIjKlMnOpQrStUvWx";
const KEY_LINE = `export const leaked = "${KEY}";\n`;

describe("criterion 4: excluded and unreadable inputs are not reported", () => {
  test("criterion 4: a secret under node_modules, .git, dist, build, .next or coverage is not reported and is counted", async () => {
    await inTempDir("excluded", async (directory) => {
      writeFile(directory, "src/index.ts", "export const ok = true;\n");
      for (const excluded of ["node_modules/pkg", ".git/x", "dist", "build", ".next", "coverage"]) {
        writeFile(directory, `${excluded}/leak.ts`, KEY_LINE);
      }
      const result = await runScan(directory);
      expect(result.findings).toHaveLength(0);
      expect(result.notes.skippedPaths).toBeGreaterThanOrEqual(6);
      expect(result.notes.details).toContain("excluded directory: node_modules");
    });
  });

  test("criterion 4 (control): the same secret in src is reported with a location", async () => {
    await inTempDir("excluded-control", async (directory) => {
      writeFile(directory, "src/leak.ts", KEY_LINE);
      const result = await runScan(directory);
      expect(result.findings).toHaveLength(1);
      expect(result.findings[0].code).toBe("openai-key");
      expect(result.findings[0].file).toBe("src/leak.ts");
      expect(result.findings[0].line).toBe(1);
    });
  });

  test("criterion 4: a secret behind a symlink outside the root is not reported and the symlink is counted", async () => {
    const outside = makeTempDir("outside-root");
    try {
      writeFile(outside, "leak.ts", KEY_LINE);
      expect(await Bun.file(`${outside}/leak.ts`).exists()).toBe(true);
      await inTempDir("symlink-outside", async (directory) => {
        writeFile(directory, "src/index.ts", "export const ok = true;\n");
        makeSymlink(directory, "src/leak.ts", `${outside}/leak.ts`);
        const result = await runScan(directory);
        expect(result.findings).toHaveLength(0);
        expect(result.notes.skippedPaths).toBeGreaterThanOrEqual(1);
        expect(result.notes.details).toContain("skipped symlink: src/leak.ts");
      });
    } finally {
      removeTempDir(outside);
    }
  });

  test("criterion 4: an empty directory is a directory, not a skipped symlink", async () => {
    await inTempDir("empty-dirs", async (directory) => {
      writeFile(directory, "src/index.ts", "export const ok = true;\n");
      makeDirectory(directory, "empty");
      makeDirectory(directory, "src/empty");
      makeDirectory(directory, "nested/deeper");
      const result = await runScan(directory);
      expect(result.findings).toHaveLength(0);
      expect(result.notes.filesScanned).toBe(1);
      expect(result.notes.skippedPaths).toBe(0);
      expect(result.notes.details.some((detail) => detail.includes("skipped symlink"))).toBe(false);
    });
  });

  test("criterion 4: an empty excluded directory is still counted once", async () => {
    await inTempDir("empty-excluded", async (directory) => {
      writeFile(directory, "src/index.ts", "export const ok = true;\n");
      makeDirectory(directory, "node_modules");
      const result = await runScan(directory);
      expect(result.notes.skippedPaths).toBe(1);
      expect(result.notes.details).toContain("excluded directory: node_modules");
      expect(result.notes.details.some((detail) => detail.includes("skipped symlink"))).toBe(false);
    });
  });

  test("criterion 4: a symlinked file is a skipped non-regular entry and its content is never reported", async () => {
    const outside = makeTempDir("symlinked-file-target");
    try {
      writeFile(outside, "leak.ts", KEY_LINE);
      expect(await Bun.file(`${outside}/leak.ts`).exists()).toBe(true);
      await inTempDir("symlinked-file", async (directory) => {
        writeFile(directory, "src/index.ts", "export const ok = true;\n");
        makeSymlink(directory, "src/leak.ts", `${outside}/leak.ts`);
        const result = await runScan(directory);
        expect(result.findings).toHaveLength(0);
        expect(result.notes.filesScanned).toBe(1);
        expect(result.notes.skippedPaths).toBe(1);
        expect(result.notes.details).toContain("skipped symlink: src/leak.ts");
      });
    } finally {
      removeTempDir(outside);
    }
  });

  test("criterion 4: a symlink is never read, even when its target is inside the root", async () => {
    await inTempDir("symlinked-file-inside", async (directory) => {
      writeFile(directory, "src/real.ts", KEY_LINE);
      makeSymlink(directory, "src/leak.ts", `${directory}/src/real.ts`);
      const result = await runScan(directory);
      expect(result.findings.map((finding) => finding.file)).toEqual(["src/real.ts"]);
      expect(result.notes.skippedPaths).toBe(1);
      expect(result.notes.details).toContain("skipped symlink: src/leak.ts");
    });
  });

  test("criterion 4: a binary file and a file above 1 MiB are skipped and counted", async () => {
    await inTempDir("binary-large", async (directory) => {
      writeFile(directory, "bin/blob.ts", `\u0000${KEY_LINE}`);
      writeFile(directory, "big/generated.ts", `${KEY_LINE}${"x".repeat(1024 * 1024)}`);
      const result = await runScan(directory);
      expect(result.findings).toHaveLength(0);
      expect(result.notes.skippedPaths).toBeGreaterThanOrEqual(2);
      expect(result.notes.details.some((detail) => detail.startsWith("skipped binary file: bin/blob.ts"))).toBe(true);
      expect(result.notes.details.some((detail) => detail.startsWith("skipped large file: big/generated.ts"))).toBe(true);
    });
  });

  test("criterion 4: the root .env content is never scanned as source text", async () => {
    await inTempDir("env-not-source", async (directory) => {
      writeFile(directory, ".env", `OPENAI_API_KEY=${KEY}\n`);
      const result = await runScan(directory);
      expect(result.findings).toHaveLength(0);
    });
  });
});

describe("criterion 7: the scan is read-only", () => {
  test("criterion 7: a default CLI scan leaves every target file byte-identical", async () => {
    await inTempDir("read-only", async (directory) => {
      writeFile(directory, ".env", "OPENAI_API_KEY=not-a-real-value\n");
      writeFile(directory, ".gitignore", ".env\n");
      writeFile(directory, "src/config.ts", KEY_LINE);
      writeFile(directory, "package.json", '{"name":"fixture"}\n');
      initRepo(directory);
      trackFile(directory, ".env");
      trackFile(directory, ".gitignore");
      trackFile(directory, "src/config.ts");
      trackFile(directory, "package.json");
      const before = await treeHash(directory);
      const run = runCli([directory]);
      expect(run.exitCode).toBe(0);
      expect(run.stdout).toContain("- evidence: sk-\u2026<redacted>");
      expect(await treeHash(directory)).toBe(before);
    });
  });

  test("criterion 7 (control): the tree hash detects a changed file", async () => {
    await inTempDir("read-only-control", async (directory) => {
      writeFile(directory, "src/config.ts", "export const value = 1;\n");
      const before = await treeHash(directory);
      writeFile(directory, "src/config.ts", "export const value = 2;\n");
      expect(await treeHash(directory)).not.toBe(before);
    });
  });
});
