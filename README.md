# MVP Doctor

MVP Doctor is a read-only audit for TypeScript MVPs generated with tools such as Lovable, Bolt or
Cursor. One local command scans a repository and reports the mistakes that survive the demo but fail
on the first real user: leaked provider keys, tables without row level security, an admin client
behind an unprotected route, unbounded list queries, N+1 loops, request bodies used without a schema,
LLM calls with no output cap or rate limit, and a build that hides type and lint errors.

Every finding carries `file:line`, a severity, a confidence and manual remediation text. The tool
diagnoses; it does not operate.

- A scan makes zero network requests and needs no account, API key or LLM.
- The scan is read-only: it never edits the repository, never applies a fix and never emits code
  changes. The only write is the optional `--out FILE` report.
- `bun install` is the one-time network step. After that the tool runs offline.
- Findings are sorted by severity, then file and line: `critical`, `high`, `medium`, `low`, `info`.

## The eight checks

| Check | Severity | What it reports |
| --- | --- | --- |
| `secrets` | critical (high for an untracked `.env` that `.gitignore` misses) | Hardcoded OpenAI, Anthropic, AWS, GitHub, Stripe, Google and private-key material, a Supabase `service_role` JWT, and a root `.env` that is tracked by git or missing from `.gitignore`. |
| `supabase-rls` | high | A table created in `supabase/migrations` without row level security, or one whose RLS was disabled and never re-enabled. |
| `privileged-client` | high | A Supabase service-role client, or an admin client built from a service-role key, used behind a route with no auth check across the HTTP method and framework shapes the parser recognises; findings have confidence `likely`. |
| `unbounded-reads` | medium | A Supabase, Prisma or Drizzle list query with no `limit` or `take`. |
| `n-plus-one` | medium | A database call inside a loop or an async callback, which turns one request into one query per row. |
| `build-ignores-errors` | high | A Next.js config that sets `ignoreBuildErrors` or `ignoreDuringBuilds`, or a `build`, `typecheck` or `lint` script that ends with `|| true`. |
| `input-validation` | medium | A request body read with `request.json()`, `req.body` or `request.formData()` that no schema validation in the handler consumes; findings have confidence `likely`. |
| `llm-cost` | medium | An OpenAI or Anthropic call with no output cap or no timeout, or a public route that calls an LLM with no visible rate limit. The rate-limit finding has confidence `likely`. |

A check that cannot run is listed under `Not verified` with the reason; it is never reported as
clean. For example, `supabase-rls` is `Not verified` when the project has no `supabase/migrations`
directory.

## Requirements

