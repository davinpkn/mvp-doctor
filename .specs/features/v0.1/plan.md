# MVP Doctor v0.1

**Approved**: 2026-12-07 - user: "aprovado"
**Settled mid-build:** typecheck excludes `test/fixtures` because fixture sources are scan data, not program source; `package.json` is `"private": true` until a publish is approved; two review notes are accepted as v0.1 limitations - an opaque LLM `body`/`options` is not judged (F5) and a symlink to a directory is skipped but not counted in `Scan notes` (F6).
**Review:** CHANGES REQUESTED - 2 major (RLS trusted block-commented SQL; App Router handler aliases missed), 2 minor (`alter table if exists` unrecognized; `@/` import alias not followed) and 2 notes; 46 criteria probed, 42 pass, 4 fail - see `.specs/features/v0.1/review.md`.
**Fix pass:** the 4 findings fixed at `bae6ce2` with a regression test each and its negative control; the 2 notes accepted as limitations; `bun test` 303 pass, `bun run typecheck` no diagnostics.
**Break the plan:** round 1 - critical: 4 - RLS guidance warns and requires policies before enable; a tracked `.env` is detected with read-only `git ls-files`; an auth call only counts when its result is checked; privileged-client covers every HTTP method, mutation, alias and framework. High findings widened RLS to a final-state pass, select/loop/build/config/input/LLM shapes, Bun-only typecheck and local-run packaging; user-directed after the round: all code fixes removed - no `--fix`, no `--patch`, no patch module and no `fixes[]`; the scan is read-only and the only write is `--out`.

## Problem

AI-generated MVPs look finished on the demo path and fail on the first real user. The repository ships with provider keys in the source, Supabase tables without row-level security, a service-role client behind a route with no auth check, list queries with no limit, a query inside a loop, request bodies used without a schema, LLM calls with no output cap or rate limit, and a build that silences type and lint errors. The builder pays with a leaked bill, a data breach, a hung demo, or a launch that breaks under the first customer. This request gives no incident data; the evidence is the pattern the tool exists to catch.

The alternatives do not fit a builder with zero reais: cloud audit services need an account and send the code away, website scanners only see the deployed page, and a human security review costs more than the MVP. A developer can run one local command after a one-time install, get the blockers ranked by blast radius with `file:line`, and read the manual remediation for each one; the scan itself makes no network request, needs no account, costs nothing, and never edits the repository.

## Must never

| Must never | Mechanism | Criterion |
| --- | --- | --- |
| A network request at runtime | Every read and write goes through Bun file APIs; no network module is imported; `bun test` scans `src/` for network APIs and fails if one appears | 5 |
| A full secret in any output | `redact()` runs before a finding exists; Markdown, JSON and stderr are asserted against the original literal | 6 |
| A scan changing the target | The only write is `--out`; there is no fix or patch module; the default-scan test compares a SHA-256 tree hash before and after | 7 |
| Generating or applying a code fix | The CLI has no `--fix` or `--patch`; passing either prints an unknown option and exits 2; every finding is report-only with remediation text | 11, 12 |
| A skipped check presented as clean | Report has a `Not verified` section; a missing input produces that entry, never a clean line | 8, 18 |
| A finding without a location | The `Finding` type requires a relative file and a line >= 1; the renderer rejects an empty location | 9 |
| Executing target code, installing dependencies, or following a symlink outside the root | No spawn of target code or a package manager; the only subprocess is a fixed read-only `git ls-files`; the glob walk skips symlinks and a symlinked `.gitignore` is `Not verified` | 10, 3 |
| Reading `node_modules`, `.git`, build output or a file above 1 MiB | Built-in exclude list and a size check run before the file is read; a secret planted in an excluded directory is not reported | 4 |
| Claiming a tracked `.env` is fixed by `.gitignore` | The tracked check reports a critical `tracked-env` finding and its text says `.gitignore` does not untrack a file; a test tracks `.env` and asserts the warning | 3 |

## External behavior

| Behavior relied on | Verified by | Evidence |
| --- | --- | --- |
| `git --no-optional-locks -C <root> ls-files --error-unmatch -- .env` exits 0 when `.env` is tracked and 1 when it is not, and does not modify the index | sandbox | 2026-12-07: ran in `/tmp/opencode/git-probe`; a tracked `.env` returned 0, after `git rm --cached .env` it returned 1, and `.git/index` mtime and size were unchanged across `ls-files` |

