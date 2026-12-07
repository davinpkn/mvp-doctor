import { describe, expect, test } from "bun:test";
import { openAiKey, parseReport, runCli, withTempDir, write, writeJson } from "./helpers";

const SECRET_SOURCE = `export const key = "${openAiKey()}";\n`;

const QUERY_SOURCE = [
  'import { createClient } from "@supabase/supabase-js";',
  'const supabase = createClient("https://example.supabase.co", "anon-key");',
  "export async function listRows() {",
  '  return supabase.from("rows").select("*");',
  "}",
  "",
].join("\n");

function unbounded(report: ReturnType<typeof parseReport>) {
  return report.findings.filter((finding) => finding.check === "unbounded-reads");
}

describe("criterion 32 - the JSON report contract", () => {
  test("criterion 32: --json prints one object with schemaVersion, tool, summary, findings, skippedChecks and ignoredFindings and no ANSI", async () => {
    await withTempDir("criterion-32", async (directory) => {
      write(directory, "src/config.ts", SECRET_SOURCE);
      write(directory, "src/query.ts", QUERY_SOURCE);
      writeJson(directory, ".mvp-doctor.json", {
        ignore: [{ check: "secrets", path: "src/config.ts", reason: "accepted key" }],
      });
      const run = runCli([directory, "--json"]);
      expect(run.exitCode).toBe(0);
      expect(run.stderr).toBe("");
      expect(run.stdout.trim().startsWith("{")).toBe(true);
      expect(run.stdout.trim().endsWith("}")).toBe(true);
      expect(run.stdout).not.toContain("\u001b[");
      expect(run.stdout).not.toContain("## Summary");
      const report = parseReport(run);
      expect(report.schemaVersion).toBe(1);
      expect(report.tool.name).toBe("mvp-doctor");
      expect(report.tool.version).toBe("0.1.0");
      expect(Array.isArray(report.findings)).toBe(true);
      expect(Array.isArray(report.skippedChecks)).toBe(true);
      expect(Array.isArray(report.ignoredFindings)).toBe(true);
      expect(report.findings).toHaveLength(1);
      expect(report.ignoredFindings).toHaveLength(1);
      expect(report.ignoredFindings[0]?.reason).toBe("accepted key");
      expect(report.summary.ignored).toBe(1);
      expect(report.summary.total).toBe(1);
      expect(report.skippedChecks).toContainEqual({
        name: "supabase-rls",
        reason: "no supabase/migrations directory",
      });
    });
  });
});

describe("criteria 33 and 34 - --fail-on threshold", () => {
  test("criterion 33: --fail-on high on a critical finding prints the report and exits 1", async () => {
    await withTempDir("criterion-33", async (directory) => {
      write(directory, "src/config.ts", SECRET_SOURCE);
      const run = runCli([directory, "--fail-on", "high"]);
      expect(run.exitCode).toBe(1);
      expect(run.stderr).toBe("");
      expect(run.stdout).toContain("### [critical]");
    });
  });

  test("criterion 34: --fail-on high on a medium-only target prints the report and exits 0", async () => {
    await withTempDir("criterion-34", async (directory) => {
      write(directory, "src/query.ts", QUERY_SOURCE);
      const run = runCli([directory, "--fail-on", "high"]);
      expect(run.exitCode).toBe(0);
      expect(run.stderr).toBe("");
      expect(run.stdout).toContain("### [medium]");
    });
  });

  test("criteria 33 and 34 (negative): the default and explicit never thresholds always exit 0", async () => {
    await withTempDir("criterion-33-default", async (directory) => {
      write(directory, "src/config.ts", SECRET_SOURCE);
      expect(runCli([directory]).exitCode).toBe(0);
      expect(runCli([directory, "--fail-on", "never"]).exitCode).toBe(0);
    });
  });
});

