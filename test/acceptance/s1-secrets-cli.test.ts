import { describe, expect, test } from "bun:test";
import { createFinding } from "../../src/types";
import {
  REPO_ROOT,
  anthropicKey,
  initRepo,
  makeJwt,
  makeSymlink,
  openAiKey,
  parseReport,
  runCli,
  setMode,
  trackFile,
  treeHash,
  withTempDir,
  write,
} from "./helpers";

const SECRETS_FIXTURE = `${REPO_ROOT}/test/fixtures/secrets`;
const CLEAN_FIXTURE = `${REPO_ROOT}/test/fixtures/clean`;

function secretFindings(report: ReturnType<typeof parseReport>) {
  return report.findings.filter((finding) => finding.check === "secrets");
}

describe("criterion 1 - the secrets scan end to end", () => {
  test("criterion 1: test/fixtures/secrets prints a critical secrets finding at src/config.ts:3 with redacted evidence and exits 0", () => {
    const run = runCli(["test/fixtures/secrets"]);
    expect(run.exitCode).toBe(0);
    expect(run.stderr).toBe("");
    expect(run.stdout).toContain("### [critical] openai-key: OpenAI API key is hardcoded");
    expect(run.stdout).toContain("- check: secrets");
    expect(run.stdout).toContain("- file: src/config.ts");
    expect(run.stdout).toContain("- line: 3");
    expect(run.stdout).toContain("- evidence: sk-\u2026<redacted>");
  });

  test("criterion 1 (negative): a clean target reports no secret and does not fabricate a critical finding", () => {
    const run = runCli([CLEAN_FIXTURE]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).not.toContain("### [critical]");
    expect(run.stdout).not.toContain("- check: secrets");
  });
});

describe("criterion 2 - --out writes the same report", () => {
  test("criterion 2: --out report.md writes the stdout Markdown, announces it on stderr, prints nothing to stdout and exits 0", async () => {
    await withTempDir("criterion-2", async (directory) => {
      const plain = runCli([SECRETS_FIXTURE]);
      const written = runCli([SECRETS_FIXTURE, "--out", "report.md"], { cwd: directory });
      expect(written.exitCode).toBe(0);
      expect(written.stdout).toBe("");
      expect(written.stderr).toBe("Report written to report.md\n");
      const content = await Bun.file(`${directory}/report.md`).text();
      expect(content).toBe(plain.stdout);
      expect(content).toContain("- evidence: sk-\u2026<redacted>");
    });
  });

  test("criterion 2 (negative): without --out no report file appears in the cwd and the report stays on stdout", async () => {
    await withTempDir("criterion-2-negative", async (directory) => {
      const run = runCli([SECRETS_FIXTURE], { cwd: directory });
      expect(run.exitCode).toBe(0);
      expect(await Bun.file(`${directory}/report.md`).exists()).toBe(false);
      expect(run.stdout.length).toBeGreaterThan(0);
      expect(run.stderr).toBe("");
    });
  });
});

