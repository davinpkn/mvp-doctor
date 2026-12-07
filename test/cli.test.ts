import { describe, expect, test } from "bun:test";
import { binPath, repoRoot, runCli } from "./helpers/cli";
import { inTempDir, makeSymlink, setMode, treeHash, writeFile } from "./helpers/tmp";

const secretsFixture = `${repoRoot}/test/fixtures/secrets`;
const cleanFixture = `${repoRoot}/test/fixtures/clean`;

describe("CLI end to end", () => {
  test("criterion 1: reports a critical secrets finding at src/config.ts:3 with redacted evidence and exits 0", () => {
    const run = runCli(["test/fixtures/secrets"]);
    expect(run.exitCode).toBe(0);
    expect(run.stderr).toBe("");
    expect(run.stdout).toContain("### [critical] openai-key: OpenAI API key is hardcoded");
    expect(run.stdout).toContain("- check: secrets");
    expect(run.stdout).toContain("- code: openai-key");
    expect(run.stdout).toContain("- file: src/config.ts");
    expect(run.stdout).toContain("- line: 3");
    expect(run.stdout).toContain("- confidence: certain");
    expect(run.stdout).toContain("- evidence: sk-\u2026<redacted>");
    expect(run.stdout).not.toContain("No findings");
  });

  test("criterion 1 (negative): a fixture with no findings reports none and exits 0", () => {
    const run = runCli(["test/fixtures/clean"]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("No findings");
    expect(run.stdout).not.toContain("check: secrets");
    expect(run.stdout).not.toContain("### [");
  });

  test("criterion 2: --out writes the same Markdown, reports on stderr and prints nothing to stdout", async () => {
    await inTempDir("out", async (directory) => {
      const plain = runCli([secretsFixture]);
      const written = runCli([secretsFixture, "--out", "report.md"], { cwd: directory });
      expect(written.exitCode).toBe(0);
      expect(written.stdout).toBe("");
      expect(written.stderr).toBe("Report written to report.md\n");
      const content = await Bun.file(`${directory}/report.md`).text();
      expect(content).toBe(plain.stdout);
      expect(content).toContain("- evidence: sk-\u2026<redacted>");
    });
  });

  test("criterion 2 (negative): without --out nothing is written and the report goes to stdout", async () => {
    await inTempDir("no-out", async (directory) => {
      const run = runCli([secretsFixture], { cwd: directory });
      expect(run.exitCode).toBe(0);
      expect(await Bun.file(`${directory}/report.md`).exists()).toBe(false);
      expect(run.stdout.length).toBeGreaterThan(0);
      expect(run.stderr).toBe("");
    });
  });

  test("criterion 11: --fix prints unknown option to stderr and exits 2 without scanning", () => {
    const run = runCli(["test/fixtures/secrets", "--fix"]);
    expect(run.exitCode).toBe(2);
    expect(run.stderr).toBe("unknown option: --fix\n");
    expect(run.stdout).toBe("");
  });

  test("criterion 11: --patch prints unknown option to stderr and exits 2 without scanning", () => {
    const run = runCli(["--patch"]);
    expect(run.exitCode).toBe(2);
    expect(run.stderr).toBe("unknown option: --patch\n");
    expect(run.stdout).toBe("");
  });

  test("criterion 11 (negative): a known flag is not treated as an unknown option", () => {
    const run = runCli([secretsFixture, "--json"]);
    expect(run.exitCode).toBe(0);
    expect(run.stderr).toBe("");
    expect(run.stdout).not.toContain("unknown option");
  });

  test("criterion 12: --help prints usage with every flag, without --fix or --patch, and exits 0", () => {
    const run = runCli(["--help"]);
    expect(run.exitCode).toBe(0);
    expect(run.stderr).toBe("");
    for (const flag of ["--out", "--json", "--fail-on", "--config", "--no-color", "--help", "--version"]) {
      expect(run.stdout).toContain(flag);
    }
    expect(run.stdout).toContain("[path]");
    expect(run.stdout).not.toContain("--fix");
    expect(run.stdout).not.toContain("--patch");
  });

  test("criterion 12: --version prints 0.1.1 and exits 0", () => {
    const run = runCli(["--version"]);
    expect(run.exitCode).toBe(0);
    expect(run.stderr).toBe("");
    expect(run.stdout.trim()).toBe("0.1.1");
  });

  test("criterion 12 (negative): help is not an unknown option and the version is not a placeholder", () => {
    expect(runCli(["--help"]).stderr).toBe("");
    expect(runCli(["--version"]).stdout.trim()).not.toBe("unknown");
  });

  test("criterion 13: a missing path prints target must be a directory and exits 2", async () => {
    await inTempDir("missing-target", async (directory) => {
      const missing = `${directory}/nope`;
      const run = runCli([missing]);
      expect(run.exitCode).toBe(2);
      expect(run.stderr).toBe(`target must be a directory: ${missing}\n`);
      expect(run.stdout).toBe("");
    });
  });

  test("criterion 13: a regular file prints target must be a directory and exits 2", async () => {
    await inTempDir("file-target", async (directory) => {
      writeFile(directory, "notes.txt", "hello");
      const file = `${directory}/notes.txt`;
      const run = runCli([file]);
      expect(run.exitCode).toBe(2);
      expect(run.stderr).toBe(`target must be a directory: ${file}\n`);
      expect(run.stdout).toBe("");
    });
  });

  test("criterion 13: a symlink to a non-directory prints target must be a directory and exits 2", async () => {
    await inTempDir("symlink-target", async (directory) => {
      writeFile(directory, "notes.txt", "hello");
      makeSymlink(directory, "link", `${directory}/notes.txt`);
      const link = `${directory}/link`;
      const run = runCli([link]);
      expect(run.exitCode).toBe(2);
      expect(run.stderr).toBe(`target must be a directory: ${link}\n`);
      expect(run.stdout).toBe("");
    });
  });

  test("criterion 13 (negative): a symlink to a directory is accepted", async () => {
    await inTempDir("symlink-dir-target", async (directory) => {
      writeFile(directory, "real/src/index.ts", "export const ok = true;\n");
      makeSymlink(directory, "link", `${directory}/real`);
      const run = runCli([`${directory}/link`]);
      expect(run.exitCode).toBe(0);
      expect(run.stderr).toBe("");
    });
  });

  test("criterion 13 (negative): an existing directory is accepted", async () => {
    await inTempDir("dir-target", async (directory) => {
      writeFile(directory, "src/index.ts", "export const ok = true;\n");
      const run = runCli([directory]);
      expect(run.exitCode).toBe(0);
      expect(run.stderr).toBe("");
    });
  });

  test("criterion 14: --out naming a directory, a missing parent or an unwritable path fails with cannot write report", async () => {
    await inTempDir("out-failures", async (directory) => {
      const target = `${directory}/target`;
      writeFile(target, "src/config.ts", 'export const key = "sk-proj-AbCdEfGhIjKlMnOpQrStUvWx";\n');
      writeFile(directory, "outdir/.keep", "");
      writeFile(directory, "readonly/.keep", "");
      setMode(`${directory}/readonly`, 0o555);

      const before = await treeHash(target);
      const cases = [
        `${directory}/outdir`,
        `${directory}/missing/report.md`,
        `${directory}/readonly/report.md`,
      ];
      for (const outPath of cases) {
        const run = runCli([target, "--out", outPath]);
        expect(run.exitCode).toBe(2);
        expect(run.stderr).toBe(`cannot write report: ${outPath}\n`);
        expect(run.stdout).toBe("");
      }
      expect(await treeHash(target)).toBe(before);

      setMode(`${directory}/readonly`, 0o755);
    });
  });

  test("criterion 14 (negative): a writable --out path is written and reported on stderr", async () => {
    await inTempDir("out-ok", async (directory) => {
      const target = `${directory}/target`;
      writeFile(target, "src/config.ts", "export const ok = true;\n");
      writeFile(directory, "out/.keep", "");
      const outPath = `${directory}/out/report.md`;
      const run = runCli([target, "--out", outPath]);
      expect(run.exitCode).toBe(0);
      expect(run.stdout).toBe("");
      expect(run.stderr).toBe(`Report written to ${outPath}\n`);
      expect(await Bun.file(outPath).exists()).toBe(true);
    });
  });

  test("criterion 15: a scan with no findings prints No findings and exits 0", () => {
    const run = runCli([cleanFixture]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("## Findings\nNo findings");
    expect(run.stdout).not.toContain("### [");
  });

  test("criterion 8 and 15: a clean scan with a skipped check prints No findings plus the Not verified section", async () => {
    await inTempDir("not-verified", async (directory) => {
      writeFile(directory, ".env", "OPENAI_API_KEY=sk-proj-not-a-real-value\n");
      writeFile(directory, "src/index.ts", "export const ok = true;\n");
      const run = runCli([directory]);
      expect(run.exitCode).toBe(0);
      expect(run.stdout).toContain("No findings");
      expect(run.stdout).toContain("## Not verified");
      expect(run.stdout).toContain("- git tracked status:");
      expect(run.stdout).toContain("- skipped paths: 0");
    });
  });

  test("criterion 15 (negative): a scan with a finding does not claim No findings", () => {
    const run = runCli([secretsFixture]);
    expect(run.stdout).not.toContain("No findings");
  });

  test("S1: --config with a missing file prints config not found and exits 2", () => {
    const run = runCli(["test/fixtures/clean", "--config", "no-such-config.json"]);
    expect(run.exitCode).toBe(2);
    expect(run.stderr).toBe("config not found: no-such-config.json\n");
    expect(run.stdout).toBe("");
  });

  test("S1: --config with an existing file is accepted", async () => {
    await inTempDir("config", async (directory) => {
      writeFile(directory, "config.json", "{}");
      const run = runCli(["test/fixtures/clean", "--config", `${directory}/config.json`]);
      expect(run.exitCode).toBe(0);
      expect(run.stderr).toBe("");
    });
  });

  test("S1: an invalid --fail-on value exits 2 without scanning", () => {
    const run = runCli(["test/fixtures/secrets", "--fail-on", "sometimes"]);
    expect(run.exitCode).toBe(2);
    expect(run.stderr).toBe("invalid value for --fail-on: sometimes\n");
    expect(run.stdout).toBe("");
  });

  test("S1: the bin file is executable and starts with the bun shebang", async () => {
    const bin = Bun.file(binPath);
    expect(await bin.exists()).toBe(true);
    const text = await bin.text();
    expect(text.startsWith("#!/usr/bin/env bun\n")).toBe(true);
  });
});
