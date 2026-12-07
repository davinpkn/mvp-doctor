import { describe, expect, test } from "bun:test";
import { buildReport, renderJson, renderMarkdown } from "../src/report";
import { runScan } from "../src/scan";
import { createFinding } from "../src/types";
import type { Finding, FindingInput, ScanNotes } from "../src/types";
import { repoRoot, runCli } from "./helpers/cli";
import { inTempDir, writeFile } from "./helpers/tmp";

interface SourceFile {
  path: string;
  text: string;
}

async function readSources(relativeDirectory: string): Promise<SourceFile[]> {
  const entries = [
    ...new Bun.Glob(`${relativeDirectory}/**/*.ts`).scanSync({ cwd: repoRoot }),
  ].sort();
  const sources: SourceFile[] = [];
  for (const entry of entries) {
    sources.push({ path: entry, text: await Bun.file(`${repoRoot}/${entry}`).text() });
  }
  return sources;
}

const NETWORK_API_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  { label: "node module specifier", pattern: /["']node:[a-z/]+["']/ },
  { label: "node require", pattern: /require\s*\(\s*["']node:[a-z/]+["']\s*\)/ },
  { label: "fetch call", pattern: /\bfetch\s*\(/ },
  { label: "Bun.connect", pattern: /Bun\s*\.\s*connect\b/ },
  { label: "WebSocket", pattern: /\bWebSocket\b/ },
];

function findNetworkApis(text: string): string[] {
  const found: string[] = [];
  for (const entry of NETWORK_API_PATTERNS) {
    if (entry.pattern.test(text)) found.push(entry.label);
  }
  return found;
}

interface SpawnAudit {
  spawnFiles: string[];
  spawnCount: number;
  shellTrue: boolean;
  spawnSync: boolean;
  bunDollar: boolean;
  childProcess: boolean;
}

function auditSpawnCalls(sources: SourceFile[]): SpawnAudit {
  const audit: SpawnAudit = {
    spawnFiles: [],
    spawnCount: 0,
    shellTrue: false,
    spawnSync: false,
    bunDollar: false,
    childProcess: false,
  };
  for (const source of sources) {
    const spawns = source.text.match(/Bun\s*\.\s*spawn\s*\(/g) ?? [];
    if (spawns.length > 0) audit.spawnFiles.push(source.path);
    audit.spawnCount += spawns.length;
    if (/shell\s*:\s*true/.test(source.text)) audit.shellTrue = true;
    if (/Bun\s*\.\s*spawnSync\s*\(/.test(source.text)) audit.spawnSync = true;
    if (/Bun\s*\.\s*\$/.test(source.text)) audit.bunDollar = true;
    if (/child_process/.test(source.text)) audit.childProcess = true;
  }
  return audit;
}

const NOTES: ScanNotes = { filesScanned: 1, skippedPaths: 0, details: [] };

describe("criterion 5: no network API at runtime", () => {
  test("criterion 5: no src file imports or calls a network module", async () => {
    const sources = await readSources("src");
    expect(sources.length).toBeGreaterThanOrEqual(7);
    for (const source of sources) {
      expect({ path: source.path, found: findNetworkApis(source.text) }).toEqual({
        path: source.path,
        found: [],
      });
    }
  });

  test("criterion 5 (canary): the detector catches each forbidden shape", () => {
    expect(findNetworkApis('import http from "node:http";')).toContain("node module specifier");
    expect(findNetworkApis('const https = require("node:https");')).toContain("node require");
    expect(findNetworkApis('const data = await fetch("/api/users");')).toContain("fetch call");
    expect(findNetworkApis("const socket = Bun.connect({ hostname: 'x' });")).toContain("Bun.connect");
    expect(findNetworkApis("const socket = new WebSocket('/socket');")).toContain("WebSocket");
    expect(findNetworkApis("export const ok = 1;")).toHaveLength(0);
  });
});

describe("criterion 10: a single fixed read-only subprocess", () => {
  test("criterion 10: exactly one Bun.spawn call exists, in src/git.ts, with the fixed git argv and no shell", async () => {
    const sources = await readSources("src");
    const audit = auditSpawnCalls(sources);
    expect(audit.spawnFiles).toEqual(["src/git.ts"]);
    expect(audit.spawnCount).toBe(1);
    expect(audit.shellTrue).toBe(false);
    expect(audit.spawnSync).toBe(false);
    expect(audit.bunDollar).toBe(false);
    expect(audit.childProcess).toBe(false);

    const gitSource = sources.find((source) => source.path === "src/git.ts");
    expect(gitSource).toBeDefined();
    const normalized = (gitSource?.text ?? "").replace(/\s+/g, " ");
    expect(normalized).toContain(
      'Bun.spawn(["git", "--no-optional-locks", "-C", root, "ls-files", "--error-unmatch", "--", ".env"], { stdout: "ignore", stderr: "ignore", timeout: 2000 })',
    );
    expect(normalized).toContain("timeout: 2000");
  });

  test("criterion 10 (canary): the audit catches a second spawn, a shell option and a sync spawn", () => {
    const canary: SourceFile[] = [
      { path: "src/a.ts", text: "Bun.spawn([]); Bun.spawn([]);" },
      { path: "src/b.ts", text: "const options = { shell: true }; Bun.spawnSync([]);" },
    ];
    const audit = auditSpawnCalls(canary);
    expect(audit.spawnCount).toBe(2);
    expect(audit.spawnFiles).toEqual(["src/a.ts"]);
    expect(audit.shellTrue).toBe(true);
    expect(audit.spawnSync).toBe(true);
    expect(audit.childProcess).toBe(false);
  });

  test("criterion 10: package.json needs no Node runtime", async () => {
    const pkg = JSON.parse(await Bun.file(`${repoRoot}/package.json`).text()) as {
      name?: string;
      version?: string;
      type?: string;
      bin?: Record<string, string>;
      scripts?: Record<string, string>;
      engines?: { node?: string };
    };
    expect(pkg.name).toBe("mvp-doctor");
    expect(pkg.version).toBe("0.1.1");
    expect(pkg.type).toBe("module");
    expect(pkg.bin?.["mvp-doctor"]).toBe("./bin/mvp-doctor");
    expect(pkg.scripts?.typecheck).toBe("bun scripts/typecheck.ts");
    expect(pkg.scripts?.test).toBe("bun test");
    expect(pkg.engines?.node).toBeUndefined();
  });
});

describe("criterion 6: a full secret never reaches any output", () => {
  test("criterion 6: the original literal is absent from stdout, stderr, JSON and --out, and the redacted form is present", async () => {
    const secret = "sk-proj-AbCdEfGhIjKlMnOpQrStUvWx";
    await inTempDir("secret-output", async (directory) => {
      const target = `${directory}/target`;
      writeFile(target, "src/config.ts", `export const key = "${secret}";\n`);
      const markdown = runCli([target]);
      const json = runCli([target, "--json"]);
      const outDirectory = `${directory}/out`;
      writeFile(outDirectory, ".keep", "");
      const withOut = runCli([target, "--out", `${outDirectory}/report.md`]);

      for (const run of [markdown, json, withOut]) {
        expect(run.exitCode).toBe(0);
        expect(run.stdout).not.toContain(secret);
        expect(run.stderr).not.toContain(secret);
      }
      const written = await Bun.file(`${outDirectory}/report.md`).text();
      expect(written).not.toContain(secret);

      expect(markdown.stdout).toContain("sk-\u2026<redacted>");
      expect(json.stdout).toContain("sk-\u2026<redacted>");
      expect(written).toContain("sk-\u2026<redacted>");

      const parsed = JSON.parse(json.stdout) as { findings: Array<{ evidence?: string }> };
      expect(parsed.findings).toHaveLength(1);
      expect(parsed.findings[0]?.evidence).toBe("sk-\u2026<redacted>");
    });
  });
});

describe("criterion 9: a finding always has a location", () => {
  const base: Omit<FindingInput, "file" | "line"> = {
    check: "secrets",
    code: "openai-key",
    severity: "critical",
    confidence: "certain",
    title: "OpenAI API key is hardcoded",
    remediation: "rotate the key",
  };

  test("criterion 9: createFinding rejects absolute, ./-prefixed, escaping and empty file paths", () => {
    for (const file of ["/etc/passwd", "./src/a.ts", "../a.ts", "src/../../a.ts", "", "C:/src/a.ts"]) {
      expect(() => createFinding({ ...base, file, line: 1 })).toThrow();
    }
  });

  test("criterion 9: createFinding rejects a non-integer line or a line below 1", () => {
    for (const line of [0, -1, 1.5, Number.NaN]) {
      expect(() => createFinding({ ...base, file: "src/a.ts", line })).toThrow();
    }
  });

  test("criterion 9: createFinding accepts a relative file and a line >= 1", () => {
    const finding = createFinding({ ...base, file: "src/a.ts", line: 3 });
    expect(finding.file).toBe("src/a.ts");
    expect(finding.line).toBe(3);
    expect(finding.id).toBe("secrets:openai-key:src/a.ts:3");
  });

  test("criterion 9: a colliding location gets the deterministic :2 suffix", () => {
    const seen = new Set<string>();
    const first = createFinding({ ...base, file: "src/a.ts", line: 3 }, seen);
    const second = createFinding({ ...base, file: "src/a.ts", line: 3 }, seen);
    expect(first.id).toBe("secrets:openai-key:src/a.ts:3");
    expect(second.id).toBe("secrets:openai-key:src/a.ts:3:2");
  });

  test("criterion 9: the renderers reject a finding with an empty location", () => {
    const broken: Finding = {
      id: "secrets:openai-key::0",
      check: "secrets",
      code: "openai-key",
      severity: "critical",
      confidence: "certain",
      title: "broken",
      file: "",
      line: 0,
      remediation: "none",
    };
    const report = buildReport({ findings: [broken], notes: NOTES, target: "/tmp/target" });
    expect(() => renderMarkdown(report)).toThrow();
    expect(() => renderJson(report)).toThrow();
  });

  test("criterion 9: every finding a real scan produces has a relative file and a line >= 1", async () => {
    const result = await runScan(`${repoRoot}/test/fixtures/secrets`);
    expect(result.findings.length).toBeGreaterThan(0);
    for (const finding of result.findings) {
      expect(finding.file.startsWith("/")).toBe(false);
      expect(finding.file.startsWith("./")).toBe(false);
      expect(finding.file.includes("\\")).toBe(false);
      expect(Number.isInteger(finding.line)).toBe(true);
      expect(finding.line).toBeGreaterThanOrEqual(1);
    }
  });
});