describe("criterion 3 - root .env ignore and tracking state", () => {
  const FAKE_ENV = "OPENAI_API_KEY=not-a-real-secret\n";

  test("criterion 3: an untracked .env matched by .gitignore produces no finding", async () => {
    await withTempDir("criterion-3-ignored", async (directory) => {
      write(directory, ".env", FAKE_ENV);
      write(directory, ".gitignore", ".env\n");
      initRepo(directory);
      const run = runCli([directory, "--json"]);
      expect(run.exitCode).toBe(0);
      expect(secretFindings(parseReport(run))).toEqual([]);
    });
  });

  test("criterion 3: an untracked .env missing from .gitignore is high at .env:1 with the append remediation", async () => {
    await withTempDir("criterion-3-not-ignored", async (directory) => {
      write(directory, ".env", FAKE_ENV);
      write(directory, ".gitignore", "node_modules/\n");
      initRepo(directory);
      const report = parseReport(runCli([directory, "--json"]));
      const findings = secretFindings(report);
      expect(findings).toHaveLength(1);
      expect({
        code: findings[0]?.code,
        severity: findings[0]?.severity,
        file: findings[0]?.file,
        line: findings[0]?.line,
        remediation: findings[0]?.remediation,
      }).toEqual({
        code: "env-not-ignored",
        severity: "high",
        file: ".env",
        line: 1,
        remediation: "append .env to .gitignore",
      });
    });
  });

  test("criterion 3: a tracked .env is critical even when .gitignore matches, and says .gitignore does not untrack", async () => {
    await withTempDir("criterion-3-tracked", async (directory) => {
      write(directory, ".env", FAKE_ENV);
      write(directory, ".gitignore", ".env\n");
      initRepo(directory);
      trackFile(directory, ".env");
      const findings = secretFindings(parseReport(runCli([directory, "--json"])));
      expect(findings).toHaveLength(1);
      expect(findings[0]?.code).toBe("tracked-env");
      expect(findings[0]?.severity).toBe("critical");
      expect(findings[0]?.file).toBe(".env");
      expect(findings[0]?.line).toBe(1);
      expect(findings[0]?.title).toContain(".gitignore does not untrack a file");
      expect(findings[0]?.remediation).toBe("rotate the key and git rm --cached .env");
    });
  });

  test("criterion 3: a target that is not a git repository lists git tracked status under Not verified", async () => {
    await withTempDir("criterion-3-not-repo", async (directory) => {
      write(directory, ".env", FAKE_ENV);
      const run = runCli([directory]);
      expect(run.exitCode).toBe(0);
      expect(secretFindings(parseReport(runCli([directory, "--json"])))).toEqual([]);
      expect(run.stdout).toContain("## Not verified");
      expect(run.stdout).toContain("- git tracked status: target is not a git repository");
    });
  });

  test("criterion 3: git being unavailable lists git tracked status under Not verified and reports no env finding", async () => {
    await withTempDir("criterion-3-no-git", async (directory) => {
      write(directory, ".env", FAKE_ENV);
      write(directory, "src/index.ts", "export const ok = true;\n");
      const emptyBin = `${directory}/empty-bin`;
      write(directory, "empty-bin/.keep", "");
      const env: Record<string, string> = {};
      for (const [key, value] of Object.entries(process.env)) {
        if (value !== undefined) env[key] = value;
      }
      env.PATH = emptyBin;
      const run = runCli([directory], { env });
      expect(run.exitCode).toBe(0);
      expect(run.stdout).toContain("- git tracked status: git is not installed or the command timed out");
      expect(secretFindings(parseReport(runCli([directory, "--json"])))).toEqual([]);
    });
  });

  test("criterion 3: a symlinked .gitignore is Not verified, is not read, and emits no ignore-state finding", async () => {
    await withTempDir("criterion-3-symlink", async (outer) => {
      const directory = `${outer}/target`;
      const outside = `${outer}/outside`;
      write(outside, "ignore.txt", ".env\n");
      write(directory, ".env", FAKE_ENV);
      initRepo(directory);
      makeSymlink(directory, ".gitignore", `${outside}/ignore.txt`);
      const run = runCli([directory]);
      expect(run.exitCode).toBe(0);
      expect(run.stdout).toContain(
        "- .gitignore is a symlink: the root .gitignore is a symlink, so it was not read",
      );
      expect(run.stdout).not.toContain("env-not-ignored");
      expect(secretFindings(parseReport(runCli([directory, "--json"])))).toEqual([]);
    });
  });
});

