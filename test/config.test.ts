import { describe, expect, test } from "bun:test";
import { repoRoot, runCli } from "./helpers/cli";
import { inTempDir, writeFile } from "./helpers/tmp";

const configIgnore = `${repoRoot}/test/fixtures/config-ignore`;
const configDisable = `${repoRoot}/test/fixtures/config-disable`;
const configSeverity = `${repoRoot}/test/fixtures/config-severity`;
const configExclude = `${repoRoot}/test/fixtures/config-exclude`;
const secretsFixture = `${repoRoot}/test/fixtures/secrets`;
const queriesFixture = `${repoRoot}/test/fixtures/queries`;
const cleanFixture = `${repoRoot}/test/fixtures/clean`;

interface JsonReport {
  schemaVersion: number;
  tool: { name: string; version: string };
  summary: {
    critical: number;
    high: number;
    medium: number;
    low: number;
    info: number;
    total: number;
    ignored: number;
    disabled: number;
  };
  findings: Array<{ check: string; code: string; severity: string; file: string; line: number }>;
  skippedChecks: Array<{ name: string; reason: string }>;
  ignoredFindings: Array<{ finding: { check: string; file: string }; reason: string }>;
}

function parseReport(stdout: string): JsonReport {
  return JSON.parse(stdout) as JsonReport;
}

async function writeEmptyConfig(directory: string): Promise<string> {
  const path = `${directory}/empty.json`;
  writeFile(directory, "empty.json", "{}\n");
  return path;
}

describe("criterion 32: --json is one stable object with no ANSI", () => {
  test("criterion 32: --json prints the contract object and counts the ignored finding", () => {
    const run = runCli([configIgnore, "--json"]);
    expect(run.exitCode).toBe(0);
    expect(run.stderr).toBe("");
    expect(run.stdout).not.toContain("\u001b[");
    expect(run.stdout.trim().startsWith("{")).toBe(true);
    expect(run.stdout.trim().endsWith("}")).toBe(true);

    const parsed = parseReport(run.stdout);
    expect(Object.keys(parsed)).toEqual([
      "schemaVersion",
      "tool",
      "summary",
      "findings",
      "skippedChecks",
      "ignoredFindings",
      "generatedAt",
      "target",
      "scanNotes",
    ]);
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.tool.name).toBe("mvp-doctor");
    expect(parsed.summary.ignored).toBe(1);
    expect(parsed.summary.total).toBe(1);
    expect(parsed.findings).toHaveLength(1);
    expect(parsed.findings[0]?.file).toBe("src/app.ts");
    expect(parsed.findings[0]?.check).toBe("unbounded-reads");
    expect(Array.isArray(parsed.skippedChecks)).toBe(true);
    expect(parsed.ignoredFindings).toHaveLength(1);
    expect(parsed.ignoredFindings[0]?.finding.file).toBe("scripts/deep/seed.ts");
    expect(parsed.ignoredFindings[0]?.reason).toBe("admin script");
  });

  test("criterion 32 (negative): an empty report has the same keys and empty arrays, never Markdown", () => {
    const run = runCli([cleanFixture, "--json"]);
    expect(run.exitCode).toBe(0);
    const parsed = parseReport(run.stdout);
    expect(Object.keys(parsed)).toEqual([
      "schemaVersion",
      "tool",
      "summary",
      "findings",
      "skippedChecks",
      "ignoredFindings",
      "generatedAt",
      "target",
      "scanNotes",
    ]);
    expect(parsed.findings).toEqual([]);
    expect(parsed.ignoredFindings).toEqual([]);
    expect(parsed.summary).toEqual({
      critical: 0,
      high: 0,
      medium: 0,
      low: 0,
      info: 0,
      total: 0,
      ignored: 0,
      disabled: 0,
    });
    expect(run.stdout).not.toContain("## Summary");
    expect(run.stdout).not.toContain("\u001b[");
  });
});

