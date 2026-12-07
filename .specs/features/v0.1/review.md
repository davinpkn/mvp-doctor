# MVP Doctor v0.1 - review

**Reviewer:** fresh sub-agent, did not write the code.
**Scope:** plan `64090ed`, build contract `b9397ee`, slices `a23ad49`..`942fa0f`, acceptance suite `e495972` (rewritten from `1c94360` for GitHub push protection: the Stripe placeholder is assembled at runtime instead of stored as a literal).
**Verdict: CHANGES REQUESTED**

Two confirmed core false negatives (RLS block comments, App Router handler aliases) and two
confirmed lower-severity false positives/misses (RLS `if exists`, `@/` rate-limit import) need a fix
pass. The rest of the 46 criteria passed the probes below.

## Criteria

| # | Result | Probe |
| --- | --- | --- |
| 1 | pass | `bun run bin/mvp-doctor test/fixtures/secrets` -> `critical` `openai-key` at `src/config.ts:3`, evidence `sk-…<redacted>`, exit 0 |
| 2 | pass | `--out` probe wrote the redacted report, stdout 0 bytes, exit 0; suite asserts `Report written to report.md` on stderr |
| 3 | pass | seven `.env` cases in `/tmp/opencode/mvpdoct/envcases` (untracked+ignored, untracked missed, tracked, git absent, not a repo, symlinked `.gitignore`, `**/.env`, negation) |
| 4 | pass* | secret planted in `node_modules`, `.git`, `dist`, `build`, `.next`, `coverage`, a symlink to an outside file, a 1.1 MB file and a binary file: no finding, `skipped paths: 9`; see note F6 for the uncounted directory symlink |
| 5 | pass | `rg` over `src/` for `node:` specifiers, `fetch(`, `Bun.connect`, `WebSocket`, `child_process`, `Bun.spawnSync`: none; suite scans `src/` and has a positive canary |
| 6 | pass | planted `sk-proj-SECRETLITERAL...`: 0 literal hits in stdout, stderr, JSON and `--out`; redacted form present |
| 7 | pass | SHA-256 tree and size+mtime snapshot before/after default scan identical |
| 8 | pass | fixture without `supabase/migrations` -> `Not verified - supabase-rls: no supabase/migrations directory`, no clean RLS line |
| 9 | pass | `createFinding` and both renderers throw for empty/absolute/`./`/`../`/backslash file and line 0/-1/1.5 |
| 10 | pass | exactly one `Bun.spawn` in `src/git.ts` with the fixed argv, `timeout: 2000`, no `shell: true`; no other spawn/exec API in `src/` |
| 11 | pass | `--fix`/`--patch` -> `unknown option: --fix`/`--patch`, exit 2, no report |
| 12 | pass | `--help` lists all plan flags and no `--fix`/`--patch`, exit 0; `--version` -> `0.1.0`, exit 0 |
| 13 | pass | missing path, regular file and symlink-to-file -> `target must be a directory: <path>`, exit 2 |
| 14 | pass | `--out` directory, missing parent, 0555 parent and 0444 existing file -> `cannot write report: <path>`, exit 2, old file untouched |
| 15 | pass | `test/fixtures/clean` -> `## Findings\nNo findings` plus `Not verified` for RLS, exit 0 |
| 16 | pass | `/tmp/opencode/mvpdoct/p_secrets`: OpenAI, Anthropic, AWS id and secret, GitHub classic+PAT, Stripe, Google, private key, `service_role` JWT all reported; anon JWT and six placeholders not reported |
| 17 | **fail** | final-state probes for create/disable/re-enable/drop/drop-recreate/quoted/schema/`only` all correct, but block-commented SQL and `alter table if exists` are wrong; see F1 and F2 |
| 18 | pass | RLS `Not verified` with the exact reason, no RLS finding, on every fixture without the directory |
| 19 | **fail** | inline App Router, Pages API, SvelteKit, Hono/Express path and all GET/POST/PUT/PATCH/DELETE + all six operations detected, but `export const POST = handler` and `export { handler as GET }` missed; see F3 |
| 20 | pass | `test/fixtures/privileged`: guarded session -> no finding; ignored `getUser()` -> `auth call result is not checked`; no auth call -> `no recognizable auth check; verify middleware` |
| 21 | pass | `test/fixtures/privileged/lib/supabase/admin.ts` emits no finding itself; findings exist only inside route handlers |
| 22 | pass | `r_queries`: `.limit(20)` no finding, un-limited Supabase select -> `supabase-select-without-limit` at the `.from` line |
| 23 | pass | `r_queries`: `take: 20` no finding, `findMany` without take -> `prisma-find-many-without-take` at the `findMany` line |
| 24 | pass | `r_queries`: `db.select().from(posts).limit(20)` no finding, without `.limit` -> `drizzle-select-without-limit` at `.from` |
| 25 | pass | `r_queries`: query inside `for` -> one `query-in-loop`; in-memory `push` loop -> no finding; `.forEach(async)`/`.map(async)` covered by the fixture suite |
| 26 | pass | `r_bil`: `ignoreBuildErrors: false`/`ignoreDuringBuilds: false` -> no finding; true flags proven by `test/fixtures/build-errors` in the suite |
| 27 | pass | `r_bil`: `build: "next build"` -> no finding; `|| true` scripts proven by `test/fixtures/build-errors` in the suite |
| 28 | pass | `r_bil`: `schema.safeParse(await request.json())` suppresses; `idSchema.parse(params.id)` leaves the body finding |
| 29 | pass* | `p_llm`: inline chat missing both controls -> `chat-completions-without-limits`; cap-only -> timeout finding; timeout-only -> cap finding; bounded -> none; opaque `body`/`options` silently suppresses (F5) |
| 30 | pass | `p_llm`: responses missing cap/timeout and messages without `max_tokens` reported; `max_output_tokens: 200` + `timeout` and `max_tokens` suppress |
| 31 | **fail** | same-file `rateLimit` and a relative imported `rateLimit` suppress `no-rate-limit`; `import { rateLimit } from "@/lib/limiter"` still reports; see F4 |
| 32 | pass | `--json`: no `0x1b` byte; key order `schemaVersion,tool,summary,findings,skippedChecks,ignoredFindings,generatedAt,target,scanNotes` |
| 33 | pass | `--fail-on high` on a critical finding -> exit 1 after the report |
| 34 | pass | `--fail-on high` on `test/fixtures/queries` (medium only) -> exit 0 |
| 35 | pass | ignore `scripts/**` -> `summary.ignored: 1`, finding moved with reason; ignore `lib/**` -> `ignored: 0`, finding kept |
| 36 | pass | empty and missing reason -> `ignore reason required: unbounded-reads scripts/**`, exit 2, no scan |
| 37 | pass | unknown key and unknown check in `disable`/`severity`/`ignore` -> `unknown config key: ...` / `unknown check: ...`, exit 2 |
| 38 | pass | disable `n-plus-one` -> `Disabled by config` line, absent from `Not verified`, finding gone |
| 39 | pass | `--config missing.json` -> `config not found: missing.json`, exit 2 |
| 40 | pass | `bun test`: 299 pass, 0 fail, 1765 expect calls, 22 files, exit 0 |
| 41 | pass | `bun run typecheck`: `typecheck: no diagnostics (43 files)`, exit 0, no `tsc` shebang |
| 42 | pass | no `engines.node`; no `node:*` import in `src/`; `bun run bin/mvp-doctor .` runs on Bun 1.4.5 |
| 43 | pass | README claims match implementation: eight checks, zero network, one-time `bun install`, run form, exit codes, config, read-only and v0.1 limits |
| 44 | pass | `.github/workflows/ci.yml` uses `oven-sh/setup-bun`, `bun install --frozen-lockfile`, `bun run typecheck`, `bun test`; no `npm`/`npx`/`node` |
| 45 | pass | two `--json` runs differ only in `generatedAt`; two Markdown runs byte-identical |
| 46 | pass | `bun run bin/mvp-doctor .` -> `No findings`, exit 0, `ignored: 52`, fixture entry `intentional fake secrets` present |

