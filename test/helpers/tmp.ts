import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";

const BASE = "/tmp/opencode";

function uniqueLabel(label: string): string {
  return `${label}-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
}

export function makeTempDir(label = "case"): string {
  mkdirSync(BASE, { recursive: true });
  const directory = `${BASE}/mvp-doctor-${uniqueLabel(label)}`;
  mkdirSync(directory, { recursive: true });
  return directory;
}

export function removeTempDir(directory: string): void {
  rmSync(directory, { recursive: true, force: true });
}

export async function inTempDir<T>(label: string, callback: (directory: string) => T | Promise<T>): Promise<T> {
  const directory = makeTempDir(label);
  try {
    return await callback(directory);
  } finally {
    removeTempDir(directory);
  }
}

export function writeFile(directory: string, relativePath: string, content: string): void {
  const absolutePath = `${directory}/${relativePath}`;
  const slash = absolutePath.lastIndexOf("/");
  if (slash > 0) mkdirSync(absolutePath.slice(0, slash), { recursive: true });
  writeFileSync(absolutePath, content);
}

export function makeDirectory(directory: string, relativePath: string): void {
  mkdirSync(`${directory}/${relativePath}`, { recursive: true });
}

export function makeSymlink(directory: string, relativePath: string, target: string): void {
  const absolutePath = `${directory}/${relativePath}`;
  const slash = absolutePath.lastIndexOf("/");
  if (slash > 0) mkdirSync(absolutePath.slice(0, slash), { recursive: true });
  symlinkSync(target, absolutePath);
}

export function setMode(absolutePath: string, mode: number): void {
  chmodSync(absolutePath, mode);
}

export function git(directory: string, args: string[]): { code: number; stdout: string; stderr: string } {
  const proc = Bun.spawnSync(["git", ...args], { cwd: directory, stdout: "pipe", stderr: "pipe" });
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
