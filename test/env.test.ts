import { describe, expect, test } from "bun:test";
import { runScan } from "../src/scan";
import { runCli } from "./helpers/cli";
import {
  initRepo,
  inTempDir,
  makeSymlink,
  makeTempDir,
  removeTempDir,
  trackFile,
  writeFile,
} from "./helpers/tmp";

const FAKE_ENV = "OPENAI_API_KEY=sk-proj-not-a-real-value\n";

describe("criterion 3: tracked and ignored .env state", () => {
  test("criterion 3: untracked .env matched by .gitignore produces no finding and no skipped check", async () => {
    await inTempDir("env-ignored", async (directory) => {
      writeFile(directory, ".env", FAKE_ENV);
      writeFile(directory, ".gitignore", ".env\n");
      initRepo(directory);
      const result = await runScan(directory);
      expect(result.findings).toHaveLength(0);
      // S2: a target with no supabase/migrations directory legitimately lists supabase-rls
      // under Not verified; this assertion narrows to the env-related entries it owns.
      expect(result.skipped.filter((entry) => entry.name !== "supabase-rls")).toHaveLength(0);
    });
  });

  test("criterion 3: untracked .env not matched by .gitignore is high at .env:1 with the append remediation", async () => {
    await inTempDir("env-not-ignored", async (directory) => {
      writeFile(directory, ".env", FAKE_ENV);
      writeFile(directory, ".gitignore", "node_modules/\n");
      initRepo(directory);
      const result = await runScan(directory);
      expect(result.findings).toHaveLength(1);
      const finding = result.findings[0];
      expect(finding.code).toBe("env-not-ignored");
      expect(finding.severity).toBe("high");
      expect(finding.file).toBe(".env");
      expect(finding.line).toBe(1);
      expect(finding.remediation).toBe("append .env to .gitignore");
      // S2: supabase-rls is Not verified without a migrations directory; no other skip belongs here.
      expect(result.skipped.filter((entry) => entry.name !== "supabase-rls")).toHaveLength(0);
    });
  });

  test("criterion 3: tracked .env is critical even when .gitignore matches and says .gitignore does not untrack", async () => {
    await inTempDir("env-tracked", async (directory) => {
      writeFile(directory, ".env", FAKE_ENV);
      writeFile(directory, ".gitignore", ".env\n");
      initRepo(directory);
      trackFile(directory, ".env");
      const result = await runScan(directory);
      expect(result.findings).toHaveLength(1);
      const finding = result.findings[0];
      expect(finding.code).toBe("tracked-env");
      expect(finding.severity).toBe("critical");
      expect(finding.file).toBe(".env");
      expect(finding.line).toBe(1);
      expect(finding.remediation).toBe("rotate the key and git rm --cached .env");
      expect(finding.title).toContain(".gitignore does not untrack a file");
    });
  });

  test("criterion 3: target outside a git repository lists git tracked status under Not verified and emits no finding", async () => {
    await inTempDir("env-no-repo", async (directory) => {
      writeFile(directory, ".env", FAKE_ENV);
      const result = await runScan(directory);
      expect(result.findings).toHaveLength(0);
      expect(result.skipped.map((skipped) => skipped.name)).toContain("git tracked status");
    });
  });

  test("criterion 3: git being unavailable lists git tracked status under Not verified and emits no finding", async () => {
    await inTempDir("env-no-git", async (directory) => {
      writeFile(directory, ".env", FAKE_ENV);
      const run = runCli([directory], { env: { PATH: "/nonexistent-bin" } });
      expect(run.exitCode).toBe(0);
      expect(run.stdout).toContain("No findings");
      expect(run.stdout).toContain("- git tracked status:");
      expect(run.stderr).toBe("");
    });
  });

  test("criterion 3: a symlinked .gitignore is Not verified, is not read, and suppresses the ignore-state finding", async () => {
    const outside = makeTempDir("env-symlink-target");
    try {
      writeFile(outside, "ignore.txt", ".env\n");
      await inTempDir("env-symlink", async (directory) => {
        expect(await Bun.file(`${outside}/ignore.txt`).exists()).toBe(true);
        // The symlink target says .env is ignored; the tool must not follow the link.
        writeFile(directory, ".env", FAKE_ENV);
        makeSymlink(directory, ".gitignore", `${outside}/ignore.txt`);
        initRepo(directory);
        const result = await runScan(directory);
        expect(result.findings).toHaveLength(0);
        expect(result.skipped.map((skipped) => skipped.name)).toContain(".gitignore is a symlink");
        expect(result.skipped.some((skipped) => skipped.name === "git tracked status")).toBe(false);
      });
    } finally {
      removeTempDir(outside);
    }
  });

  test("criterion 3: a symlinked .gitignore still leaves a tracked .env critical", async () => {
    const outside = makeTempDir("env-symlink-tracked-target");
    try {
      writeFile(outside, "ignore.txt", ".env\n");
      await inTempDir("env-symlink-tracked", async (directory) => {
        expect(await Bun.file(`${outside}/ignore.txt`).exists()).toBe(true);
        writeFile(directory, ".env", FAKE_ENV);
        makeSymlink(directory, ".gitignore", `${outside}/ignore.txt`);
        initRepo(directory);
        trackFile(directory, ".env");
        const result = await runScan(directory);
        expect(result.findings.map((finding) => finding.code)).toEqual(["tracked-env"]);
        expect(result.findings[0].severity).toBe("critical");
        expect(result.skipped.map((skipped) => skipped.name)).toContain(".gitignore is a symlink");
      });
    } finally {
      removeTempDir(outside);
    }
  });

  test("criterion 3: no root .env means no env finding and no git tracked status entry", async () => {
    await inTempDir("env-absent", async (directory) => {
      writeFile(directory, ".gitignore", "node_modules/\n");
      writeFile(directory, "src/index.ts", "export const ok = true;\n");
      initRepo(directory);
      const result = await runScan(directory);
      expect(result.findings).toHaveLength(0);
      // S2: supabase-rls is Not verified without a migrations directory; no other skip belongs here.
      expect(result.skipped.filter((entry) => entry.name !== "supabase-rls")).toHaveLength(0);
    });
  });

  test("criterion 3 (negative): a .gitignore entry for .env.local does not count as ignoring .env", async () => {
    await inTempDir("env-other-pattern", async (directory) => {
      writeFile(directory, ".env", FAKE_ENV);
      writeFile(directory, ".gitignore", ".env.local\n");
      initRepo(directory);
      const result = await runScan(directory);
      expect(result.findings.map((finding) => finding.code)).toEqual(["env-not-ignored"]);
    });
  });

  test("criterion 3 (negative): an empty .gitignore does not ignore .env", async () => {
    await inTempDir("env-empty-ignore", async (directory) => {
      writeFile(directory, ".env", FAKE_ENV);
      writeFile(directory, ".gitignore", "# nothing here\n\n");
      initRepo(directory);
      const result = await runScan(directory);
      expect(result.findings.map((finding) => finding.code)).toEqual(["env-not-ignored"]);
    });
  });

  test("criterion 10: the fixed git command does not modify the index", async () => {
    await inTempDir("env-index", async (directory) => {
      writeFile(directory, ".env", FAKE_ENV);
      writeFile(directory, ".gitignore", ".env\n");
      initRepo(directory);
      trackFile(directory, ".env");
      const indexPath = `${directory}/.git/index`;
      const before = new Uint8Array(await Bun.file(indexPath).arrayBuffer());
      await runScan(directory);
      const after = new Uint8Array(await Bun.file(indexPath).arrayBuffer());
      expect(after.length).toBe(before.length);
      expect(Buffer.from(after).equals(Buffer.from(before))).toBe(true);
    });
  });
});