describe("criterion 35: an ignore rule removes matching findings and records the reason", () => {
  test("criterion 35: scripts/** is ignored with reason, src stays and summary.ignored is 1", () => {
    const run = runCli([configIgnore, "--json"]);
    expect(run.exitCode).toBe(0);
    const parsed = parseReport(run.stdout);
    expect(parsed.summary.ignored).toBe(1);
    expect(parsed.findings.map((finding) => finding.file)).toEqual(["src/app.ts"]);
    expect(parsed.ignoredFindings).toHaveLength(1);
    expect(parsed.ignoredFindings[0]?.finding.file).toBe("scripts/deep/seed.ts");
    expect(parsed.ignoredFindings[0]?.reason).toBe("admin script");
  });

  test("criterion 35: the Markdown report lists the ignored finding with its reason", () => {
    const run = runCli([configIgnore]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("- ignored: 1");
    expect(run.stdout).toContain("## Ignored findings");
    expect(run.stdout).toContain("- file: scripts/deep/seed.ts");
    expect(run.stdout).toContain("- reason: admin script");
    const findingsSection = run.stdout.split("## Ignored findings")[0] ?? "";
    expect(findingsSection).toContain("- file: src/app.ts");
    expect(findingsSection).not.toContain("scripts/deep/seed.ts");
  });

  test("criterion 35 (negative): a glob outside the finding path ignores nothing", async () => {
    await inTempDir("ignore-outside", async (directory) => {
      const configPath = `${directory}/config.json`;
      writeFile(directory, "config.json", JSON.stringify({ ignore: [{ check: "unbounded-reads", path: "src/**", reason: "app" }] }));
      const run = runCli([configIgnore, "--json", "--config", configPath]);
      expect(run.exitCode).toBe(0);
      const parsed = parseReport(run.stdout);
      expect(parsed.summary.ignored).toBe(1);
      expect(parsed.findings.map((finding) => finding.file)).toEqual(["scripts/deep/seed.ts"]);
      expect(parsed.ignoredFindings[0]?.finding.file).toBe("src/app.ts");
    });
  });
});

describe("criterion 36: an ignore without a reason fails before scanning", () => {
  test("criterion 36: a missing, empty or whitespace-only reason prints the error and exits 2", async () => {
    await inTempDir("ignore-reason", async (directory) => {
      writeFile(directory, "src/index.ts", "export const ok = true;\n");
      const entries: unknown[] = [
        { ignore: [{ check: "unbounded-reads", path: "scripts/**" }] },
        { ignore: [{ check: "unbounded-reads", path: "scripts/**", reason: "" }] },
        { ignore: [{ check: "unbounded-reads", path: "scripts/**", reason: "   " }] },
      ];
      for (const entry of entries) {
        writeFile(directory, ".mvp-doctor.json", JSON.stringify(entry));
        const run = runCli([directory]);
        expect(run.exitCode).toBe(2);
        expect(run.stderr).toBe("ignore reason required: unbounded-reads scripts/**\n");
        expect(run.stdout).toBe("");
      }
    });
  });

  test("criterion 36 (negative): a non-empty reason is accepted and the scan runs", async () => {
    await inTempDir("ignore-reason-ok", async (directory) => {
      writeFile(directory, "src/index.ts", "export const ok = true;\n");
      writeFile(
        directory,
        ".mvp-doctor.json",
        JSON.stringify({ ignore: [{ check: "unbounded-reads", path: "scripts/**", reason: "accepted risk" }] }),
      );
      const run = runCli([directory]);
      expect(run.exitCode).toBe(0);
      expect(run.stderr).toBe("");
      expect(run.stdout).toContain("- ignored: 0");
    });
  });
});

describe("criterion 37: an unknown key or check id fails before scanning", () => {
  test("criterion 37: an unknown top-level key prints unknown config key and exits 2", async () => {
    await inTempDir("unknown-key", async (directory) => {
      writeFile(directory, "src/index.ts", "export const ok = true;\n");
      writeFile(directory, ".mvp-doctor.json", JSON.stringify({ bogus: true }));
      const run = runCli([directory]);
      expect(run.exitCode).toBe(2);
      expect(run.stderr).toBe("unknown config key: bogus\n");
      expect(run.stdout).toBe("");
    });
  });

  test("criterion 37: an unknown check id in disable, severity and ignore prints unknown check and exits 2", async () => {
    await inTempDir("unknown-check", async (directory) => {
      writeFile(directory, "src/index.ts", "export const ok = true;\n");
      const configs = [
        JSON.stringify({ disable: ["nope"] }),
        JSON.stringify({ severity: { nope: "high" } }),
        JSON.stringify({ ignore: [{ check: "nope", path: "src/**", reason: "why" }] }),
      ];
      for (const config of configs) {
        writeFile(directory, ".mvp-doctor.json", config);
        const run = runCli([directory]);
        expect(run.exitCode).toBe(2);
        expect(run.stderr).toBe("unknown check: nope\n");
        expect(run.stdout).toBe("");
      }
    });
  });

  test("criterion 37 (negative): every allowed key with valid values is accepted", async () => {
    await inTempDir("known-keys", async (directory) => {
      writeFile(directory, "src/index.ts", "export const ok = true;\n");
      writeFile(
        directory,
        ".mvp-doctor.json",
        JSON.stringify({
          exclude: ["legacy/**"],
          disable: ["n-plus-one"],
          severity: { "unbounded-reads": "low" },
          ignore: [{ check: "llm-cost", path: "lib/**", reason: "reviewed" }],
        }),
      );
      const run = runCli([directory]);
      expect(run.exitCode).toBe(0);
      expect(run.stderr).toBe("");
      expect(run.stdout).toContain("- disabled: 1");
    });
  });
});

describe("criterion 38: a disabled check is recorded, not rendered clean and not verified", () => {
  test("criterion 38: disabling n-plus-one lists it once under Disabled by config with no finding and no Not verified entry", () => {
    const run = runCli([configDisable]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("## Disabled by config\n- n-plus-one");
    expect(run.stdout).toContain("- disabled: 1");
    expect(run.stdout).toContain("No findings");
    expect(run.stdout).not.toContain("query-in-loop");
    expect(run.stdout).not.toContain("- check: n-plus-one");
    expect(run.stdout.match(/n-plus-one/g) ?? []).toHaveLength(1);
    const notVerified = run.stdout.split("## Not verified")[1] ?? "";
    expect(notVerified).not.toContain("n-plus-one");
  });

  test("criterion 38: disabling a check removes the Not verified entry it produced", async () => {
    await inTempDir("disable-skipped", async (directory) => {
      writeFile(directory, "src/index.ts", "export const ok = true;\n");
      writeFile(directory, ".mvp-doctor.json", JSON.stringify({ disable: ["supabase-rls"] }));
      const run = runCli([directory]);
      expect(run.exitCode).toBe(0);
      expect(run.stdout).toContain("## Disabled by config\n- supabase-rls");
      expect(run.stdout).not.toContain("## Not verified");
      expect(run.stdout).not.toContain("no supabase/migrations directory");
      expect(run.stdout.match(/supabase-rls/g) ?? []).toHaveLength(1);
    });
  });

  test("criterion 38 (negative): without the disable entry the same fixture reports the n-plus-one finding", async () => {
    await inTempDir("disable-off", async (directory) => {
      const configPath = await writeEmptyConfig(directory);
      const run = runCli([configDisable, "--config", configPath]);
      expect(run.exitCode).toBe(0);
      expect(run.stdout).toContain("- check: n-plus-one");
      expect(run.stdout).toContain("- medium: 1");
      expect(run.stdout).not.toContain("## Disabled by config");
      expect(run.stdout).toContain("- disabled: 0");
    });
  });

  test("criterion 38: disable wins over an ignore entry for the same check", async () => {
    await inTempDir("disable-beats-ignore", async (directory) => {
      const configPath = `${directory}/config.json`;
      writeFile(
        directory,
        "config.json",
        JSON.stringify({
          disable: ["unbounded-reads"],
          ignore: [{ check: "unbounded-reads", path: "**/*.ts", reason: "all accepted" }],
        }),
      );
      const run = runCli([configIgnore, "--json", "--config", configPath]);
      expect(run.exitCode).toBe(0);
      const parsed = parseReport(run.stdout);
      expect(parsed.summary.disabled).toBe(1);
      expect(parsed.summary.ignored).toBe(0);
      expect(parsed.findings).toEqual([]);
      expect(parsed.ignoredFindings).toEqual([]);
    });
  });
});

describe("criterion 39: --config with a missing file", () => {
  test("criterion 39: --config missing.json prints config not found with the path as given and exits 2", () => {
    const run = runCli([secretsFixture, "--config", "missing.json"]);
    expect(run.exitCode).toBe(2);
    expect(run.stderr).toBe("config not found: missing.json\n");
    expect(run.stdout).toBe("");
  });

  test("an explicit --config is resolved against the process cwd", async () => {
    await inTempDir("config-cwd", async (directory) => {
      writeFile(directory, "config.json", JSON.stringify({ disable: ["secrets"] }));
      const run = runCli([secretsFixture, "--json", "--config", "config.json"], { cwd: directory });
      expect(run.exitCode).toBe(0);
      expect(run.stderr).toBe("");
      const parsed = parseReport(run.stdout);
      expect(parsed.summary.disabled).toBe(1);
      expect(parsed.findings).toEqual([]);
    });
  });

  test("criterion 39 (negative): an existing --config file is loaded without error", async () => {
    await inTempDir("config-exists", async (directory) => {
      const configPath = await writeEmptyConfig(directory);
      const run = runCli([cleanFixture, "--config", configPath]);
      expect(run.exitCode).toBe(0);
      expect(run.stderr).toBe("");
    });
  });
});

describe("config load: target root auto-load and --config precedence", () => {
  test("the target root .mvp-doctor.json is loaded automatically and an explicit --config wins", async () => {
    const auto = runCli([configIgnore, "--json"]);
    expect(parseReport(auto.stdout).summary.ignored).toBe(1);

    await inTempDir("config-precedence", async (directory) => {
      const configPath = await writeEmptyConfig(directory);
      const explicit = runCli([configIgnore, "--json", "--config", configPath]);
      const parsed = parseReport(explicit.stdout);
      expect(parsed.summary.ignored).toBe(0);
      expect(parsed.findings.map((finding) => finding.file)).toEqual(["scripts/deep/seed.ts", "src/app.ts"]);
      expect(parsed.ignoredFindings).toEqual([]);
    });
  });

  test("a target without .mvp-doctor.json scans with an empty config and no error", () => {
    const run = runCli([cleanFixture, "--json"]);
    expect(run.exitCode).toBe(0);
    expect(run.stderr).toBe("");
    const parsed = parseReport(run.stdout);
    expect(parsed.summary.ignored).toBe(0);
    expect(parsed.summary.disabled).toBe(0);
  });

  test("an invalid auto-loaded config prints invalid config with the root path and exits 2", async () => {
    await inTempDir("invalid-auto", async (directory) => {
      writeFile(directory, "src/index.ts", "export const ok = true;\n");
      writeFile(directory, ".mvp-doctor.json", "{ not json\n");
      const run = runCli([directory]);
      expect(run.exitCode).toBe(2);
      expect(run.stderr).toBe(`invalid config: ${directory}/.mvp-doctor.json\n`);
      expect(run.stdout).toBe("");
    });
  });

  test("an invalid explicit config prints invalid config with the path as given and exits 2", async () => {
    await inTempDir("invalid-explicit", async (directory) => {
      const configPath = `${directory}/broken.json`;
      writeFile(directory, "broken.json", JSON.stringify({ disable: "n-plus-one" }));
      const run = runCli([cleanFixture, "--config", configPath]);
      expect(run.exitCode).toBe(2);
      expect(run.stderr).toBe(`invalid config: ${configPath}\n`);
      expect(run.stdout).toBe("");
    });
  });
});

describe("config severity override", () => {
  test("severity rewrites every finding of the check before sorting and summarizing", () => {
    const run = runCli([configSeverity, "--json"]);
    expect(run.exitCode).toBe(0);
    const parsed = parseReport(run.stdout);
    expect(parsed.summary.critical).toBe(1);
    expect(parsed.summary.medium).toBe(0);
    expect(parsed.findings[0]?.severity).toBe("critical");
    const markdown = runCli([configSeverity]);
    expect(markdown.stdout).toContain("### [critical] supabase-select-without-limit");
  });

  test("severity applies to every finding of the check", async () => {
    await inTempDir("severity-all", async (directory) => {
      const configPath = `${directory}/config.json`;
      writeFile(directory, "config.json", JSON.stringify({ severity: { "unbounded-reads": "critical" } }));
      const run = runCli([configIgnore, "--json", "--config", configPath]);
      expect(run.exitCode).toBe(0);
      const parsed = parseReport(run.stdout);
      expect(parsed.summary.critical).toBe(2);
      expect(parsed.summary.medium).toBe(0);
      expect(parsed.findings.every((finding) => finding.severity === "critical")).toBe(true);
    });
  });

  test("severity override (negative): without the override the same finding stays medium", async () => {
    await inTempDir("severity-off", async (directory) => {
      const configPath = await writeEmptyConfig(directory);
      const run = runCli([configSeverity, "--json", "--config", configPath]);
      const parsed = parseReport(run.stdout);
      expect(parsed.summary.critical).toBe(0);
      expect(parsed.summary.medium).toBe(1);
      expect(parsed.findings[0]?.severity).toBe("medium");
    });
  });

  test("severity override changes the --fail-on outcome", () => {
    const run = runCli([configSeverity, "--fail-on", "critical"]);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toBe("");
  });
});

describe("config exclude", () => {
  test("an excluded file is not scanned and is counted in Scan notes", () => {
    const run = runCli([configExclude]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).not.toContain("- file: legacy/old.ts");
    expect(run.stdout).not.toContain("openai-key");
    expect(run.stdout).toContain("No findings");
    expect(run.stdout).toContain("- skipped paths: 1");
    expect(run.stdout).toContain("- excluded by config: legacy/old.ts");
  });

  test("exclude (negative): without the exclude the same file is reported", async () => {
    await inTempDir("exclude-off", async (directory) => {
      const configPath = await writeEmptyConfig(directory);
      const run = runCli([configExclude, "--config", configPath]);
      expect(run.exitCode).toBe(0);
      expect(run.stdout).toContain("- file: legacy/old.ts");
      expect(run.stdout).toContain("- code: openai-key");
      expect(run.stdout).toContain("- skipped paths: 0");
    });
  });

  test("an excluded directory is pruned and counted once", async () => {
    await inTempDir("exclude-dir", async (directory) => {
      writeFile(directory, "generated/deep/secret.ts", 'export const key = "sk-proj-AbCdEfGhIjKlMnOpQrStUvWx";\n');
      writeFile(directory, "src/index.ts", "export const ok = true;\n");
      writeFile(directory, ".mvp-doctor.json", JSON.stringify({ exclude: ["generated"] }));
      const run = runCli([directory]);
      expect(run.exitCode).toBe(0);
      expect(run.stdout).not.toContain("- file: generated/deep/secret.ts");
      expect(run.stdout).not.toContain("openai-key");
      expect(run.stdout).toContain("- skipped paths: 1");
      expect(run.stdout).toContain("- excluded by config: generated");
    });
  });
});

describe("criteria 33 and 34: --fail-on", () => {
  test("criterion 33: --fail-on high on a critical fixture prints the report and exits 1", () => {
    const run = runCli([secretsFixture, "--fail-on", "high"]);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toBe("");
    expect(run.stdout).toContain("### [critical] openai-key");
    expect(run.stdout).toContain("- file: src/config.ts");
  });

  test("criterion 34: --fail-on high on a medium-only fixture prints the report and exits 0", () => {
    const run = runCli([queriesFixture, "--fail-on", "high"]);
    expect(run.exitCode).toBe(0);
    expect(run.stderr).toBe("");
    expect(run.stdout).toContain("### [medium]");
    expect(run.stdout).toContain("- medium: 8");
  });

  test("criterion 33 (negative): --fail-on never is the default and exits 0 even with a critical finding", () => {
    const explicit = runCli([secretsFixture, "--fail-on", "never"]);
    expect(explicit.exitCode).toBe(0);
    expect(explicit.stdout).toContain("### [critical] openai-key");
    const implicit = runCli([secretsFixture]);
    expect(implicit.exitCode).toBe(0);
  });

  test("criteria 33 and 34 (negative): --fail-on critical does not trip on a medium-only fixture", () => {
    const run = runCli([queriesFixture, "--fail-on", "critical"]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("### [medium]");
  });

  test("an ignored finding never trips --fail-on", async () => {
    await inTempDir("fail-on-ignored", async (directory) => {
      writeFile(
        directory,
        "src/query.ts",
        [
          'import { createClient } from "@supabase/supabase-js";',
          "",
          'const supabase = createClient("https://example.supabase.co", "anon-key");',
          "",
          "export async function listRows() {",
          '  const { data } = await supabase.from("rows").select("*");',
          "  return data;",
          "}",
          "",
        ].join("\n"),
      );
      writeFile(
        directory,
        ".mvp-doctor.json",
        JSON.stringify({ ignore: [{ check: "unbounded-reads", path: "**/*.ts", reason: "accepted" }] }),
      );
      const run = runCli([directory, "--json", "--fail-on", "medium"]);
      expect(run.exitCode).toBe(0);
      const parsed = parseReport(run.stdout);
      expect(parsed.summary.ignored).toBe(1);
      expect(parsed.findings).toEqual([]);
    });
  });
});