- [Bun](https://bun.sh) 1.2 or newer. Node.js is not required at any point.
- Linux, macOS or WSL.

## Install

Clone the repository, then run the one-time install:

```sh
bun install
```

This is the only step that uses the network. It downloads the runtime dependency `typescript` and
the dev dependency `@types/bun`.

## Run a scan

From the repository root:

```sh
bun run bin/mvp-doctor <path>
```

For example:

```sh
bun run bin/mvp-doctor .
bun run bin/mvp-doctor ../my-mvp
bun run bin/mvp-doctor ../my-mvp --json
bun run bin/mvp-doctor ../my-mvp --out report.md
```

The package is not published yet, so `bunx mvp-doctor` only works after a future publish. Use
`bun run bin/mvp-doctor` against a local checkout.

## Usage

```text
mvp-doctor [path] [--out FILE] [--json] [--fail-on LEVEL] [--config FILE] [--no-color] [--help] [--version]
```

| Flag | Meaning |
| --- | --- |
| `path` | Directory to scan. Default: `.` |
| `--out FILE` | Write the report to `FILE` instead of stdout. The only file the tool writes. |
| `--json` | Print the machine-readable JSON report. |
| `--fail-on LEVEL` | Exit `1` when a finding is at or above `LEVEL`: `never`, `critical`, `high`, `medium`, `low` or `info`. Default: `never`. |
| `--config FILE` | Read configuration from `FILE` instead of `.mvp-doctor.json` in the scanned root. |
| `--no-color` | Disable ANSI colours in the Markdown report. |
| `--help` | Print usage and exit. |
| `--version` | Print the version and exit. |

### Exit codes

| Code | Meaning |
| --- | --- |
| `0` | The scan completed. This is also the result when findings exist but `--fail-on` is `never` (the default) or no finding reaches the threshold. |
| `1` | At least one finding is at or above the `--fail-on` threshold. The report is printed first. |
| `2` | Usage, scan or config error, such as an unknown flag, a missing target, an unreadable config or an invalid ignore entry. |

## Configuration

Commit a `.mvp-doctor.json` in the scanned root, or pass another file with `--config FILE`. The file
is optional. It supports four keys:

```json
{
  "exclude": ["legacy/**", "scripts/seed.ts"],
  "disable": ["n-plus-one"],
  "severity": { "unbounded-reads": "high" },
  "ignore": [
    {
      "check": "secrets",
      "path": "test/fixtures/**",
      "reason": "intentional fake secrets"
    }
  ]
}
```

| Key | Type | Effect |
| --- | --- | --- |
| `exclude` | string array of globs | Skips matching files and directories. |
| `disable` | array of check ids | Removes a check entirely; it is listed under `Disabled by config`, not under `Not verified`. |
| `severity` | object mapping a check id to a severity | Overrides the severity of that check's findings. |
| `ignore` | array of `{check, path, reason}` | Moves matching findings to `Ignored findings` and prints the reason. Every ignore needs a non-empty `reason`. |

An unknown key or check id exits `2` without scanning. A missing `reason` prints
`ignore reason required: <check> <path>` and exits `2`.

## JSON report

`--json` prints one object with no ANSI escape sequence. The stable contract starts with
`schemaVersion: 1`:

```json
{
  "schemaVersion": 1,
  "tool": { "name": "mvp-doctor", "version": "0.1.0" },
  "summary": { "critical": 0, "high": 0, "medium": 0, "low": 0, "info": 0, "total": 0, "ignored": 0, "disabled": 0 },
  "findings": [],
  "skippedChecks": [],
  "ignoredFindings": [],
  "generatedAt": "2026-12-07T00:00:00.000Z",
  "target": "/absolute/path",
  "scanNotes": { "filesScanned": 0, "skippedPaths": 0, "details": [] }
}
```

`ignoredFindings` entries are `{ "finding": Finding, "reason": string }`. Finding order and ids are
deterministic across runs on the same input; only `generatedAt` changes.

## What the scan reads

- TypeScript and JavaScript files with the extensions `.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`,
  `.mts` and `.cts`.
- `package.json` scripts, Next.js configs and `.sql` files under `supabase/migrations`.
- The literal root `.env` only, to report whether git tracks it and whether `.gitignore` ignores it.
  Its contents are never printed.

The walk skips `node_modules`, `.git`, `dist`, `build`, `.next` and `coverage`, binary files, files
above 1 MiB and symlinks. A symlink target is never followed.

## v0.1 limitations

- TypeScript and JavaScript only. Go, Python, Ruby, PHP and Java projects are not audited.
- The analysis is syntax and line heuristics. Where context is missing, findings say
  `confidence: likely`; there is no full taint or data-flow analysis.
- No remote scan, GitHub App or pull-request comments. The tool only reads a local directory.
- No fixes and no patches: the tool never generates or applies code changes. Every finding carries
  manual remediation text.
- No dependency CVE audit and no replacement for `npm audit`.
- No secret rotation or revocation: rotate keys in the provider console.
- No git history rewrite: removing a key from history is a separate, destructive operation.
- No watch mode, daemon or dashboard; the one-shot CLI is the whole surface.
- Only the root `.env` is inspected. Nested env files are out of scope.
- Supported on Linux, macOS and WSL. Windows-specific path and shell behaviour is out of scope.

## License

MIT. See [LICENSE](LICENSE).