No other third party is touched; the scan reads local files and the optional `--out` path.

## Shape

Reuses Bun's file, glob and crypto APIs, the TypeScript compiler API and one fixed read-only git command; there is no existing product code to duplicate. Each check is a pure function over `(relativePath, source, sourceFile)` and the fixture tests call the same functions the CLI calls, so every rule that changes an outcome runs in a layer the tests reach.

1. Bun.argv -> `cli` (new, door 1) - parse flags, load `.mvp-doctor.json`, resolve and validate the target root.
2. cli -> `scan` (new) - walk with `Bun.Glob`, apply built-in and config excludes, skip symlinks, binaries, files above 1 MiB and unreadable files, read UTF-8 text, and check `.env` tracking with the fixed read-only git command.
3. scan -> `checks` (new) - run the eight checks; text checks use line offsets, TypeScript and JavaScript checks use the AST; return findings, skipped checks and scan notes.
4. checks -> `report` (new) - sort by severity, file and line; render Markdown or JSON with remediation text; write stdout or the `--out` file (door 2).

```mermaid
sequenceDiagram
    participant CLI as cli
    participant SCAN as scan
    participant CHECKS as checks
    participant REPORT as report
    CLI->>SCAN: 1. root + config
    SCAN->>CHECKS: 2. files + text + AST + git state
    CHECKS->>REPORT: 3. findings + skipped + ignored
    REPORT-->>CLI: 4. Markdown or JSON
```

**Changes underneath**

| Front | What changes |
| --- | --- |
| domain | none - new tool; no existing meaning changes |
| stored data | none - the scan is read-only; only `--out` writes a file |
| readers | none - no existing screen or job reads this |
| shared code | none - nothing existing changes |

Data: none - findings live in memory for one run; the optional `--out` path is the only write.

States: none - the scan is one pass; the target is never written and nothing persists between runs.

## Surface

None - the CLI is the only consumed surface and no server or API is exposed. Signature: `mvp-doctor [path] [--out FILE] [--json] [--fail-on LEVEL] [--config FILE] [--no-color] [--help] [--version]`. `--fail-on` defaults to `never`; flags, output and exit codes are fixed in Criteria S1 and S5.

## Landing

| One-way door | Literal shape | Alternative rejected |
| --- | --- | --- |
| Package and binary name | npm package `mvp-doctor`, binary `mvp-doctor`, version `0.1.0` | `mvp-surgeon` promises surgery, not diagnosis; `punchlist` is taken; `mvp-audit` is generic |
| JSON report contract | `{"schemaVersion":1,"tool":{"name":"mvp-doctor","version":"0.1.0"},"summary":{},"findings":[],"skippedChecks":[],"ignoredFindings":[]}` | unversioned JSON breaks every CI consumer on the first field change |
| Config contract | `.mvp-doctor.json` with `exclude`, `disable`, `severity` and `ignore[]` where every ignore needs a `reason`; unknown keys exit 2 | flags-only config cannot be committed, reviewed and reused in CI |
| Exit codes | `0` scan completed, `1` findings at or above `--fail-on`, `2` usage, scan or config error | `1` for any finding breaks the default report-only use and makes a clean report look like a crash |

- Nothing else in this change is hard to reverse.

## Criteria

### S1: One command reports hardcoded secrets and tracked env files in a Markdown diagnosis (P1)

The thinnest path a developer can walk end to end: run the CLI on a repository, see a ranked finding with `file:line` and a redacted secret, and get exit code 0.

**Acceptance Criteria**

1. WHEN `mvp-doctor test/fixtures/secrets` runs THEN the system SHALL print a Markdown report containing a `critical` finding with `check: secrets`, `file: src/config.ts`, `line: 3`, and evidence `sk-…<redacted>`, and SHALL exit `0`.
2. WHEN the same command adds `--out report.md` THEN the system SHALL write the same Markdown to `report.md`, print `Report written to report.md` to stderr, print nothing to stdout, and exit `0`.
3. WHEN the target root contains `.env` THEN the system SHALL resolve its ignore and tracking state before reporting:
   - untracked and matched by `.gitignore` → no finding
   - untracked and not matched → `high` at `.env:1` with remediation `append .env to .gitignore`
   - tracked by git, even when matched → `critical` `tracked-env` at `.env:1` with remediation `rotate the key and git rm --cached .env`
   - git unavailable or target not a repository → `git tracked status` under `Not verified`
   - `.gitignore` is a symlink → `Not verified: .gitignore is a symlink` and the system SHALL NOT read it