## Findings

### F1 - major - RLS final state trusts block-commented SQL (criterion 17)

A migration whose `enable row level security` is inside a `/* ... */` comment is treated as enabled,
so the table is reported clean while RLS is actually off.

Reproduction:

    mkdir -p /tmp/opencode/mvpdoct/p_rls2/supabase/migrations
    printf 'create table public.block_commented_enable (id int);\n/* alter table public.block_commented_enable enable row level security; */\ncreate table public.real_enable_after (id int);\nalter table public.real_enable_after enable row level security;\n' > /tmp/opencode/mvpdoct/p_rls2/supabase/migrations/20240101000000_a.sql
    bun run bin/mvp-doctor /tmp/opencode/mvpdoct/p_rls2 --json

Real output: no findings at all. Expected: a `high` `rls-not-enabled` finding at the create line for
`public.block_commented_enable`; only `real_enable_after` may be clean. Suspect:
`src/checks/rls.ts:55` (`stripLineComments` removes only `--`; `tableEvents` uses it at line 118).

### F2 - minor - `alter table if exists ... enable` is a false positive (criterion 17)

The valid Postgres form with `if exists` is not matched, so a table that is correctly secured is
reported as unprotected.

Reproduction:

    printf 'create table public.ifexists_enable (id int);\nalter table if exists public.ifexists_enable enable row level security;\n' > /tmp/opencode/mvpdoct/p_rls/supabase/migrations/20240101000000_a.sql
    bun run bin/mvp-doctor /tmp/opencode/mvpdoct/p_rls --json