describe("criterion 35 - ignore rules move findings and keep the reason", () => {
  test("criterion 35: scripts/** is removed from findings, listed in ignoredFindings with its reason and counted as ignored: 1", async () => {
    await withTempDir("criterion-35", async (directory) => {
      write(directory, "src/app.ts", QUERY_SOURCE);
      write(directory, "scripts/deep/seed.ts", QUERY_SOURCE);
      writeJson(directory, ".mvp-doctor.json", {
        ignore: [{ check: "unbounded-reads", path: "scripts/**", reason: "admin script" }],
      });
      const report = parseReport(runCli([directory, "--json"]));
      expect(report.findings.map((finding) => finding.file)).toEqual(["src/app.ts"]);
      expect(report.ignoredFindings).toHaveLength(1);
      expect(report.ignoredFindings[0]?.finding.file).toBe("scripts/deep/seed.ts");
      expect(report.ignoredFindings[0]?.reason).toBe("admin script");
      expect(report.summary.ignored).toBe(1);
      expect(report.summary.total).toBe(1);

      const markdown = runCli([directory]).stdout;
      expect(markdown).toContain("- ignored: 1");
      expect(markdown).toContain("## Ignored findings");
      expect(markdown).toContain("- reason: admin script");
      const findingsSection = markdown.split("## Ignored findings")[0] ?? "";
      expect(findingsSection).toContain("- file: src/app.ts");
      expect(findingsSection).not.toContain("scripts/deep/seed.ts");
    });
  });

  test("criterion 35 (negative): a glob outside the finding path ignores nothing", async () => {
    await withTempDir("criterion-35-negative", async (directory) => {
      write(directory, "src/app.ts", QUERY_SOURCE);
      write(directory, "scripts/deep/seed.ts", QUERY_SOURCE);
      writeJson(directory, "other.json", {
        ignore: [{ check: "unbounded-reads", path: "other/**", reason: "admin script" }],
      });
      const report = parseReport(runCli([directory, "--json", "--config", `${directory}/other.json`]));
      expect(unbounded(report)).toHaveLength(2);
      expect(report.ignoredFindings).toEqual([]);
      expect(report.summary.ignored).toBe(0);
    });
  });
});

describe("criterion 36 - an ignore reason is required", () => {
  test("criterion 36: a missing, empty or whitespace reason prints ignore reason required and exits 2 without scanning", async () => {
    await withTempDir("criterion-36", async (directory) => {
      write(directory, "src/config.ts", SECRET_SOURCE);
      const entries: unknown[] = [
        { ignore: [{ check: "unbounded-reads", path: "scripts/**" }] },
        { ignore: [{ check: "unbounded-reads", path: "scripts/**", reason: "" }] },
        { ignore: [{ check: "unbounded-reads", path: "scripts/**", reason: "   " }] },
      ];
      for (const entry of entries) {
        writeJson(directory, ".mvp-doctor.json", entry);
        const run = runCli([directory]);
        expect(run.exitCode).toBe(2);
        expect(run.stderr).toBe("ignore reason required: unbounded-reads scripts/**\n");
        expect(run.stdout).toBe("");
      }
    });
  });

  test("criterion 36 (negative): a non-empty reason is accepted and the scan runs", async () => {
    await withTempDir("criterion-36-negative", async (directory) => {
      write(directory, "src/index.ts", "export const ok = true;\n");
      writeJson(directory, ".mvp-doctor.json", {
        ignore: [{ check: "unbounded-reads", path: "scripts/**", reason: "accepted risk" }],
      });
      const run = runCli([directory]);
      expect(run.exitCode).toBe(0);
      expect(run.stderr).toBe("");
      expect(run.stdout).toContain("- ignored: 0");
    });
  });
});