describe("criterion 4 - excluded paths are never read", () => {
  test("criterion 4: a secret under node_modules, .git, dist or behind an outside symlink is not reported and counts as a skipped path", async () => {
    await withTempDir("criterion-4", async (outer) => {
      const directory = `${outer}/target`;
      const outsideFile = `${outer}/outside/leak.ts`;
      const secret = openAiKey();
      write(`${outer}/outside`, "leak.ts", `export const key = "${secret}";\n`);
      write(directory, "src/index.ts", "export const ok = true;\n");
      write(directory, "node_modules/pkg/leak.ts", `export const key = "${secret}";\n`);
      write(directory, ".git/leak.ts", `export const key = "${secret}";\n`);
      write(directory, "dist/leak.js", `export const key = "${secret}";\n`);
      makeSymlink(directory, "linked.ts", outsideFile);
      const run = runCli([directory]);
      expect(run.exitCode).toBe(0);
      expect(run.stdout).not.toContain(secret);
      expect(run.stdout).not.toContain("openai-key");
      expect(run.stdout).toContain("- skipped paths: 4");
      expect(run.stdout).toContain("- excluded directory: node_modules");
      expect(run.stdout).toContain("- excluded directory: .git");
      expect(run.stdout).toContain("- excluded directory: dist");
      expect(run.stdout).toContain("- skipped symlink: linked.ts");
      expect(parseReport(runCli([directory, "--json"])).findings).toEqual([]);
    });
  });
});

