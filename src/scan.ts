import { checks } from "./checks/index";
import { readEnvTracking } from "./git";
import type {
  EnvTracking,
  Finding,
  ScanContext,
  ScanNotes,
  ScanResult,
  ScannedFile,
  SkippedCheck,
} from "./types";

export const EXCLUDED_DIRECTORIES: readonly string[] = [
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  "coverage",
];

const MAX_FILE_BYTES = 1024 * 1024;
const SNIFF_BYTES = 8 * 1024;
const ROOT_ENV = ".env";
const SOURCE_EXTENSIONS: readonly string[] = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"];

interface Walked {
  files: ScannedFile[];
  fileEntries: Set<string>;
  directories: Set<string>;
  symlinks: Set<string>;
  notes: ScanNotes;
}

function compareStrings(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export function toAbsolutePath(input: string): string {
  const raw = input.startsWith("/") ? input : `${process.cwd()}/${input}`;
  const segments: string[] = [];
  for (const segment of raw.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return `/${segments.join("/")}`;
}

function isExcludedDirectoryName(name: string): boolean {
  return EXCLUDED_DIRECTORIES.includes(name);
}

function firstExcludedAncestor(relPath: string): string | undefined {
  const segments = relPath.split("/");
  for (let index = 0; index < segments.length - 1; index += 1) {
    if (isExcludedDirectoryName(segments[index])) {
      return segments.slice(0, index + 1).join("/");
    }
  }
  return undefined;
}

function isUnderAny(relPath: string, roots: Set<string>): boolean {
  for (const root of roots) {
    if (relPath === root || relPath.startsWith(`${root}/`)) return true;
  }
  return false;
}

function normalizeRelPath(input: string): string | undefined {
  if (input.startsWith("/")) return undefined;
  const segments: string[] = [];
  for (const segment of input.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (segments.length === 0) return undefined;
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return segments.join("/");
}

async function walk(root: string): Promise<Walked> {
  const allEntries = [
    ...new Bun.Glob("**/*").scanSync({ cwd: root, dot: true, onlyFiles: false, followSymlinks: false }),
  ].sort(compareStrings);
  const fileEntries = new Set<string>(
    [...new Bun.Glob("**/*").scanSync({ cwd: root, dot: true, onlyFiles: true, followSymlinks: false })].sort(
      compareStrings,
    ),
  );

  const directories = new Set<string>();
  for (const entry of allEntries) {
    const segments = entry.split("/");
    for (let index = 1; index < segments.length; index += 1) {
      directories.add(segments.slice(0, index).join("/"));
    }
  }

  const excludedRoots = new Set<string>();
  for (const entry of allEntries) {
    const excluded = firstExcludedAncestor(entry);
    if (excluded !== undefined) excludedRoots.add(excluded);
  }

  const symlinks = new Set<string>();
  for (const entry of allEntries) {
    if (fileEntries.has(entry) || directories.has(entry)) continue;
    if (isUnderAny(entry, excludedRoots)) continue;
    const name = entry.split("/").pop() ?? entry;
    let isDirectory = false;
    try {
      isDirectory = (await Bun.file(`${root}/${entry}`).stat()).isDirectory();
    } catch {
      isDirectory = false;
    }
    if (isDirectory) {
      if (isExcludedDirectoryName(name)) excludedRoots.add(entry);
      else directories.add(entry);
      continue;
    }
    symlinks.add(entry);
  }

  const details: string[] = [];
  const sortedExcluded = [...excludedRoots].sort(compareStrings);
  for (const excluded of sortedExcluded) details.push(`excluded directory: ${excluded}`);
  const sortedSymlinks = [...symlinks].sort(compareStrings);
  for (const symlink of sortedSymlinks) details.push(`skipped symlink: ${symlink}`);

  let skippedPaths = sortedExcluded.length + sortedSymlinks.length;
  const files: ScannedFile[] = [];
  const sortedFileEntries = [...fileEntries].sort(compareStrings);
  for (const relPath of sortedFileEntries) {
    if (isUnderAny(relPath, excludedRoots)) continue;
    if (relPath === ROOT_ENV) continue;
    const file = Bun.file(`${root}/${relPath}`);
    const size = file.size;
    if (size > MAX_FILE_BYTES) {
      skippedPaths += 1;
      details.push(`skipped large file: ${relPath} (${size} bytes)`);
      continue;
    }
    let head: Uint8Array;
    try {
      head = new Uint8Array(await file.slice(0, SNIFF_BYTES).arrayBuffer());
    } catch {
      skippedPaths += 1;
      details.push(`unreadable file: ${relPath}`);
      continue;
    }
    if (head.includes(0)) {
      skippedPaths += 1;
      details.push(`skipped binary file: ${relPath}`);
      continue;
    }
    let text: string;
    try {
      text = await file.text();
    } catch {
      skippedPaths += 1;
      details.push(`unreadable file: ${relPath}`);
      continue;
    }
    files.push({ path: relPath, text });
  }

  return {
    files,
    fileEntries,
    directories,
    symlinks,
    notes: { filesScanned: files.length, skippedPaths, details },
  };
}

function resolveImport(
  fromPath: string,
  specifier: string,
  filesByPath: Map<string, ScannedFile>,
): string | undefined {
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) return undefined;
  const baseDirectory = fromPath.includes("/") ? fromPath.slice(0, fromPath.lastIndexOf("/")) : "";
  const base = normalizeRelPath(baseDirectory === "" ? specifier : `${baseDirectory}/${specifier}`);
  if (base === undefined) return undefined;
  const candidates: string[] = [base];
  for (const extension of SOURCE_EXTENSIONS) candidates.push(`${base}${extension}`);
  for (const extension of SOURCE_EXTENSIONS) {
    candidates.push(base === "" ? `index${extension}` : `${base}/index${extension}`);
  }
  for (const candidate of candidates) {
    if (filesByPath.has(candidate)) return candidate;
  }
  return undefined;
}

const IMPORT_PATTERNS: readonly RegExp[] = [
  /\bfrom\s*["']([^"']+)["']/g,
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  /(?:^|[\n;])\s*import\s*["']([^"']+)["']/g,
];

function collectImports(file: ScannedFile, filesByPath: Map<string, ScannedFile>): string[] {
  const resolved = new Set<string>();
  for (const pattern of IMPORT_PATTERNS) {
    for (const match of file.text.matchAll(pattern)) {
      const specifier = match[1];
      if (specifier === undefined) continue;
      const target = resolveImport(file.path, specifier, filesByPath);
      if (target !== undefined) resolved.add(target);
    }
  }
  return [...resolved].sort(compareStrings);
}

function createContext(
  root: string,
  walked: Walked,
  envTracking: EnvTracking | null,
  skipped: SkippedCheck[],
): ScanContext {
  const filesByPath = new Map<string, ScannedFile>();
  for (const file of walked.files) filesByPath.set(file.path, file);
  const allPaths = new Set<string>([...walked.fileEntries, ...walked.directories, ...walked.symlinks]);
  return {
    root,
    files: walked.files,
    notes: walked.notes,
    skipped,
    envTracking,
    exists(relPath: string): boolean {
      const normalized = normalizeRelPath(relPath);
      return normalized !== undefined && allPaths.has(normalized);
    },
    list(relDir: string): string[] {
      const normalized = relDir === "" ? "" : normalizeRelPath(relDir);
      if (normalized === undefined) return [];
      const prefix = normalized === "" ? "" : `${normalized}/`;
      return walked.files
        .map((file) => file.path)
        .filter((path) => path.startsWith(prefix))
        .sort(compareStrings);
    },
    read(relPath: string): string | undefined {
      const normalized = normalizeRelPath(relPath);
      if (normalized === undefined) return undefined;
      return filesByPath.get(normalized)?.text;
    },
    isSymlink(relPath: string): boolean {
      const normalized = normalizeRelPath(relPath);
      return normalized !== undefined && walked.symlinks.has(normalized);
    },
    importsOf(file: ScannedFile): string[] {
      return collectImports(file, filesByPath);
    },
  };
}

export async function runScan(root: string): Promise<ScanResult> {
  const rootPath = toAbsolutePath(root);
  const walked = await walk(rootPath);
  let envTracking: EnvTracking | null = null;
  if (walked.fileEntries.has(ROOT_ENV) || walked.symlinks.has(ROOT_ENV)) {
    envTracking = await readEnvTracking(rootPath);
  }
  const skipped: SkippedCheck[] = [];
  const context = createContext(rootPath, walked, envTracking, skipped);
  const findings: Finding[] = [];
  for (const check of checks) {
    const result = check.run(context);
    findings.push(...result.findings);
    if (result.skipped !== undefined) skipped.push(...result.skipped);
  }
  return { findings, skipped, notes: walked.notes };
}
