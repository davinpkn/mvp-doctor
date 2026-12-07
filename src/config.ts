import { checks } from "./checks/index";
import type { IgnoredFinding } from "./report";
import { SEVERITIES } from "./types";
import type { CheckId, Finding, Severity, SkippedCheck } from "./types";

export const CONFIG_FILE = ".mvp-doctor.json";

const ALLOWED_KEYS: readonly string[] = ["exclude", "disable", "severity", "ignore"];
const CHECK_IDS: readonly string[] = checks.map((check) => check.id);

export interface IgnoreRule {
  check: CheckId;
  path: string;
  reason: string;
}

export interface Config {
  path: string | undefined;
  exclude: string[];
  disable: CheckId[];
  severity: Partial<Record<CheckId, Severity>>;
  ignore: IgnoreRule[];
}

export interface SkippedFact extends SkippedCheck {
  check: CheckId;
}

export interface AppliedConfig {
  findings: Finding[];
  skipped: SkippedCheck[];
  ignoredFindings: IgnoredFinding[];
  disabled: CheckId[];
}

export function emptyConfig(): Config {
  return { path: undefined, exclude: [], disable: [], severity: {}, ignore: [] };
}

export class ConfigNotFoundError extends Error {
  readonly configPath: string;

  constructor(configPath: string) {
    super(`config not found: ${configPath}`);
    this.name = "ConfigNotFoundError";
    this.configPath = configPath;
  }
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

function invalidConfig(displayPath: string): ConfigError {
  return new ConfigError(`invalid config: ${displayPath}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSeverity(value: unknown): value is Severity {
  return typeof value === "string" && (SEVERITIES as readonly string[]).includes(value);
}

function isKnownCheck(value: string): boolean {
  return CHECK_IDS.includes(value);
}

function assertGlob(pattern: string, displayPath: string): void {
  try {
    new Bun.Glob(pattern);
  } catch {
    throw invalidConfig(displayPath);
  }
}

function parseExclude(value: unknown, displayPath: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw invalidConfig(displayPath);
  const exclude: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.trim() === "") throw invalidConfig(displayPath);
    assertGlob(entry, displayPath);
    exclude.push(entry);
  }
  return exclude;
}

function parseDisable(value: unknown, displayPath: string): CheckId[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw invalidConfig(displayPath);
  const disable: CheckId[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") throw invalidConfig(displayPath);
    if (!isKnownCheck(entry)) throw new ConfigError(`unknown check: ${entry}`);
    if (!disable.includes(entry as CheckId)) disable.push(entry as CheckId);
  }
  return disable;
}

function parseSeverity(value: unknown, displayPath: string): Partial<Record<CheckId, Severity>> {
  if (value === undefined) return {};
  if (!isRecord(value)) throw invalidConfig(displayPath);
  const severity: Partial<Record<CheckId, Severity>> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!isKnownCheck(key)) throw new ConfigError(`unknown check: ${key}`);
    if (!isSeverity(raw)) throw invalidConfig(displayPath);
    severity[key as CheckId] = raw;
  }
  return severity;
}

function parseIgnore(value: unknown, displayPath: string): IgnoreRule[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw invalidConfig(displayPath);
  const ignore: IgnoreRule[] = [];
  for (const raw of value) {
    if (!isRecord(raw)) throw invalidConfig(displayPath);
    const check = raw.check;
    if (typeof check !== "string") throw invalidConfig(displayPath);
    if (!isKnownCheck(check)) throw new ConfigError(`unknown check: ${check}`);
    const path = raw.path;
    if (typeof path !== "string" || path.trim() === "") throw invalidConfig(displayPath);
    const reason = raw.reason;
    if (typeof reason !== "string" || reason.trim() === "") {
      throw new ConfigError(`ignore reason required: ${check} ${path}`);
    }
    assertGlob(path, displayPath);
    ignore.push({ check: check as CheckId, path, reason });
  }
  return ignore;
}

export function parseConfig(text: string, displayPath: string): Config {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw invalidConfig(displayPath);
  }
  if (!isRecord(value)) throw invalidConfig(displayPath);
  for (const key of Object.keys(value)) {
    if (!ALLOWED_KEYS.includes(key)) throw new ConfigError(`unknown config key: ${key}`);
  }
  return {
    path: displayPath,
    exclude: parseExclude(value.exclude, displayPath),
    disable: parseDisable(value.disable, displayPath),
    severity: parseSeverity(value.severity, displayPath),
    ignore: parseIgnore(value.ignore, displayPath),
  };
}

async function readConfigFile(path: string, displayPath: string): Promise<Config> {
  let text: string;
  try {
    text = await Bun.file(path).text();
  } catch {
    throw invalidConfig(displayPath);
  }
  return parseConfig(text, displayPath);
}

export async function loadConfig(configPath: string | undefined, root: string): Promise<Config> {
  if (configPath !== undefined) {
    try {
      const stat = await Bun.file(configPath).stat();
      if (!stat.isFile()) throw invalidConfig(configPath);
    } catch (error) {
      if (error instanceof ConfigError) throw error;
      throw new ConfigNotFoundError(configPath);
    }
    return readConfigFile(configPath, configPath);
  }
  const rootConfigPath = `${root}/${CONFIG_FILE}`;
  try {
    const stat = await Bun.file(rootConfigPath).stat();
    if (!stat.isFile()) return emptyConfig();
  } catch {
    return emptyConfig();
  }
  return readConfigFile(rootConfigPath, rootConfigPath);
}

export function applyConfig(
  findings: Finding[],
  skippedFacts: SkippedFact[],
  config: Config,
): AppliedConfig {
  const disabled = [...new Set(config.disable)];
  const disabledSet = new Set<CheckId>(disabled);
  const rules = config.ignore.map((rule) => ({ rule, glob: new Bun.Glob(rule.path) }));
  const kept: Finding[] = [];
  const ignoredFindings: IgnoredFinding[] = [];
  for (const finding of findings) {
    if (disabledSet.has(finding.check)) continue;
    const severity = config.severity[finding.check];
    const updated = severity === undefined || severity === finding.severity ? finding : { ...finding, severity };
    const matched = rules.find((entry) => entry.rule.check === finding.check && entry.glob.match(finding.file));
    if (matched === undefined) kept.push(updated);
    else ignoredFindings.push({ finding: updated, reason: matched.rule.reason });
  }
  const skipped = skippedFacts
    .filter((fact) => !disabledSet.has(fact.check))
    .map((fact) => ({ name: fact.name, reason: fact.reason }));
  return { findings: kept, skipped, ignoredFindings, disabled };
}