4. WHEN a secret exists only under `node_modules/`, `.git/`, `dist/`, or behind a symlink to outside the root THEN the system SHALL NOT report it and SHALL include the skipped-path count in `Scan notes`.
5. WHILE the scan runs THEN the system SHALL make no network request; `bun test` SHALL fail if `src/` imports `node:http`, `node:https`, `node:net`, `node:tls`, `node:dns`, or calls `fetch(`, `Bun.connect`, or `new WebSocket`.
6. WHEN a finding contains a secret THEN the Markdown, JSON and stderr output SHALL contain only the redacted form, and a test SHALL assert the original literal is absent from all three outputs.
7. WHEN a scan runs without `--out` THEN every file under the target SHALL remain byte-identical; a test SHALL compare a SHA-256 tree hash before and after.
8. WHEN a check cannot run because its required input is absent THEN the system SHALL list the check under `Not verified` with the reason and SHALL NOT print a clean result for that check.
9. WHEN a finding is constructed THEN the system SHALL require a relative `file` path and a `line` integer >= 1; a test SHALL assert every rendered finding has both.
10. WHEN the scan runs THEN the system SHALL not spawn target code, install dependencies, or follow a symlink outside the root; the only subprocess SHALL be `git --no-optional-locks -C <root> ls-files --error-unmatch -- .env` with a 2 second timeout and no shell.
11. WHEN `--fix` or `--patch` is passed THEN the system SHALL print `unknown option: --fix` or `unknown option: --patch` to stderr and exit `2`, without scanning.
12. WHEN `mvp-doctor --help` runs THEN the system SHALL print usage with every flag in this plan, SHALL NOT list `--fix` or `--patch`, and SHALL exit `0`; WHEN `--version` runs THEN it SHALL print `0.1.0` and exit `0`.
13. WHEN the target path does not exist or is a regular file THEN the system SHALL print `target must be a directory: <path>` to stderr and exit `2`.
14. WHEN `--out` names a directory or an unwritable path THEN the system SHALL print `cannot write report: <path>` to stderr and exit `2`, leaving the target unchanged.
15. WHEN the scan completes on a fixture with no findings THEN the system SHALL print `No findings` and the `Not verified` section for any skipped check, and SHALL exit `0`.
16. WHEN the secret check runs THEN it SHALL detect OpenAI, Anthropic, Supabase `service_role` JWT, AWS, GitHub, Stripe, Google and private-key patterns; a client-exposed `service_role` JWT SHALL be `critical`; an anon Supabase JWT SHALL NOT be reported; placeholder values containing `your-`, `example`, `test`, `fake`, `dummy` or `<...>` SHALL NOT be reported.

### S2: The diagnosis covers Supabase RLS and every service-role route without a real guard (P1)

The secret path widens to the failures that expose or delete other people's rows, including the ones a later migration already fixed.

**Acceptance Criteria**

17. WHEN migrations under `supabase/migrations` are read in filename order THEN the system SHALL report only the final state of each table, and the remediation text SHALL say `add a policy for each operation the app uses, then enable RLS` before showing the enable statement:
   - create without enable → `high` at the create line
   - disable not re-enabled → `high` at the last disable line
   - enable after disable → no finding
   - drop without re-create → no finding
   - drop and re-create without enable → `high` at the re-create line
18. WHEN the target has no `supabase/migrations` directory THEN the system SHALL list `supabase-rls` under `Not verified` with reason `no supabase/migrations directory` and SHALL NOT emit an RLS finding.
19. WHEN a route handler uses a service-role Supabase client without an auth guard THEN the system SHALL report a `high` finding with `check: privileged-client`, `confidence: likely`, and text `no recognizable auth check; verify middleware`; detection SHALL cover GET, POST, PUT, PATCH and DELETE, `.select`, `.insert`, `.update`, `.delete`, `.upsert` and `.rpc`, clients named `supabaseAdmin`, `admin` or `serviceRole`, clients created with `SUPABASE_SERVICE_ROLE_KEY`, and Next.js App Router, Pages API, Hono, Express, SvelteKit and Bun.serve handlers.
20. WHEN a handler calls `getUser()`, `getServerSession()` or `auth()` and checks the returned user or session in a guard before the service-role call THEN the system SHALL NOT report `privileged-client`; WHEN the result is ignored, the guard is after the service-role call, or only the call is present THEN the system SHALL report `high` with `confidence: likely` and text `auth call result is not checked`.
21. WHEN a service-role client is created in `lib/supabase/admin.ts` and no route handler imports it THEN the system SHALL NOT report `privileged-client`.

