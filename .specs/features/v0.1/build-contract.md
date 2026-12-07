# MVP Doctor v0.1 - build contract

**This file is an orchestration aid, not scope.** `.specs/features/v0.1/plan.md` is the only scope
authority. Where this file and the plan disagree, the plan wins and the builder must say so in its
report instead of choosing silently.

## Slices and file ownership

| Slice | Criteria | Owns |
| --- | --- | --- |
| S1 | 1-16 | scaffold, CLI, walk, `.env` state, secret patterns, Markdown, JSON renderer, redaction, help/version, arg errors |
| S2 | 17-21 | `src/checks/rls.ts`, `src/checks/privileged.ts` |
| S3 | 22-25 | `src/checks/unbounded-reads.ts`, `src/checks/n-plus-one.ts` |
| S4 | 26-31 | `src/checks/build-ignores-errors.ts`, `src/checks/input-validation.ts`, `src/checks/llm-cost.ts` |
| S5 | 32-39 | `src/config.ts` semantics, ignore/disable/severity/exclude, `--json` contract, `--fail-on` |
| S6 | 40-46 | `package.json` bin/scripts, README, CI, `.mvp-doctor.json`, determinism suite |

A slice may add fixtures and tests for its own criteria. It does not edit another slice's check module.

## Module layout

```
bin/mvp-doctor                  #!/usr/bin/env bun, imports main() from ../src/cli.ts
src/cli.ts                      parse argv, load config, resolve root, run scan, render, exit code
src/types.ts                    Finding, Severity, CheckId, ScannedFile, ScanContext, Report types
src/scan.ts                     walk, excludes, size/binary/symlink rules, read text, build context
src/git.ts                      the single subprocess: fixed read-only `git ls-files`
src/redact.ts                   redact()
src/report.ts                   sort, Markdown renderer, JSON renderer, Not verified / Disabled / Scan notes
src/config.ts                   `.mvp-doctor.json` load + validate (S5; S1 only `--config` existence)
src/checks/index.ts             `export const checks: Check[]` - one import/entry per implemented check
src/checks/secrets.ts           secrets + tracked `.env` states
src/checks/rls.ts               supabase-rls
src/checks/privileged.ts        privileged-client
src/checks/unbounded-reads.ts   unbounded-reads
src/checks/n-plus-one.ts        n-plus-one
src/checks/build-ignores-errors.ts
src/checks/input-validation.ts
src/checks/llm-cost.ts
scripts/typecheck.ts            TypeScript compiler API through Bun; no tsc shebang
test/**                         bun:test suites, fixtures under test/fixtures/
```

## Core types (`src/types.ts`)

```ts
export type Severity = "critical" | "high" | "medium" | "low" | "info";

export type CheckId =
  | "secrets"
  | "supabase-rls"
  | "privileged-client"
  | "unbounded-reads"
  | "n-plus-one"
  | "build-ignores-errors"
  | "input-validation"
  | "llm-cost";

export interface Finding {
  id: string;                                  // `${check}:${code}:${file}:${line}`, `:2` suffix on collision
  check: CheckId;
  code: string;                                // rule code: "tracked-env", "openai-key", ...
  severity: Severity;
  confidence: "certain" | "likely";
  title: string;
  file: string;                                // posix, relative to root, no leading "./"
  line: number;                                // integer >= 1, required
  column?: number;
  evidence?: string;                           // already redacted
  remediation: string;                         // manual text only, never a patch
}

export interface SkippedCheck { name: string; reason: string }

export interface ScannedFile {
  path: string;                                // posix relative
  text: string;                                // utf-8
  ast?: unknown;                               // ts.SourceFile for ts/tsx/js/jsx/mjs/cjs/mts/cts
}

export interface ScanContext {
  root: string;                                // absolute
  files: ScannedFile[];
  notes: { filesScanned: number; skippedPaths: number; details: string[] };
  skipped: SkippedCheck[];                     // scan-level Not verified entries
  exists(relPath: string): boolean;
  list(relDir: string): string[];              // sorted posix relative paths under relDir
  read(relPath: string): string | undefined;
  importsOf(file: ScannedFile): string[];      // resolved relative paths of local imports
}

export interface CheckResult { findings: Finding[]; skipped?: SkippedCheck[] }
export interface Check { id: CheckId; title: string; run(ctx: ScanContext): CheckResult }
```