Real output: `rls-not-enabled` at the `create` line for `public.ifexists_enable`. Expected: no finding
for that table. Suspect: `src/checks/rls.ts:14` (`ENABLE_RLS` lacks `(?:if\s+exists\s+)?`).

### F3 - major - App Router handler aliases are invisible to `privileged-client` (criterion 19)

The route branch only accepts an inline function initializer. An exported alias of an unguarded
service-role handler is not scanned, so no finding is produced.

Reproduction (fixture in `/tmp/opencode/mvpdoct/p_priv`):

    // app/api/alias/route.ts
    import { supabaseAdmin } from "../../../lib/admin";
    const handler = async () => {
      const { data } = await supabaseAdmin.from("x").select("*");
      return Response.json(data);
    };
    export const POST = handler;

    bun run bin/mvp-doctor /tmp/opencode/mvpdoct/p_priv --json

Real output: no `privileged-client` finding for `app/api/alias/route.ts`; the inline arrow route in
the same fixture does produce `admin-route-no-auth`, and the unguarded Supabase call also produces
`supabase-select-without-limit`. Expected: `high` `privileged-client` `admin-route-no-auth` at the
`supabaseAdmin` line. `export { handler as GET }` is missed the same way (`app/api/alias/route2.ts` in
the same fixture). Suspect: `src/checks/privileged.ts:387` (`collectHandlers`) and its App Router
branch at line 396.

### F4 - minor - `@/` import alias hides a rate-limit marker (criterion 31)

`hasRateLimitMarker` follows only imports that `scan.ts` can resolve, and `resolveImport` ignores
non-relative specifiers. A Next.js-style `@/lib/limiter` import is therefore not followed.

Reproduction (fixture in `/tmp/opencode/mvpdoct/p_llm`; `lib/limiter.ts` contains `rateLimit`):

    // app/api/aliasmarker/route.ts
    import { limiter } from "@/lib/limiter";
    export async function POST() { ... }
    // app/api/relmarker/route.ts imports "../../../lib/limiter" instead

    bun run bin/mvp-doctor /tmp/opencode/mvpdoct/p_llm --json