### S3: The diagnosis covers unbounded reads and N+1 queries (P1)

The query layer is where the demo is fast and the first real dataset is not.

**Acceptance Criteria**

22. WHEN a Supabase read chain `.from(...).select(...)` has no `.limit(`, `.range(`, `.single(` or `.maybeSingle(` THEN the system SHALL report a `medium` finding with `check: unbounded-reads` at the `.from` line for `.select('*')`, `.select('id, email')` and `.select()`; WHEN the chain includes `.limit(20)` THEN the system SHALL NOT report it.
23. WHEN `prisma.post.findMany({ where: { published: true } })` has no `take` THEN the system SHALL report a `medium` finding with `check: unbounded-reads` at the `findMany` line; WHEN `take: 20` is present THEN the system SHALL NOT report it.
24. WHEN `db.select().from(posts)` has no `.limit(` THEN the system SHALL report a `medium` finding with `check: unbounded-reads` at the `.from` line.
25. WHEN a database call from Prisma, Supabase, Drizzle or Knex appears inside `for`, `for...of`, `while`, `.forEach(async ...)` or `.map(async ...)` THEN the system SHALL report a `medium` finding with `check: n-plus-one` at the loop or callback line; WHEN the loop body contains only in-memory work THEN the system SHALL NOT report it.

### S4: The diagnosis covers build errors, body validation and LLM cost shapes (P1)

The launch blockers that only appear under real input, real users and a real bill.

**Acceptance Criteria**

26. WHEN any `next.config.js`, `.mjs`, `.cjs`, `.ts`, `.mts` or `.cts` contains `typescript: { ignoreBuildErrors: true }` or `eslint: { ignoreDuringBuilds: true }` THEN the system SHALL report a `high` finding with `check: build-ignores-errors` at that line and remediation text `removing this flag may expose existing build errors and block the next deploy`.
27. WHEN a `build`, `typecheck` or `lint` script in `package.json` ends with `|| true` THEN the system SHALL report a `high` finding with `check: build-ignores-errors` at the script line and the same remediation text.
28. WHEN a handler reads a body with `request.json()`, `req.body` or `request.formData()` and no validation call in the handler receives that body THEN the system SHALL report a `medium` finding with `check: input-validation`, `confidence: likely`, at the read; validating only `params.id` SHALL NOT suppress it; `schema.safeParse(await request.json())` or `const body = await request.json(); schema.safeParse(body)` SHALL suppress it; POST, PUT and PATCH SHALL be covered.
29. WHEN `client.chat.completions.create(body, options)` has no `max_tokens` or `max_completion_tokens` in `body` and no `timeout` or `signal` in `options` THEN the system SHALL report a `medium` finding with `check: llm-cost` naming both missing controls; WHEN `max_completion_tokens: 500` is in `body` and `timeout: 10_000` is in `options` THEN the system SHALL NOT report the missing controls.
30. WHEN `client.responses.create` has no `max_output_tokens` or no `timeout`, or `client.messages.create` has no `max_tokens` THEN the system SHALL report a `medium` finding with `check: llm-cost` naming the missing control.
31. WHEN a public route makes an LLM call and neither the file nor an imported module contains a rate-limit marker (`rateLimit`, `ratelimit`, `upstash`, `express-rate-limit`, `hono-rate-limiter`) THEN the system SHALL report a `medium` finding with `check: llm-cost`, `confidence: likely`, and text `no rate limit found; verify deployment`.

### S5: CI can consume JSON, fail on severity and ignore accepted findings (P2)

The report becomes a contract: stable JSON, an explicit failure threshold, and a reviewed ignore file.

**Acceptance Criteria**

