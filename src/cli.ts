import { applyConfig, ConfigError, ConfigNotFoundError, loadConfig, type Config } from "./config";
import { buildReport, renderJson, renderMarkdown } from "./report";
import type { Report } from "./report";
import { runScan, toAbsolutePath } from "./scan";
import { SEVERITIES, TOOL_VERSION, severityRank } from "./types";
import type { Severity } from "./types";

export type FailOn = "never" | Severity;

export interface CliOptions {
  target: string;
  out?: string;
  json: boolean;
  failOn: FailOn;
  configPath?: string;
  noColor: boolean;
}

export interface ParsedArgs {
  options: CliOptions;
  help: boolean;
  version: boolean;
}

export type ParseResult = { ok: true; args: ParsedArgs } | { ok: false; message: string };

const FAIL_ON_VALUES: readonly string[] = ["never", ...SEVERITIES];

export const HELP_TEXT = `MVP Doctor ${TOOL_VERSION} - read-only diagnosis for TypeScript MVPs

Usage: mvp-doctor [path] [--out FILE] [--json] [--fail-on LEVEL] [--config FILE] [--no-color] [--help] [--version]

Arguments:
  path              directory to scan (default: .)

Options:
  --out FILE        write the report to FILE instead of stdout
  --json            print the JSON report
  --fail-on LEVEL   exit 1 when a finding is at or above LEVEL
                    (never, critical, high, medium, low, info; default: never)
  --config FILE     read configuration from FILE
  --no-color        disable ANSI colors in the Markdown report
  --help            print this help and exit
  --version         print the version and exit
`;

export function parseArgs(argv: string[]): ParseResult {
  let target: string | undefined;
  let out: string | undefined;
  let configPath: string | undefined;
  let json = false;
  let noColor = false;
  let help = false;
  let version = false;
  let failOn: FailOn = "never";

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    if (arg === "--help") {
      help = true;
      continue;
    }
    if (arg === "--version") {
      version = true;
      continue;
    }
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--no-color") {
      noColor = true;
      continue;
    }
    if (arg === "--out" || arg === "--config" || arg === "--fail-on") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("-")) {
        return { ok: false, message: `missing value for ${arg}` };
      }
      index += 1;
      if (arg === "--out") {
        out = value;
      } else if (arg === "--config") {
        configPath = value;
      } else {
        if (!FAIL_ON_VALUES.includes(value)) {
          return { ok: false, message: `invalid value for --fail-on: ${value}` };
        }
        failOn = value as FailOn;
      }
      continue;
    }
    if (arg.startsWith("-") && arg !== "-") {
      return { ok: false, message: `unknown option: ${arg}` };
    }
    if (target !== undefined) {
      return { ok: false, message: `unexpected argument: ${arg}` };
    }
    target = arg;
  }

  return {
    ok: true,
    args: {
      help,
      version,
      options: { target: target ?? ".", out, json, failOn, configPath, noColor },
    },
  };
}

function usageError(message: string): number {
  process.stderr.write(`${message}\n`);
  return 2;
}

async function isDirectory(absolutePath: string): Promise<boolean> {
  try {
    const stat = await Bun.file(absolutePath).stat();
    return stat.isDirectory();
  } catch {
    return false;
  }
}

async function canWriteFile(absolutePath: string): Promise<boolean> {
  try {
    const existing = await Bun.file(absolutePath).stat();
    if (existing.isDirectory()) return false;
  } catch {
    // The file does not exist yet, which is fine as long as the parent does.
  }
  const slash = absolutePath.lastIndexOf("/");
  const parent = slash <= 0 ? "/" : absolutePath.slice(0, slash);
  try {
    const parentStat = await Bun.file(parent).stat();
    return parentStat.isDirectory();
  } catch {
    return false;
  }
}

function exitCodeFor(report: Report, failOn: FailOn): number {
  if (failOn === "never") return 0;
  const threshold = severityRank(failOn);
  return report.findings.some((finding) => severityRank(finding.severity) <= threshold) ? 1 : 0;
}

export async function main(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv);
  if (!parsed.ok) return usageError(parsed.message);

  const { options, help, version } = parsed.args;
  if (help) {
    process.stdout.write(HELP_TEXT);
    return 0;
  }
  if (version) {
    process.stdout.write(`${TOOL_VERSION}\n`);
    return 0;
  }

  const targetPath = toAbsolutePath(options.target);
  let config: Config;
  try {
    config = await loadConfig(options.configPath, targetPath);
  } catch (error) {
    if (error instanceof ConfigNotFoundError || error instanceof ConfigError) return usageError(error.message);
    throw error;
  }
  if (!(await isDirectory(targetPath))) {
    return usageError(`target must be a directory: ${options.target}`);
  }

  const scan = await runScan(targetPath, { exclude: config.exclude });
  const applied = applyConfig(scan.findings, scan.skippedFacts, config);
  const report = buildReport({
    findings: applied.findings,
    skippedChecks: applied.skipped,
    ignoredFindings: applied.ignoredFindings,
    disabled: applied.disabled,
    notes: scan.notes,
    target: targetPath,
  });
  const text = options.json
    ? renderJson(report)
    : renderMarkdown(report, { color: !options.noColor && process.stdout.isTTY === true });

  if (options.out !== undefined) {
    const outPath = toAbsolutePath(options.out);
    if (!(await canWriteFile(outPath))) {
      return usageError(`cannot write report: ${options.out}`);
    }
    try {
      await Bun.write(outPath, text);
    } catch {
      return usageError(`cannot write report: ${options.out}`);
    }
    process.stderr.write(`Report written to ${options.out}\n`);
    return exitCodeFor(report, options.failOn);
  }

  process.stdout.write(text);
  return exitCodeFor(report, options.failOn);
}
