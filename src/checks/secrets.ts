import { redact } from "../redact";
import { createFinding } from "../types";
import type { Check, CheckResult, Finding, ScanContext, SkippedCheck } from "../types";

interface SecretRule {
  code: string;
  title: string;
  pattern: RegExp;
  valueGroup?: number;
}

const SECRET_RULES: readonly SecretRule[] = [
  {
    code: "private-key",
    title: "private key is hardcoded",
    pattern: /-----BEGIN (?:[A-Z0-9]+ )?PRIVATE KEY-----/g,
  },
  {
    code: "anthropic-key",
    title: "Anthropic API key is hardcoded",
    pattern: /sk-ant-[A-Za-z0-9_-]{20,}/g,
  },
  {
    code: "openai-key",
    title: "OpenAI API key is hardcoded",
    pattern: /sk-(?!ant-)[A-Za-z0-9_-]{20,}/g,
  },
  {
    code: "aws-access-key",
    title: "AWS access key id is hardcoded",
    pattern: /AKIA[0-9A-Z]{16}/g,
  },
  {
    code: "aws-secret-key",
    title: "AWS secret access key is hardcoded",
    pattern: /(?:aws_secret_access_key|AWS_SECRET_ACCESS_KEY)["']?\s*[:=]\s*["']([A-Za-z0-9/+=]{40})["']/g,
    valueGroup: 1,
  },
  {
    code: "github-token",
    title: "GitHub token is hardcoded",
    pattern: /gh[pousr]_[A-Za-z0-9]{36,}/g,
  },
  {
    code: "github-pat",
    title: "GitHub fine-grained token is hardcoded",
    pattern: /github_pat_[A-Za-z0-9_]{22,}/g,
  },
  {
    code: "stripe-secret-key",
    title: "Stripe live key is hardcoded",
    pattern: /[sr]k_live_[A-Za-z0-9]{20,}/g,
  },
  {
    code: "google-api-key",
    title: "Google API key is hardcoded",
    pattern: /AIza[0-9A-Za-z_-]{35}/g,
  },
];

const JWT_PATTERN = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
const PLACEHOLDER_MARKERS: readonly string[] = ["your-", "example", "test", "fake", "dummy"];
const SECRET_REMEDIATION =
  "rotate the key, then read it from an environment variable that is not committed";

function isPlaceholder(value: string): boolean {
  const lower = value.toLowerCase();
  for (const marker of PLACEHOLDER_MARKERS) {
    if (lower.includes(marker)) return true;
  }
  return /<[^>]*>/.test(value);
}

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) starts.push(index + 1);
  }
  return starts;
}

function locate(starts: number[], index: number): { line: number; column: number } {
  let low = 0;
  let high = starts.length - 1;
  let line = 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (starts[middle] <= index) {
      line = middle + 1;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  const start = starts[line - 1] ?? 0;
  return { line, column: index - start + 1 };
}

function jwtRole(token: string): string | undefined {
  const parts = token.split(".");
  const payload = parts[1];
  if (payload === undefined) return undefined;
  const padded = payload.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (payload.length % 4)) % 4);
  try {
    const parsed: unknown = JSON.parse(atob(padded));
    if (typeof parsed !== "object" || parsed === null || !("role" in parsed)) return undefined;
    const role = (parsed as { role?: unknown }).role;
    return typeof role === "string" ? role : undefined;
  } catch {
    return undefined;
  }
}

function scanSourceSecrets(ctx: ScanContext, seen: Set<string>): Finding[] {
  const findings: Finding[] = [];
  for (const file of ctx.files) {
    const starts = lineStarts(file.text);
    for (const rule of SECRET_RULES) {
      for (const match of file.text.matchAll(rule.pattern)) {
        const raw = rule.valueGroup === undefined ? match[0] : match[rule.valueGroup];
        if (raw === undefined || isPlaceholder(raw)) continue;
        const position = locate(starts, match.index ?? 0);
        findings.push(
          createFinding(
            {
              check: "secrets",
              code: rule.code,
              severity: "critical",
              confidence: "certain",
              title: rule.title,
              file: file.path,
              line: position.line,
              column: position.column,
              evidence: redact(raw),
              remediation: SECRET_REMEDIATION,
            },
            seen,
          ),
        );
      }
    }
    for (const match of file.text.matchAll(JWT_PATTERN)) {
      const token = match[0];
      if (isPlaceholder(token) || jwtRole(token) !== "service_role") continue;
      const position = locate(starts, match.index ?? 0);
      findings.push(
        createFinding(
          {
            check: "secrets",
            code: "supabase-service-role-key",
            severity: "critical",
            confidence: "certain",
            title: "Supabase service_role key is hardcoded",
            file: file.path,
            line: position.line,
            column: position.column,
            evidence: redact(token),
            remediation: SECRET_REMEDIATION,
          },
          seen,
        ),
      );
    }
  }
  return findings;
}