32. WHEN `--json` runs THEN the system SHALL print one JSON object with `schemaVersion: 1`, `tool.name: "mvp-doctor"`, `summary`, `findings`, `skippedChecks` and `ignoredFindings`, and no ANSI escape.
33. WHEN `--fail-on high` runs on a fixture with a `critical` finding THEN the system SHALL exit `1` after printing the report.
34. WHEN `--fail-on high` runs on a fixture with only `medium` findings THEN the system SHALL exit `0`.
35. WHEN `.mvp-doctor.json` contains `{"ignore":[{"check":"unbounded-reads","path":"scripts/**","reason":"admin script"}]}` THEN the system SHALL remove matching findings from `findings`, list them in `ignoredFindings` with the reason, and report `ignored: 1` in `summary`.
36. WHEN an ignore entry has an empty or missing `reason` THEN the system SHALL print `ignore reason required: <check> <path>` to stderr and exit `2` without scanning.
37. WHEN `.mvp-doctor.json` contains an unknown key or an unknown check id THEN the system SHALL print `unknown config key: <key>` or `unknown check: <id>` to stderr and exit `2`.
38. WHEN `.mvp-doctor.json` disables `n-plus-one` THEN the system SHALL list `n-plus-one` under `Disabled by config`, SHALL NOT list it under `Not verified`, and SHALL NOT report its findings.
39. WHEN `--config missing.json` is passed THEN the system SHALL print `config not found: missing.json` to stderr and exit `2`.

### S6: The tool ships as a local Bun package with docs, CI and a deterministic suite (P3)

A public repository someone can clone, install once and run without Node.

**Acceptance Criteria**

40. WHEN `bun test` runs THEN the system SHALL execute every fixture-based test and exit `0` with zero failures.
41. WHEN `bun run typecheck` runs THEN the system SHALL execute the TypeScript compiler API through Bun, not the `tsc` shebang, and exit `0` with no diagnostics.
42. WHEN `bun run bin/mvp-doctor .` runs THEN the binary SHALL run on Bun 1.2 or newer without Node installed; `package.json` SHALL have no `engines.node`, and `src/` SHALL not import any `node:*` module.
43. WHEN the README is read THEN it SHALL state the eight checks, the zero-network scan guarantee, that `bun install` is a one-time network step, install and local-run usage, exit codes, config schema, that the scan is read-only and never edits the repository or emits code changes, and the v0.1 limitations.
44. WHEN CI runs on push or pull request THEN the GitHub Actions workflow SHALL run `bun install --frozen-lockfile`, `bun run typecheck` and `bun test` with `oven-sh/setup-bun`, and SHALL not run `npm`, `npx` or `node`.
45. WHEN the fixture suite runs twice THEN the system SHALL produce the same finding order and finding IDs on both runs, ignoring only the `generatedAt` field.
46. WHEN `mvp-doctor .` runs on its own repository THEN the checked-in `.mvp-doctor.json` SHALL ignore `test/fixtures/**` with reason `intentional fake secrets`, and the scan SHALL exit `0` with no secret finding from those fixtures.

## Out of scope

| Excluded | Why |
| --- | --- |
| Go, Python, Ruby, PHP and Java audits | v0.1 targets TypeScript and JavaScript only; user said "ts por enquanto" |
| Full taint or data-flow analysis | v0.1 uses syntax and line heuristics; findings say `likely` where context is missing |
| Remote scanning, GitHub App and PR comments | offline, local and zero-cost; no account or network |
| LLM-based review or paid API | zero-cost and no network at runtime |
| Any automatic code fix, patch generation or edit of the target | the tool is read-only; it reports findings and manual remediation only, never generates or applies code changes |
| RLS policy generation | the report names the policy step; it cannot infer the app's operations and roles |
| Dependency CVE audit or an `npm audit` replacement | needs a network feed and a separate advisory database |
| Secret rotation or revocation | the tool never calls a provider |
| Git history rewrite | removing a key from history is a separate, destructive operation |
| Watch mode, daemon or dashboard | the one-shot CLI is the v0.1 surface |
| npm publish, `bunx` from the registry and GitHub push | separate approval; this plan builds and documents a local repo only |
| Windows-specific path and shell behavior | tested on Linux, macOS and WSL with Bun 1.2+ |
| `.gitignore` semantics beyond root `.env` detection | built-in excludes and config `exclude` cover v0.1 |
| Monorepo workspace graph | the scan is directory-based; nested projects are scanned as files |

## Assumptions