Real output: `no-rate-limit` remains on `app/api/aliasmarker/route.ts:4`; the same marker imported by a
relative path on `app/api/relmarker/route.ts` suppresses it. Expected: no `no-rate-limit` finding on
either route. Suspect: `src/scan.ts:229` (`resolveImport`) reached through
`src/checks/llm-cost.ts:178` (`hasRateLimitMarker`).

### F5 - note - opaque LLM `body`/`options` suppress the control findings (criterion 29 context)

`client.chat.completions.create(body, options)` with `body`/`options` function parameters produces no
finding, because `controlState` returns `"unknown"` and the caller only reports `"absent"`. A builder
that wraps the call in a helper gets no cap/timeout diagnosis, although the plan says findings say
`likely` where context is missing. Reproduced in `/tmp/opencode/mvpdoct/p_llm/src/calls.ts:3`.
Suspect: `src/checks/llm-cost.ts:72`. Not counted as a blocker because the criterion can be read as
"only what is visible in the literal body".

### F6 - note - a symlink to a directory is skipped but not counted (criterion 4 / build contract)

In `/tmp/opencode/mvpdoct/p_excl`, a symlink to an outside directory (`outside-dir`) is neither
followed nor listed, and `scanNotes.skippedPaths` is 9 while 10 paths were skipped. The plain
symlink-to-file and all excluded directories are counted. Suspect: `src/scan.ts:151-153` adds a
symlinked directory to `directories` instead of `symlinks`.

## Must never

| Row | Mechanism proved or gap |
| --- | --- |
| A network request at runtime | Proved: `src/` has no network module, `fetch(`, `Bun.connect` or `WebSocket`; suite canary fails on each forbidden shape |
| A full secret in any output | Proved: planted literal absent from stdout, stderr, JSON and `--out`; redacted form present |
| A scan changing the target | Proved: tree SHA-256 and size+mtime identical; `git ls-files` left `.git/index` size/mtime unchanged |
| Generating or applying a code fix | Proved: `--fix`/`--patch` exit 2; no fix/patch module; findings carry remediation text only |
| A skipped check presented as clean | Proved: missing `supabase/migrations` -> `Not verified`, never a clean RLS line |
| A finding without a location | Proved: factory and both renderers reject empty/absolute/escaping file and line < 1 |
| Executing target code, installing dependencies, or following a symlink outside the root | Proved for execution: one fixed `git ls-files` spawn; symlinks are not followed. Gap F6 only affects the skipped-path count |
| Reading `node_modules`, `.git`, build output or a file above 1 MiB | Proved: planted secrets there are not reported; large and binary files are skipped and counted |
| Claiming a tracked `.env` is fixed by `.gitignore` | Proved: tracked `.env` -> `critical tracked-env`, title says `.gitignore` does not untrack a file |

## External behavior

Probed in `/tmp/opencode/mvpdoct/envcases/c4` and `c2`: tracked `.env` -> `git ls-files` exit 0;
untracked `.env` in an initialized repository -> exit 1 (the CLI then emitted `env-not-ignored`); the
index size and mtime were unchanged across the command.

## Tests and typecheck

- `bun test`: `299 pass`, `0 fail`, `1765 expect() calls`, `Ran 299 tests across 22 files`, exit 0.
- `bun run typecheck`: `typecheck: no diagnostics (43 files)`, exit 0.
- Self-scan: `bun run bin/mvp-doctor .` -> exit 0, `No findings`, `ignored: 52`.

## Could not verify

- ANSI colour on a real TTY: probes redirected stdout; the `--no-color`/non-TTY path and the absence
  of ESC in JSON were verified, but interactive colour rendering was not.
- The 2-second `git` timeout branch was not forced; only the ENOENT (git absent) and not-a-repository
  (exit 128) branches were exercised.
- Windows and macOS path/shell behaviour (out of scope for v0.1 per the plan).
- The full text of all 22 test files was not reviewed line by line; the suite was executed and its
  canaries for criteria 5 and 10 were read.