describe("criterion 37 - unknown config keys and check ids fail before scanning", () => {
  test("criterion 37: an unknown key prints unknown config key and exits 2", async () => {
    await withTempDir("criterion-37-key", async (directory) => {
      write(directory, "src/config.ts", SECRET_SOURCE);
      writeJson(directory, ".mvp-doctor.json", { bogus: true });
      const run = runCli([directory]);
      expect(run.exitCode).toBe(2);
      expect(run.stderr).toBe("unknown config key: bogus\n");
      expect(run.stdout).toBe("");
    });
  });

  test("criterion 37: an unknown check id in disable, severity or ignore prints unknown check and exits 2", async () => {
    await withTempDir("criterion-37-check", async (directory) => {
      write(directory, "src/config.ts", SECRET_SOURCE);
      const configs: unknown[] = [
        { disable: ["not-a-check"] },
        { severity: { "not-a-check": "high" } },
        { ignore: [{ check: "not-a-check", path: "src/**", reason: "accepted" }] },
      ];
      for (const config of configs) {
        writeJson(directory, ".mvp-doctor.json", config);
        const run = runCli([directory]);
        expect(run.exitCode).toBe(2);
        expect(run.stderr).toBe("unknown check: not-a-check\n");
        expect(run.stdout).toBe("");
      }
    });
  });

  test("criterion 37 (negative): every known key and check id is accepted", async () => {
    await withTempDir("criterion-37-ok", async (directory) => {
      write(directory, "src/index.ts", "export const ok = true;\n");
      writeJson(directory, ".mvp-doctor.json", {
        exclude: ["legacy/**"],
        disable: ["llm-cost"],
        severity: { secrets: "low" },
        ignore: [{ check: "n-plus-one", path: "scripts/**", reason: "accepted risk" }],
      });
      const run = runCli([directory]);
      expect(run.exitCode).toBe(0);
      expect(run.stderr).toBe("");
    });
  });
});

describe("criterion 38 - disabled checks are listed, not Not verified", () => {
  test("criterion 38: disabling n-plus-one lists it under Disabled by config, keeps it out of Not verified and removes its findings", async () => {
    await withTempDir("criterion-38", async (directory) => {
      write(
        directory,
        "src/loops.ts",
        [
          'import { PrismaClient } from "@prisma/client";',
          "const prisma = new PrismaClient();",
          "export async function load(ids: number[]) {",
          "  for (const id of ids) {",
          "    await prisma.user.findUnique({ where: { id } });",
          "  }",
          "}",
          "",
        ].join("\n"),
      );
      writeJson(directory, ".mvp-doctor.json", { disable: ["n-plus-one"] });
      const run = runCli([directory]);
      expect(run.exitCode).toBe(0);
      expect(run.stdout).toContain("## Disabled by config\n- n-plus-one");
      expect(run.stdout).not.toContain("- check: n-plus-one");
      const notVerified = run.stdout.split("## Not verified")[1] ?? "";
      expect(notVerified).not.toContain("n-plus-one");
      expect(notVerified).toContain("supabase-rls");

      const report = parseReport(runCli([directory, "--json"]));
      expect(report.summary.disabled).toBe(1);
      expect(report.findings).toEqual([]);
    });
  });

  test("criterion 38 (negative): without the disable rule the same target reports n-plus-one", async () => {
    await withTempDir("criterion-38-negative", async (directory) => {
      write(
        directory,
        "src/loops.ts",
        [
          'import { PrismaClient } from "@prisma/client";',
          "const prisma = new PrismaClient();",
          "export async function load(ids: number[]) {",
          "  for (const id of ids) {",
          "    await prisma.user.findUnique({ where: { id } });",
          "  }",
          "}",
          "",
        ].join("\n"),
      );
      const report = parseReport(runCli([directory, "--json"]));
      expect(report.findings.some((finding) => finding.check === "n-plus-one")).toBe(true);
      expect(report.summary.disabled).toBe(0);
    });
  });
});

describe("criterion 39 - a missing --config file", () => {
  test("criterion 39: --config missing.json prints config not found and exits 2", async () => {
    await withTempDir("criterion-39", async (directory) => {
      write(directory, "src/index.ts", "export const ok = true;\n");
      const run = runCli([directory, "--config", "missing.json"]);
      expect(run.exitCode).toBe(2);
      expect(run.stderr).toBe("config not found: missing.json\n");
      expect(run.stdout).toBe("");
    });
  });

  test("criterion 39 (negative): an existing --config file is accepted", async () => {
    await withTempDir("criterion-39-negative", async (directory) => {
      write(directory, "src/index.ts", "export const ok = true;\n");
      writeJson(directory, "config.json", {});
      const run = runCli([directory, "--config", `${directory}/config.json`]);
      expect(run.exitCode).toBe(0);
      expect(run.stderr).toBe("");
    });
  });
});