`createFinding(input)` in `src/types.ts` (or `src/finding.ts`) is the only factory. It throws when
`file` is absolute, starts with `./`, is `..`-escaping, or `line` is not an integer >= 1. Every check
uses it, so criterion 9 holds by construction.

## CLI contract

Signature: `mvp-doctor [path] [--out FILE] [--json] [--fail-on LEVEL] [--config FILE] [--no-color] [--help] [--version]`

- `[path]` defaults to `.`. Resolve to an absolute directory. A missing path, a regular file or a
  symlink to a non-directory prints `target must be a directory: <path>` to stderr and exits 2.
- Unknown flag prints `unknown option: <flag>` to stderr and exits 2 without scanning. This is how
  `--fix` and `--patch` die (criteria 11-12); they are not listed in `--help`.
- `--help` prints usage naming every flag above and exits 0. `--version` prints `0.1.0` and exits 0.
- `--out FILE`: write the report to FILE (relative to the process cwd, not the target), print
  `Report written to <path-as-given>` to stderr and nothing to stdout, exit per `--fail-on`. A
  directory target, a missing parent or an unwritable path prints `cannot write report: <path>` to
  stderr and exits 2, leaving the target untouched. The tool never creates parent directories.
- `--fail-on LEVEL` accepts `never|critical|high|medium|low|info`, default `never`. Exit 1 when at
  least one non-ignored finding is at or above LEVEL, else 0. An invalid value exits 2.
- `--json` prints the JSON report to stdout. `--no-color` disables ANSI; Markdown is colored only
  when stdout is a TTY and the flag is absent, JSON never contains ANSI.
- Exit codes: `0` scan completed, `1` failing threshold, `2` usage/config/scan/io error.

## Report contract

Finding block in Markdown (exact member labels; a criterion looking for `file: src/config.ts` must
match literally):

```
### [critical] tracked-env: .env is tracked by git
- check: secrets
- code: tracked-env
- file: .env
- line: 1
- confidence: certain
- evidence: sk-…<redacted>
- remediation: rotate the key and git rm --cached .env
```

Sections, in this order, always present when non-empty:
`## Summary` (`- critical: N` ... `- ignored: N`), `## Findings` (or the single line `No findings`),
`## Ignored findings`, `## Disabled by config` (one `- <check id>` line), `## Not verified`
(one `- <name>: <reason>` line), `## Scan notes` (`- files scanned: N`, `- skipped paths: N` plus
detail lines).

JSON report, key order: `schemaVersion`, `tool`, `summary`, `findings`, `skippedChecks`,
`ignoredFindings`, then `generatedAt`, `target`, `scanNotes`.

```json
{"schemaVersion":1,"tool":{"name":"mvp-doctor","version":"0.1.0"},"summary":{"critical":0,"high":0,"medium":0,"low":0,"info":0,"total":0,"ignored":0,"disabled":0},"findings":[],"skippedChecks":[],"ignoredFindings":[]}
```

`ignoredFindings` entries are `{ "finding": Finding, "reason": string }`.

Ordering: severity `critical > high > medium > low > info`, then `file` ascending, then `line`
ascending, then `check`, then `code`. IDs are deterministic; two runs on the same fixture produce the
same order and IDs (criterion 45 ignores `generatedAt`).

## Scan contract

- Walk with `Bun.Glob` and `followSymlinks: false`; never follow a symlink. Regular files come from
  `**/*` with `onlyFiles: true`, directories are derived from entries that prefix another entry.
  Symlinks are entries that are neither; skip and count them. (Bun 1.4.5 has no `Bun.readdir` or
  `Bun.lstat`; `Bun.file().stat()` follows links, so this derivation is the reliable one.)