describe("criterion 5 - no network API at runtime", () => {
  test("criterion 5: no src file imports node:* or calls fetch, Bun.connect or WebSocket", async () => {
    const paths = [...new Bun.Glob("src/**/*.ts").scanSync({ cwd: REPO_ROOT })].sort();
    expect(paths.length).toBeGreaterThanOrEqual(7);
    const violations: string[] = [];
    for (const path of paths) {
      const text = await Bun.file(`${REPO_ROOT}/${path}`).text();
      if (/["']node:[a-z/]+["']/.test(text)) violations.push(`${path}: node specifier`);
      if (/\bfetch\s*\(/.test(text)) violations.push(`${path}: fetch`);
      if (/Bun\s*\.\s*connect\b/.test(text)) violations.push(`${path}: Bun.connect`);
      if (/\bWebSocket\b/.test(text)) violations.push(`${path}: WebSocket`);
    }
    expect(violations).toEqual([]);
  });

  test("criterion 5 (negative canary): the same detector flags each forbidden shape", () => {
    const violation = (text: string): string[] => {
      const found: string[] = [];
      if (/["']node:[a-z/]+["']/.test(text)) found.push("node specifier");
      if (/\bfetch\s*\(/.test(text)) found.push("fetch");
      if (/Bun\s*\.\s*connect\b/.test(text)) found.push("Bun.connect");
      if (/\bWebSocket\b/.test(text)) found.push("WebSocket");
      return found;
    };
    expect(violation('import http from "node:http";')).toEqual(["node specifier"]);
    expect(violation("await fetch('/x');")).toEqual(["fetch"]);
    expect(violation("Bun.connect({});")).toEqual(["Bun.connect"]);
    expect(violation("new WebSocket('/x');")).toEqual(["WebSocket"]);
    expect(violation("export const ok = 1;")).toEqual([]);
  });
});

describe("criterion 6 - a full secret never reaches any output", () => {
  test("criterion 6: the original literal is absent from Markdown, JSON, stderr and --out while the redacted form is present", async () => {
    const secret = openAiKey();
    await withTempDir("criterion-6", async (directory) => {
      write(directory, "src/config.ts", `export const key = "${secret}";\n`);
      const markdown = runCli([directory]);
      const json = runCli([directory, "--json"]);
      const outDirectory = `${directory}/out`;
      write(directory, "out/.keep", "");
      const withOut = runCli([directory, "--out", `${outDirectory}/report.md`]);
      const written = await Bun.file(`${outDirectory}/report.md`).text();

      for (const run of [markdown, json, withOut]) {
        expect(run.exitCode).toBe(0);
        expect(run.stdout).not.toContain(secret);
        expect(run.stderr).not.toContain(secret);
      }
      expect(written).not.toContain(secret);
      expect(markdown.stdout).toContain("sk-\u2026<redacted>");
      expect(json.stdout).toContain("sk-\u2026<redacted>");
      expect(written).toContain("sk-\u2026<redacted>");
      expect(parseReport(json).findings[0]?.evidence).toBe("sk-\u2026<redacted>");
    });
  });
});

describe("criterion 7 - a default scan never changes the target", () => {
  test("criterion 7: the SHA-256 tree hash is identical before and after a default scan", async () => {
    await withTempDir("criterion-7", async (directory) => {
      write(directory, ".env", "OPENAI_API_KEY=not-a-real-secret\n");
      write(directory, ".gitignore", ".env\n");
      write(directory, "src/index.ts", "export const ok = true;\n");
      initRepo(directory);
      trackFile(directory, ".env");
      const before = await treeHash(directory);
      const run = runCli([directory]);
      expect(run.exitCode).toBe(0);
      expect(run.stdout).toContain("tracked-env");
      expect(await treeHash(directory)).toBe(before);
    });
  });
});

describe("criterion 8 - a skipped check is never presented as clean", () => {
  test("criterion 8: a missing supabase/migrations directory lists supabase-rls under Not verified with its reason", async () => {
    await withTempDir("criterion-8-supabase", async (directory) => {
      write(directory, "src/index.ts", "export const ok = true;\n");
      const run = runCli([directory]);
      expect(run.exitCode).toBe(0);
      expect(run.stdout).toContain("- supabase-rls: no supabase/migrations directory");
      const beforeNotVerified = run.stdout.split("## Not verified")[0] ?? "";
      expect(beforeNotVerified).not.toContain("supabase-rls");
      expect(parseReport(runCli([directory, "--json"])).findings).toEqual([]);
    });
  });

  test("criterion 8: a missing git check lists git tracked status under Not verified rather than a clean env line", async () => {
    await withTempDir("criterion-8-git", async (directory) => {
      write(directory, ".env", "OPENAI_API_KEY=not-a-real-secret\n");
      write(directory, "src/index.ts", "export const ok = true;\n");
      const run = runCli([directory]);
      expect(run.exitCode).toBe(0);
      expect(run.stdout).toContain("- git tracked status: target is not a git repository");
      expect(run.stdout).not.toContain("env-not-ignored");
      expect(run.stdout).not.toContain("tracked-env");
    });
  });
});

describe("criterion 9 - every finding has a location", () => {
  test("criterion 9: every rendered finding has a relative file path and an integer line >= 1", async () => {
    await withTempDir("criterion-9", async (directory) => {
      writeMultiFinding(directory);
      const report = parseReport(runCli([directory, "--json"]));
      expect(report.findings.length).toBeGreaterThanOrEqual(6);
      for (const finding of report.findings) {
        expect(finding.file.startsWith("/")).toBe(false);
        expect(finding.file.startsWith("./")).toBe(false);
        expect(finding.file.includes("\\")).toBe(false);
        expect(finding.file.split("/")).not.toContain("..");
        expect(Number.isInteger(finding.line)).toBe(true);
        expect(finding.line).toBeGreaterThanOrEqual(1);
      }
      const markdown = runCli([directory]).stdout;
      for (const finding of report.findings) {
        expect(markdown).toContain(`- file: ${finding.file}`);
        expect(markdown).toContain(`- line: ${finding.line}`);
      }
    });
  });

  test("criterion 9: constructing a finding rejects an absolute, ./-prefixed or escaping path and a line below 1", () => {
    const base = {
      check: "secrets" as const,
      code: "test",
      severity: "critical" as const,
      confidence: "certain" as const,
      title: "test",
      remediation: "test",
    };
    for (const file of ["/etc/passwd", "./src/a.ts", "../a.ts", "src/../../a.ts"]) {
      expect(() => createFinding({ ...base, file, line: 1 })).toThrow();
    }
    for (const line of [0, -1, 1.5, Number.NaN]) {
      expect(() => createFinding({ ...base, file: "src/a.ts", line })).toThrow();
    }
    expect(createFinding({ ...base, file: "src/a.ts", line: 1 }).file).toBe("src/a.ts");
  });
});

function writeMultiFinding(directory: string): void {
  write(directory, "src/config.ts", `export const key = "${openAiKey()}";\n`);
  write(
    directory,
    "supabase/migrations/20240101000000_init.sql",
    "create table public.profiles (id uuid primary key);\n",
  );
  write(
    directory,
    "lib/admin.ts",
    [
      'import { createClient } from "@supabase/supabase-js";',
      "export const supabaseAdmin = createClient(",
      '  process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",',
      '  process.env.SUPABASE_SERVICE_ROLE_KEY ?? "",',
      ");",
      "",
    ].join("\n"),
  );
  write(
    directory,
    "app/api/users/route.ts",
    [
      'import { supabaseAdmin } from "../../../lib/admin";',
      "export async function GET() {",
      '  const { data } = await supabaseAdmin.from("profiles").select("*");',
      "  return Response.json(data);",
      "}",
      "",
    ].join("\n"),
  );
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
  write(
    directory,
    "next.config.ts",
    ["const config = {", "  typescript: {", "    ignoreBuildErrors: true,", "  },", "};", "export default config;", ""].join(
      "\n",
    ),
  );
  write(
    directory,
    "app/api/create/route.ts",
    ["export async function POST(request: Request) {", "  const data = await request.json();", "  return Response.json({ data });", "}", ""].join(
      "\n",
    ),
  );
  write(
    directory,
    "app/api/llm/route.ts",
    [
      'import OpenAI from "openai";',
      "const client = new OpenAI();",
      "export async function POST() {",
      "  return client.chat.completions.create({",
      '    model: "gpt-4o-mini",',
      '    messages: [{ role: "user", content: "hello" }],',
      "  });",
      "}",
      "",
    ].join("\n"),
  );
}

describe("criterion 10 - one fixed read-only subprocess and no target code execution", () => {
  test("criterion 10: src has exactly one Bun.spawn, in src/git.ts, with the fixed git argv and no shell", async () => {
    const paths = [...new Bun.Glob("src/**/*.ts").scanSync({ cwd: REPO_ROOT })].sort();
    const sources: { path: string; text: string }[] = [];
    for (const path of paths) sources.push({ path, text: await Bun.file(`${REPO_ROOT}/${path}`).text() });
    const spawnFiles = sources.filter((source) => /Bun\s*\.\s*spawn\s*\(/.test(source.text)).map((source) => source.path);
    expect(spawnFiles).toEqual(["src/git.ts"]);
    const spawnCount = sources.reduce((count, source) => count + (source.text.match(/Bun\s*\.\s*spawn\s*\(/g) ?? []).length, 0);
    expect(spawnCount).toBe(1);
    const gitSource = sources.find((source) => source.path === "src/git.ts")?.text ?? "";
    expect(gitSource.replace(/\s+/g, " ")).toContain(
      'Bun.spawn(["git", "--no-optional-locks", "-C", root, "ls-files", "--error-unmatch", "--", ".env"], { stdout: "ignore", stderr: "ignore", timeout: 2000 })',
    );
    for (const source of sources) {
      expect({ path: source.path, shell: /shell\s*:\s*true/.test(source.text) }).toEqual({ path: source.path, shell: false });
      expect(source.text).not.toContain("Bun.spawnSync");
      expect(source.text).not.toContain("Bun.$");
      expect(source.text).not.toContain("child_process");
      expect(source.text).not.toContain("WebSocket");
    }
  });

  test("criterion 10: target scripts are not run, and a symlink outside the root is not followed", async () => {
    await withTempDir("criterion-10", async (outer) => {
      const directory = `${outer}/target`;
      const canary = `${outer}/canary.txt`;
      const secret = openAiKey();
      write(directory, "package.json", JSON.stringify({ scripts: { prepare: `sh ./run.sh${canary}` } }));
      write(directory, "run.sh", `#!/bin/sh\ntouch "${canary}"\n`);
      write(directory, "src/index.ts", "export const ok = true;\n");
      write(`${outer}/outside`, "leak.ts", `export const key = "${secret}";\n`);
      makeSymlink(directory, "linked.ts", `${outer}/outside/leak.ts`);
      const run = runCli([directory]);
      expect(run.exitCode).toBe(0);
      expect(await Bun.file(canary).exists()).toBe(false);
      expect(run.stdout).toContain("- skipped symlink: linked.ts");
      expect(run.stdout).not.toContain(secret);
    });
  });
});

describe("criterion 11 - no code fixes exist", () => {
  test("criterion 11: --fix prints unknown option, exits 2 and scans nothing", async () => {
    await withTempDir("criterion-11-fix", async (directory) => {
      const missing = `${directory}/not-a-target`;
      const run = runCli([missing, "--fix"]);
      expect(run.exitCode).toBe(2);
      expect(run.stderr).toBe("unknown option: --fix\n");
      expect(run.stdout).toBe("");
    });
  });

  test("criterion 11: --patch prints unknown option, exits 2 and scans nothing", async () => {
    await withTempDir("criterion-11-patch", async (directory) => {
      const missing = `${directory}/not-a-target`;
      const run = runCli([missing, "--patch"]);
      expect(run.exitCode).toBe(2);
      expect(run.stderr).toBe("unknown option: --patch\n");
      expect(run.stdout).toBe("");
    });
  });

  test("criterion 11 (negative): a known flag is accepted and is not reported as an unknown option", () => {
    const run = runCli([SECRETS_FIXTURE, "--json"]);
    expect(run.exitCode).toBe(0);
    expect(run.stderr).toBe("");
    expect(run.stdout).not.toContain("unknown option");
  });
});

describe("criterion 12 - help and version", () => {
  test("criterion 12: --help lists every flag, omits --fix and --patch, and exits 0", () => {
    const run = runCli(["--help"]);
    expect(run.exitCode).toBe(0);
    expect(run.stderr).toBe("");
    for (const flag of ["[path]", "--out", "--json", "--fail-on", "--config", "--no-color", "--help", "--version"]) {
      expect(run.stdout).toContain(flag);
    }
    expect(run.stdout).not.toContain("--fix");
    expect(run.stdout).not.toContain("--patch");
  });

  test("criterion 12: --version prints 0.1.0 and exits 0", () => {
    const run = runCli(["--version"]);
    expect(run.exitCode).toBe(0);
    expect(run.stderr).toBe("");
    expect(run.stdout).toBe("0.1.0\n");
  });
});

describe("criterion 13 - the target must be a directory", () => {
  test("criterion 13: a missing path prints target must be a directory and exits 2", async () => {
    await withTempDir("criterion-13-missing", async (directory) => {
      const missing = `${directory}/nope`;
      const run = runCli([missing]);
      expect(run.exitCode).toBe(2);
      expect(run.stderr).toBe(`target must be a directory: ${missing}\n`);
      expect(run.stdout).toBe("");
    });
  });

  test("criterion 13: a regular file prints target must be a directory and exits 2", async () => {
    await withTempDir("criterion-13-file", async (directory) => {
      write(directory, "notes.txt", "hello");
      const file = `${directory}/notes.txt`;
      const run = runCli([file]);
      expect(run.exitCode).toBe(2);
      expect(run.stderr).toBe(`target must be a directory: ${file}\n`);
      expect(run.stdout).toBe("");
    });
  });

  test("criterion 13 (negative): an existing directory is accepted", async () => {
    await withTempDir("criterion-13-ok", async (directory) => {
      write(directory, "src/index.ts", "export const ok = true;\n");
      const run = runCli([directory]);
      expect(run.exitCode).toBe(0);
      expect(run.stderr).toBe("");
    });
  });
});

describe("criterion 14 - --out failures leave the target unchanged", () => {
  test("criterion 14: a directory, a missing parent and an unwritable path print cannot write report and exit 2", async () => {
    await withTempDir("criterion-14", async (directory) => {
      const target = `${directory}/target`;
      write(target, "src/config.ts", `export const key = "${openAiKey()}";\n`);
      write(directory, "outdir/.keep", "");
      write(directory, "readonly/.keep", "");
      setMode(`${directory}/readonly`, 0o555);
      const before = await treeHash(target);
      const cases = [`${directory}/outdir`, `${directory}/missing/report.md`, `${directory}/readonly/report.md`];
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

  test("criterion 14 (negative): a writable --out path receives the report and exits 0", async () => {
    await withTempDir("criterion-14-ok", async (directory) => {
      const target = `${directory}/target`;
      write(target, "src/index.ts", "export const ok = true;\n");
      write(directory, "out/.keep", "");
      const outPath = `${directory}/out/report.md`;
      const run = runCli([target, "--out", outPath]);
      expect(run.exitCode).toBe(0);
      expect(run.stdout).toBe("");
      expect(run.stderr).toBe(`Report written to ${outPath}\n`);
      expect(await Bun.file(outPath).exists()).toBe(true);
    });
  });
});

describe("criterion 15 - a clean scan", () => {
  test("criterion 15: No findings plus the Not verified section, exit 0", async () => {
    await withTempDir("criterion-15", async (directory) => {
      write(directory, "src/index.ts", "export const ok = true;\n");
      const run = runCli([directory]);
      expect(run.exitCode).toBe(0);
      expect(run.stdout).toContain("## Findings\nNo findings");
      expect(run.stdout).toContain("- supabase-rls: no supabase/migrations directory");
      expect(run.stdout).not.toContain("### [");
    });
  });

  test("criterion 15 (negative): a scan with a finding does not claim No findings", () => {
    const run = runCli([SECRETS_FIXTURE]);
    expect(run.stdout).not.toContain("No findings");
  });
});

describe("criterion 16 - the full secret pattern set and its filters", () => {
  test("criterion 16: OpenAI, Anthropic, service_role JWT, AWS, GitHub, Stripe, Google and private-key patterns are critical", async () => {
    await withTempDir("criterion-16", async (directory) => {
      const awsSecret = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789+/aB";
      const serviceRoleJwt = makeJwt({ role: "service_role", iss: "supabase" });
      const lines = [
        `export const openai = "${openAiKey()}";`,
        `export const anthropic = "${anthropicKey()}";`,
        `export const supabase = "${serviceRoleJwt}";`,
        `export const awsAccess = "${["AKIA", "ABCDEFGHIJKLMNOP"].join("")}";`,
        `export const awsSecret = 'aws_secret_access_key = "${awsSecret}"';`,
        `export const github = "${["ghp_", "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789"].join("")}";`,
        `export const githubPat = "${["github_pat_", "11ABCDEFG0123456789_abcdefghijklmnop"].join("")}";`,
        `export const stripe = "${["sk_live_", "AbCdEfGhIjKlMnOpQrStUvWx"].join("")}";`,
        `export const google = "${["AIza", "AbCdEfGhIjKlMnOpQrStUvWxYz012345678"].join("")}";`,
        `export const pem = "${["-----BEGIN", "RSA", "PRIVATE", "KEY-----"].join(" ")}";`,
        "",
      ];
      write(directory, "src/keys.ts", lines.join("\n"));
      const report = parseReport(runCli([directory, "--json"]));
      const findings = secretFindings(report);
      expect(findings.map((finding) => finding.code).sort()).toEqual([
        "anthropic-key",
        "aws-access-key",
        "aws-secret-key",
        "github-pat",
        "github-token",
        "google-api-key",
        "openai-key",
        "private-key",
        "stripe-secret-key",
        "supabase-service-role-key",
      ]);
      for (const finding of findings) expect(finding.severity).toBe("critical");
    });
  });

  test("criterion 16 (negative): an anon JWT and placeholder values are not reported", async () => {
    await withTempDir("criterion-16-negative", async (directory) => {
      const anonJwt = makeJwt({ role: "anon", iss: "supabase" });
      const lines = [
        'export const a = "sk-proj-your-key-here-1234567890";',
        'export const b = "sk-ant-example-key-1234567890";',
        'export const c = "AKIAEXAMPLEFAKE123456";',
        'export const d = "' + ["sk_live_", "test12345678901234567890"].join("") + '";',
        'export const e = "AIzaFake1234567890123456789012345678901";',
        'export const f = "ghp_fake12345678901234567890123456789012";',
        `export const g = "${anonJwt}";`,
        'export const h = "<your-private-key>";',
        "",
      ];
      write(directory, "src/placeholders.ts", lines.join("\n"));
      const report = parseReport(runCli([directory, "--json"]));
      expect(secretFindings(report)).toEqual([]);
      expect(report.findings).toEqual([]);
    });
  });
});