function globToRegExp(glob: string): RegExp {
  let pattern = "^";
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index];
    if (char === "*") {
      if (glob[index + 1] === "*") {
        pattern += ".*";
        index += 1;
        if (glob[index + 1] === "/") index += 1;
      } else {
        pattern += "[^/]*";
      }
      continue;
    }
    if (char === "?") {
      pattern += "[^/]";
      continue;
    }
    if ("+^$.|()[]{}".includes(char)) {
      pattern += `\\${char}`;
      continue;
    }
    pattern += char;
  }
  return new RegExp(`${pattern}$`);
}

function matchesRootEnv(pattern: string): boolean {
  let candidate = pattern.trim();
  if (candidate.startsWith("/")) candidate = candidate.slice(1);
  if (candidate.startsWith("**/")) candidate = candidate.slice(3);
  if (candidate.endsWith("/")) candidate = candidate.slice(0, -1);
  if (candidate === "") return false;
  return globToRegExp(candidate).test(".env");
}

function gitignoreIgnoresEnv(text: string): boolean {
  let ignored = false;
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const negated = line.startsWith("!");
    const pattern = negated ? line.slice(1) : line;
    if (pattern === "") continue;
    if (matchesRootEnv(pattern)) ignored = !negated;
  }
  return ignored;
}

function envFindings(
  ctx: ScanContext,
  seen: Set<string>,
): { findings: Finding[]; skipped: SkippedCheck[] } {
  const findings: Finding[] = [];
  const skipped: SkippedCheck[] = [];
  if (!ctx.exists(".env")) return { findings, skipped };

  const gitignoreIsSymlink = ctx.isSymlink(".gitignore");
  if (gitignoreIsSymlink) {
    skipped.push({
      name: ".gitignore is a symlink",
      reason: "the root .gitignore is a symlink, so it was not read",
    });
  }

  const tracking = ctx.envTracking;
  if (tracking === null || tracking.status === "unknown") {
    skipped.push({
      name: "git tracked status",
      reason: tracking === null ? "git tracked state was not checked" : tracking.reason,
    });
    return { findings, skipped };
  }

  if (tracking.status === "tracked") {
    findings.push(
      createFinding(
        {
          check: "secrets",
          code: "tracked-env",
          severity: "critical",
          confidence: "certain",
          title: ".env is tracked by git; .gitignore does not untrack a file",
          file: ".env",
          line: 1,
          remediation: "rotate the key and git rm --cached .env",
        },
        seen,
      ),
    );
    return { findings, skipped };
  }

  if (gitignoreIsSymlink) return { findings, skipped };

  const gitignore = ctx.read(".gitignore");
  if (gitignore === undefined || !gitignoreIgnoresEnv(gitignore)) {
    findings.push(
      createFinding(
        {
          check: "secrets",
          code: "env-not-ignored",
          severity: "high",
          confidence: "certain",
          title: ".env is not ignored by .gitignore",
          file: ".env",
          line: 1,
          remediation: "append .env to .gitignore",
        },
        seen,
      ),
    );
  }
  return { findings, skipped };
}

export const secretsCheck: Check = {
  id: "secrets",
  title: "Hardcoded secrets and tracked env files",
  run(ctx: ScanContext): CheckResult {
    const seen = new Set<string>();
    const env = envFindings(ctx, seen);
    const findings = [...env.findings, ...scanSourceSecrets(ctx, seen)];
    const result: CheckResult = { findings };
    if (env.skipped.length > 0) result.skipped = env.skipped;
    return result;
  },
};
