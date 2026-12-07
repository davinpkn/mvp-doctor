import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";

export const REPO_ROOT = `${import.meta.dir}/../..`;
export const BIN_PATH = `${REPO_ROOT}/bin/mvp-doctor`;
const TEMP_ROOT = "/tmp/opencode";

export interface RunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  cwd?: string;
  env?: Record<string, string>;
}

export interface Finding {
  id: string;
  check: string;
  code: string;
  severity: string;
  confidence: string;
  title: string;
  file: string;
  line: number;
  column?: number;
  evidence?: string;
  remediation: string;
}

export interface IgnoredFinding {
  finding: Finding;
  reason: string;
}

export interface SkippedCheck {
  name: string;
  reason: string;
}

export interface JsonReport {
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
  findings: Finding[];
  skippedChecks: SkippedCheck[];
  ignoredFindings: IgnoredFinding[];
  generatedAt: string;
  target: string;
  scanNotes: { filesScanned: number; skippedPaths: number; details: string[] };
}

export function runCli(args: string[], options: RunOptions = {}): RunResult {
  const proc = Bun.spawnSync([process.execPath, "run", BIN_PATH, ...args], {
    cwd: options.cwd ?? REPO_ROOT,
    stdout: "pipe",
    stderr: "pipe",
    ...(options.env === undefined ? {} : { env: options.env }),
  });
  return {
    exitCode: proc.exitCode ?? -1,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  };
}

export function runBun(args: string[], options: RunOptions = {}): RunResult {
  const proc = Bun.spawnSync([process.execPath, ...args], {
    cwd: options.cwd ?? REPO_ROOT,
    stdout: "pipe",
    stderr: "pipe",
    ...(options.env === undefined ? {} : { env: options.env }),
  });
  return {
    exitCode: proc.exitCode ?? -1,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  };
}

export function parseReport(result: RunResult): JsonReport {
  return JSON.parse(result.stdout) as JsonReport;
}

export async function withTempDir<T>(label: string, callback: (directory: string) => T | Promise<T>): Promise<T> {
  mkdirSync(TEMP_ROOT, { recursive: true });
  const directory = mkdtempSync(`${TEMP_ROOT}/mvp-doctor-acceptance-${label}-`);
  try {
    return await callback(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export function write(directory: string, relativePath: string, content: string): void {
  const absolutePath = `${directory}/${relativePath}`;
  const slash = absolutePath.lastIndexOf("/");
  if (slash > 0) mkdirSync(absolutePath.slice(0, slash), { recursive: true });
  writeFileSync(absolutePath, content);
}

export function writeJson(directory: string, relativePath: string, value: unknown): void {
  write(directory, relativePath, `${JSON.stringify(value, null, 2)}\n`);
}

export function setMode(absolutePath: string, mode: number): void {
  chmodSync(absolutePath, mode);
}

export function makeSymlink(directory: string, relativePath: string, target: string): void {
  const absolutePath = `${directory}/${relativePath}`;
  const slash = absolutePath.lastIndexOf("/");
  if (slash > 0) mkdirSync(absolutePath.slice(0, slash), { recursive: true });
  symlinkSync(target, absolutePath);
}

export function git(directory: string, args: string[]): { code: number; stdout: string; stderr: string } {
  const proc = Bun.spawnSync(["git", ...args], {
    cwd: directory,
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: proc.exitCode ?? -1,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  };
}

export function initRepo(directory: string): void {
  const result = git(directory, ["init", "-q"]);
  if (result.code !== 0) throw new Error(`git init failed: ${result.stderr}`);
}

export function trackFile(directory: string, relativePath: string): void {
  const result = git(directory, ["add", "-f", "--", relativePath]);
  if (result.code !== 0) throw new Error(`git add failed: ${result.stderr}`);
}

export async function treeHash(directory: string): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256");
  const entries = [
    ...new Bun.Glob("**/*").scanSync({ cwd: directory, dot: true, onlyFiles: true, followSymlinks: false }),
  ].sort();
  for (const relativePath of entries) {
    hasher.update(relativePath);
    hasher.update("\u0000");
    hasher.update(new Uint8Array(await Bun.file(`${directory}/${relativePath}`).arrayBuffer()));
    hasher.update("\u0000");
  }
  return hasher.digest("hex");
}

// Secret-shaped literals are assembled at runtime so this suite's own source never
// contains a full secret the repository self-scan (criterion 46) would report.
export function openAiKey(): string {
  return ["sk", "proj", "QqZz9YyXx8WwVv7UuTt6Ss"].join("-");
}

export function anthropicKey(): string {
  return ["sk-ant-", "api03-AbCdEfGhIjKlMnOpQrStUvWx"].join("");
}

export function base64url(value: string): string {
  return Buffer.from(value, "utf8").toString("base64url");
}

export function makeJwt(payload: Record<string, string>): string {
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = base64url(JSON.stringify(payload));
  return `${header}.${body}.c2lnbmF0dXJlLXZhbHVl`;
}

export function writeMultiFindingTarget(directory: string): void {
  write(directory, "src/config.ts", `export const apiKey = "${openAiKey()}";\n`);
  write(
    directory,
    "supabase/migrations/20240101000000_init.sql",
    "create table public.profiles (\n  id uuid primary key\n);\n",
  );
  write(
    directory,
    "lib/admin.ts",
    [
      'import { createClient } from "@supabase/supabase-js";',
      "",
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
      "",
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
      "",
      "const prisma = new PrismaClient();",
      "",
      "export async function loadUsers(ids: number[]) {",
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
    ["const nextConfig = {", "  typescript: {", "    ignoreBuildErrors: true,", "  },", "};", "", "export default nextConfig;", ""].join("\n"),
  );
  write(
    directory,
    "app/api/create/route.ts",
    [
      "export async function POST(request: Request) {",
      "  const data = await request.json();",
      "  return Response.json({ data });",
      "}",
      "",
    ].join("\n"),
  );
  write(
    directory,
    "app/api/llm/route.ts",
    [
      'import OpenAI from "openai";',
      "",
      "const client = new OpenAI();",
      "",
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