- Exclude directories `node_modules`, `.git`, `dist`, `build`, `.next`, `coverage` and config
  `exclude` globs. Count each skipped directory once, plus each skipped file, symlink, binary and
  oversize file, as one skipped path in `Scan notes`.
- Skip files above 1 MiB (`> 1024 * 1024` bytes) and binary files (NUL byte in the first 8 KiB)
  before decoding. Read UTF-8 only.
- `.env` handling is the secrets check's job, not a separate check: only the literal root `.env`.
  Root `.env` content is not scanned as source text; its state is the finding.
  - git says untracked and root `.gitignore` matches `.env` -> no finding.
  - git says untracked and `.gitignore` does not match -> `high`, code `env-not-ignored`, file
    `.env`, line 1, remediation `append .env to .gitignore`.
  - git says tracked (matched or not) -> `critical`, code `tracked-env`, file `.env`, line 1,
    remediation `rotate the key and git rm --cached .env`, text states `.gitignore` does not
    untrack a file.
  - git missing, not a repository, or timeout -> `Not verified` entry named `git tracked status`.
  - root `.gitignore` is a symlink -> `Not verified` entry named `.gitignore is a symlink`, do not
    read it, emit no ignore-state finding for an untracked `.env`; a tracked `.env` is still critical.
- The only subprocess in `src/` is in `src/git.ts`:
  `Bun.spawn(["git","--no-optional-locks","-C",root,"ls-files","--error-unmatch","--",".env"], { stdout:"ignore", stderr:"ignore", timeout:2000 })`.
  Exit 0 tracked, 1 untracked, anything else (128 not a repo, ENOENT, timeout) Not verified.
  Never `shell: true`. Nothing else in `src/` may call `Bun.spawn`, `Bun.spawnSync`, `Bun.$`,
  `child_process` or `WebSocket`, `fetch(`, `Bun.connect`, or import `node:*`.

## Check contract

`src/checks/index.ts` exports `checks: Check[]` with one entry per implemented check. A check that
cannot run returns `{ findings: [], skipped: [{ name, reason }] }` and never a clean line. Findings
carry remediation text only: there is no `fixes[]`, no patch module, no `--fix`, no `--patch`.

## Redaction contract

`redact(secret)` keeps at most the first 3 characters and appends the literal `…<redacted>`
(U+2026 horizontal ellipsis followed by `<redacted>`, exactly as criterion 1 writes it). An OpenAI key
therefore renders as `sk-…<redacted>`, a Supabase JWT as `eyJ…<redacted>`, a private key block
as `---…<redacted>`. Evidence is redacted before the Finding exists; the original literal never
reaches stdout, stderr or `--out`. When a matched line contains no secret span, evidence is omitted.

## Testing conventions

- `bun test` runs every `test/**/*.test.ts`. Tests call the same functions the CLI calls
  (`runScan`, `checks[].run`, `renderMarkdown`, `renderJson`, `main`).
- Static fixtures live under `test/fixtures/<name>/` and are committed. Anything needing git state,
  symlinks or permissions is built at runtime into a temp directory (`test/helpers/tmp.ts`) so the
  repo stays clean.
- Every criterion gets a positive and a negative case. The CLI-level tests spawn
  `bun run bin/mvp-doctor` with `Bun.spawnSync` from the test, never from `src/`.
- `.env` fixtures must never contain a real credential; use the fake literals the plan's placeholder
  filter already excludes elsewhere.

## Verified environment facts

- Bun 1.4.5 at `/etc/profiles/per-user/davinpkn/bin/bun`; Node 24 exists on this machine but the
  product must not need it. `bun install` is the only network step.
- `typescript@5.9.3` installed as a runtime dependency and `@types/bun` as a dev dependency;
  `bun run scripts/typecheck.ts` with `ts.createProgram` + `ts.getPreEmitDiagnostics` works and
  reports diagnostics. `tsconfig.json` needs `"types": ["bun"]`, `"skipLibCheck": true`.
- `Bun.Glob("**/*").scanSync({ dot: true, onlyFiles: true, followSymlinks: false })` skips symlinks;
  `onlyFiles: false` returns them. `Bun.file().stat()` follows symlinks.