| Assumption | Chosen default | Rationale | Confirmed? |
| --- | --- | --- | --- |
| Product name | `mvp-doctor`, binary `mvp-doctor` | The tool diagnoses; `mvp-surgeon` promised surgery; user delegated with "faça tudo agora" | y |
| Repository path | `/home/davinpkn/Documents/Default Project/mvp-doctor` | User said "nao fica em home/dev"; the current workspace is outside `~/dev` | y |
| Runtime | Bun 1.2 or newer, no Node runtime and no `node:*` import in `src/` | User said "typescript apenas bun, sem node"; Bun 1.4.5 is installed | y |
| AST dependency | `typescript@5.9.3` as a runtime dependency | Need a real parser; Bun's built-in `typescript` shim exposes only the version, while the local package resolves correctly | y |
| Typecheck | A Bun script calls the TypeScript compiler API; no `tsc` binary | The `tsc` bin uses `#!/usr/bin/env node`, which would need Node on a Bun-only machine | y |
| Report language | English | Portfolio and freelance reach; prior default not objected | y |
| Severity mapping | critical for client-exposed service keys and tracked env, high for RLS, auth and build, medium for queries, N+1, validation and LLM | Mirrors blast radius; user delegated with "faça tudo agora" | y |
| `--fail-on` default | `never` | Report-only by default; CI opts in | y |
| File limits | skip files above 1 MiB, binary files, symlinks, `node_modules`, `.git`, `dist`, `build`, `.next` and `coverage` | Keep the scan fast and the false positives low | y |
| `.env` scope | root `.env` variants only; nested env files are out of scope | v0.1 simplicity; documented in the README | y |
| Tracked env check | a fixed read-only `git ls-files` with a 2 second timeout; git absent means `Not verified` | `.gitignore` does not affect a tracked file; the check must not lie | y |
| Scan semantics | read-only: no code fixes and no patches; every finding carries remediation text; the only write is `--out` | User said "no code fixes, completely strip out it" | y |
| RLS guidance | every RLS finding requires a policy warning before the enable statement | A bare enable locks out anon and authenticated users | y |
| Local run | `bun run bin/mvp-doctor`; `bunx` only after a future publish | The package is not published, so `bunx mvp-doctor` would 404 or fetch a stranger's package | y |
| License | MIT | Portfolio standard; user delegated with "faça tudo agora" | y |
| CI | GitHub Actions with `oven-sh/setup-bun` | Public repo and zero-cost minutes; user delegated | y |
| Push and publish | No push and no npm publish without explicit approval | Prior constraint; the plan builds a local repo only | y |

**Open questions:** none - all resolved or logged above.

## Answers

- Q1 Name (MVP Doctor recommended): "camos dar nomes melhores" and "faça tudo agora" - Assumptions (Product name), AD-001, Differences from the source.
- Q2 Checks: "faça todos do dica para depois, faça tudo agora" - criteria 17-31, AD-004.
- Q3 Report and CLI: "faça tudo agora" - criteria 1-16 and 32-39, AD-007.
- Q4 What must never happen: "faça tudo agora" - Must never rows, criteria 4-12.
- Q5 Repository path: "nao fica em home/dev" - Assumptions (Repository path), AD-006.
- Q6 Stack: "typescript apenas bun, sem node" - Assumptions (Runtime), AD-002, criterion 42.
- Q7 Deferred items: "faça todos do dica para depois, faça tudo agora" - criteria 22-31 and 32-39, AD-004.
- Q8 No code fixes: "no code fixes, completely strip out it" - Assumptions (Scan semantics), AD-016, criteria 7, 11 and 32.
- Q9 RLS guidance after the break round: "faça tudo agora" - Assumptions (RLS guidance), AD-015, criterion 17.
- Q10 Tracked env detection after the break round: "faça tudo agora" - Assumptions (Tracked env check), AD-012, criterion 3.

## Differences from the source

| Source shows | Product shows | Confirmed |
| --- | --- | --- |
| `mvp-surgeon` | `mvp-doctor` (MVP Doctor) | y - AD-001 |

## Sources

- Original user brief (2026-12-07 UTC): "mvp-surgeon — CLI de auditoria para MVPs gerados por IA (Lovable, Bolt, Cursor): lê o repositório, aponta auth frouxa, queries ruins e deploys frágeis." - binding - the product problem; the name changes per AD-001.
- Follow-up answers (2026-12-07 UTC): "camos dar nomes melhores. e sim concordo / ts por enquanto" and "nao fica em home/dev / typescript apenas bun, sem node / faça todos do dica para depois, faça tudo agora" - binding - name delegation, path, Bun-only runtime and scope.
- Scope change (2026-12-07 UTC): "no code fixes, completely strip out it" - binding - no `--fix`, no `--patch`, no patch generation; the scan is read-only.
- The global agent rules (`agent-rules.md`, `agent-mcp.md`) - operating constraints - no network, no secret printing and no git identity override.
- No capture, frame or existing screen binds this plan; the product is new.