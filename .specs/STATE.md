# Project state

## Decisions

| ID | Decision | Rationale | Status | Date |
| --- | --- | --- | --- | --- |
| AD-001 | Product is MVP Doctor; npm package and binary are `mvp-doctor` | The tool diagnoses; it does not operate. `mvp-surgeon` promised surgery, `mvp-audit` and `mvp-triage` were weaker. User delegated with "faça tudo agora". | active | 2026-12-06 |
| AD-002 | Runtime, package manager, test runner and bundler are Bun 1.2+; the CLI never requires Node | User: "typescript apenas bun, sem node". Bun 1.4.5 is installed. | active | 2026-12-06 |
| AD-003 | v0.1 is offline and zero-cost: no network, no LLM, no paid API at runtime | User has zero budget and needs the tool to run with no account or key. | active | 2026-12-06 |
| AD-004 | v0.1 includes the five original checks plus N+1, input validation, LLM cost/rate limit, JSON, fail-on, config/ignore and safe patch generation | User: "faça todos do dica para depois, faça tudo agora". | active; fix part superseded by AD-016 | 2026-12-06 |
| AD-005 | Auto-fix is opt-in; only the `.gitignore` env patch and the build-ignore patch are generated | RLS, query, auth, secret and LLM fixes need product decisions; a wrong fix can lock users out or corrupt data. | superseded by AD-016 | 2026-12-06 |
| AD-006 | Repo lives at `/home/davinpkn/Documents/Default Project/mvp-doctor`; no push or npm publish without explicit approval | User: "nao fica em home/dev". Local work first. | active | 2026-12-06 |
| AD-007 | Report is Markdown by default and JSON with `--json`; exit codes 0/1/2; no score | A diagnosis must be readable by a client and consumable by CI; a score hides the blocker. | active | 2026-12-06 |
| AD-008 | v0.1 targets TypeScript/JavaScript projects only | User: "ts por enquanto". | active | 2026-12-06 |
| AD-009 | English report and README; MIT license | Portfolio and freelance reach; prior default accepted. | active | 2026-12-06 |
| AD-010 | `--fix` writes only inside the target root; `--out` may write anywhere the user names | Superseded: `--fix` no longer exists. | superseded by AD-016 | 2026-12-06 |
| AD-011 | `--fix` generates unified diffs; `--patch` prints only the diff; neither writes the target; the only write is `--out` | Break round: applying fixes can untrack a live `.env`, follow a symlink, truncate a config or block a deploy; a patch is reviewed before it lands. | superseded by AD-016 | 2026-12-07 |
| AD-012 | `.env` tracked status is checked with a fixed read-only `git ls-files`; git absent means `Not verified` | Break round: `.gitignore` does not affect a tracked file; telling the user it is fixed would be false. | active | 2026-12-07 |
| AD-013 | Typecheck runs the TypeScript compiler API through Bun, not the `tsc` shebang | Break round: the `tsc` bin uses `#!/usr/bin/env node`, so `bun run typecheck` would need Node. | active | 2026-12-07 |
| AD-014 | Local run is `bun run bin/mvp-doctor`; `bunx mvp-doctor` is documented only after publish | Break round: the package is not published, so `bunx` would 404 or fetch a stranger's package. | active | 2026-12-07 |
| AD-015 | RLS findings require a policy warning before the enable statement; the tool never emits a bare enable as the fix | Break round: enabling RLS without policies locks out anon and authenticated users. | active | 2026-12-07 |
| AD-016 | No code fixes: the tool is read-only; `--fix`, `--patch`, the patch module and `fixes[]` are removed; findings carry remediation text only; the only write is `--out` | User: "no code fixes, completely strip out it". | active | 2026-12-07 |
| AD-017 | Secret-shaped test fixtures are assembled at runtime, never stored as literals | GitHub push protection blocked the first push on a fake `sk_live_` string in the acceptance suite; the history was rewritten so no blob carries it. | active | 2026-12-07 |
| AD-018 | `mvp-doctor@0.1.1` is published on npm under the `daviziks` account; the README installs it with `bunx mvp-doctor` | User: "enable for me. use browse mcp and bitwarden extension". 0.1.0 published first, but its tarball URL stayed 404 in the CDN edge cache; 0.1.1 carries the published-install README. | active | 2026-12-07 |
| AD-019 | npm publishes use a granular access token in `~/.config/npm/npmrc`, selected with `NPM_CONFIG_USERCONFIG` | `~/.npmrc` is a read-only symlink into the Nix store; the token bypasses 2FA and expires on 2026-12-14, when a new token is needed. | active | 2026-12-07 |
| AD-020 | `mvp-doctor@0.1.0` is deprecated on npm with a pointer to `bunx mvp-doctor` | User: "deprecate it". 0.1.0 published with the pre-publish README and a stale CDN tarball URL; 0.1.1 is `latest`. | active | 2026-12-07 |