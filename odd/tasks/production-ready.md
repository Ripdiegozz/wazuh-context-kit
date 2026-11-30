# production-ready — make wazuh-ctx installable and solid

Objective: turn the working prototype into a tool other developers can install and rely on.
Branch: one branch per PR, each merged to `master` before the next (stacked-to-main, sequential).
Test runner: `bun test` + `bun run typecheck` + `bun run build` + Node smoke (`node dist/cli.js`).

## Specs

User request (L1): "arranca con todos secuencialmente dale go go govas abriendo pr y mergeando esto debe quedar production ready"
"todos" refers to the nine improvements proposed in this conversation (P0.1–P2.9).

- **S1 (P0.1) Two roots.** Data root (dataset + `sources.yml` + `decisions.yml` + `annotations.yml` + `.cache/`) resolves `--data-root` → `WAZUH_CTX_DATA_ROOT` → cwd if it holds `sources.yml` → the installed package directory (from `import.meta.url`). Workspace root is `process.cwd()`. `wazuh-ctx mcp` run from a consumer checkout must find the packaged `out/` and `sources.yml`, and write nothing into that checkout.
- **S2 (P0.2) No Bun at runtime.** `src/` runs on Node >= 22: `serve` uses `node:http`; `--indexer-skip-tls-verify` actually disables verification on Node. CI smoke-tests `serve` and `mcp` under Node, not only `--version`.
- **S3 (P0.3) Versioned dataset contract.** `matrix.json` carries a `schemaVersion`; it is validated with zod at load; an incompatible or malformed dataset is a typed refusal, not a crash.
- **S4 (P1.4) Thin CLI.** Pipelines move to an application layer that returns data; `cli.ts` parses args, calls the use case, renders, maps exit codes. The four copies of the load-sources → fetch block become one. `sync` honours `--frozen-time`.
- **S5 (P1.5) One error model.** A typed user error carries its exit code; one top-level handler; an invalid `decisions.yml` exits 2 with a message, not a stack trace; `serve` answers 400 to invalid bodies.
- **S6 (P1.6) Shared UI contract.** `ui/` imports the server contract types instead of hand-copying them.
- **S7 (P2.7) Multiple versions.** `sources.yml` `refs` is used: the default ref comes from it (no hardcoded `"5.0.0"` in `src/`), and `mcp`/`serve` pick the dataset matching the detected branch when available.
- **S8 (P2.8) FileSystem port.** `parse/` and `skills/load` read through an injected read-only filesystem interface.
- **S9 (P2.9) Packaging.** `serve` ships and serves the built UI; test fixtures are not imported by the production CLI path; `VERSION` comes from `package.json`.
- **S10 Consumer README.** A root `README.md` explains install, MCP setup, and commands for consumers.
- **S11 CRLF-safe skills parsing** (found during T4, not in the original nine). `skills-diff` and `sync` crash with `parseSkill: file must start with a '---' frontmatter block` when `SKILL.md` has CRLF line endings (git `core.autocrlf=true`, the Windows default). Parsing must accept CRLF and produce the same result as LF.

Constraint (CLAUDE.md): `wazuh/*` repositories stay read-only; every commit/PR goes to `Ripdiegozz/wazuh-context-kit`.

## Tasks

| ID | Specs | Route | Status | Commit / PR |
|---|---|---|---|---|
| T1 | S1 | inline | done | PR #86 (merged) |
| T2 | S2 | inline | done | PR #87 (merged) |
| T3 | S3 | inline | done | PR #88 |
| T4 | S4 | delegated (context backstop) | done | PR #89 |
| T5 | S5 | delegated (context backstop) | done | branch `feat/errors` |
| T6 | S6 | inline | pending | |
| T7 | S7 | inline | pending | |
| T8 | S8 | inline | pending | |
| T9 | S9 | inline | pending | |
| T10 | S10 | inline | pending | |
| T11 | S11 | inline | done | branch `fix/crlf-skills` |

Route evidence: every task edits `src/cli.ts` and depends on the previous one, so no unit is independent; no Writer trigger reason holds.

## Log

- L1 (2026-11-29) User: "arranca con todos secuencialmente dale go go govas abriendo pr y mergeando esto debe quedar production ready"
- L2 Baseline on `5f7b217`: `bun test` 525 pass · 8 skip · 0 fail; typecheck clean. RDD on (global).
- L3 Engram tools are not available in this runtime: mirror `odd/production-ready/tasks` is **pending**.
- L4 T1 decision: S1 rewritten from "default to package dir" to a precedence that keeps cwd-with-`sources.yml` first, because every build-time CLI test (and the maintainer's checkout) relies on cwd being the data root. Telemetry moved from `<cwd>/.cache` to `<data root>/.cache` so `mcp` never writes into a consumer's checkout; `serve` reads the same path.
- L5 T1 found and fixed a real defect: the SDK `StdioServerTransport` never listens for stdin `end` (`node_modules/@modelcontextprotocol/server/dist/stdio.mjs:52-53`), so `wazuh-ctx mcp` never exited when its client disconnected. `runMcp` now closes the transport on stdin EOF. RED: probe killed after 5 s (exit 143); GREEN: exit 0.
- L6 T1 evidence: `bun test` 535 pass · 4 skip · 1 fail — the fail is `crosscheck --indexer --format json`, which needs `openssl` (absent on this machine) and only runs when `.cache/` is warm; a test run that fell through to the package root warmed `.cache/` (read-only clones). Typecheck clean. `node dist/cli.js mcp` from an empty temp cwd: serves ref 5.0.0, exit 0 on stdin EOF, cwd left empty.
- L7 T1: RDD assessed `high` (process_boundary in `src/cli.ts`); user chose "Omitir esta vez" — declined, candidate-scoped. PR #86 merged by auto-merge after CI passed.
- L8 T2: `serve` rebuilt on `node:http` (`startServeServer` is now async; invalid JSON body → 400). New `src/indexer/node-transport.ts` maps `tls.rejectUnauthorized` onto `https.request`. `tsconfig.node.json` typechecks shipped code with Node types only (wired into `bun run typecheck`). `scripts/smoke.mjs` replaces the CI `--version` check: version, real MCP handshake + exit on stdin EOF, `serve` `/api/matrix`, all from an empty cwd.
- L9 T2 evidence: RED — smoke against the T1 build: `wazuh-ctx serve: could not bind port 0 — Bun is not defined`. GREEN — `smoke: OK`. TLS probe under Node with a PowerShell-generated self-signed cert: verify on → `DEPTH_ZERO_SELF_SIGNED_CERT`; skip → 200; old global `fetch` + `tls` key → still rejected (flag ignored). `bun test` 543 pass · 4 skip · 1 fail (known openssl one). Typecheck (both configs) clean.
- L10 T2: RDD `high` (process_boundary, shell_source ci.yml); user chose "Omitir esta vez" — declined. Risk item 5 (CI) verified by PR #87's own CI run (new Node smoke step green on ubuntu/Node 22). Merged.
- L11 T3: `schemaVersion: 1` added at the top of `matrix.json`, inside the hashed payload. `src/matrix/schema.ts` holds the zod contract + `validateMatrixVersion`/`validateMatrixJson`; loader order parse → version → hash → shape; new refusals `malformed`, `schema-incompatible`. Committed `out/5.0.0` migrated by a pure re-seal (no re-fetch): diff = the new key + the hash line in MATRIX.md. Pinned hashes moved; proven by stripping `schemaVersion` → old values (`ad5645…`, `4009de…`) reproduce exactly.
- L12 T3 evidence: RED 4 new dataset tests fail on base loader; GREEN `bun test` 551 pass · 4 skip · 1 fail (openssl). Typecheck clean. Node smoke OK on the migrated dataset.
- L13 T3: RDD `medium` after escalation item 1; user chose "Omitir esta vez" — declined. Independent verifier (item 1): 6/6 PASS, no blockers; confirmed base crashed with a stack trace on a non-JSON dataset, candidate exits 2 with one line. Advisory kept for T5: `serve` `getMatrix` answers 404 for every refusal. PR #88 opened with auto-merge.
- L14 T4 delegated to one bounded writer (context backstop, ~150k advisory). Result: `cli.ts` 1108 → 280 lines; `src/app/` (errors, context, roots, repos, matrix, crosscheck, skills, sync) and `src/cli/` (options, summary, servers); `sync` passes `--frozen-time`. Differential vs base: 19 cases, stdout/stderr/exit identical. `bun test` 560 pass · 4 skip · 1 fail (openssl); typecheck clean; smoke OK. Parent spot check: CLI + app suites 37 pass / 1 known fail; diff within allowed surfaces.
- L15 T4 writer findings: (a) real `skills-diff`/`sync` crash on CRLF `SKILL.md` on base and candidate alike → new S11/T11; (b) the local cached clone `.cache/wazuh-dashboard@5.0.0` shows deleted `__snapshots__/*.snap` (Windows long paths at checkout); local cache only, nothing upstream.
- L16 T4: RDD `high` (process_boundary); user chose "Omitir esta vez" — declined. PR #89 opened with auto-merge.
- L17 T5 delegated (context backstop). One top-level handler: AppError → its exit code; anything else → `wazuh-ctx: internal error: …`, exit 70, stack with `WAZUH_CTX_DEBUG=1`; process-level hooks route stray errors from `serve`/`mcp` through it. Invalid `decisions.yml` → exit 2, one line naming the file (was exit 1 + stack). `serve`: invalid-but-JSON body → 400; dataset refusals other than `absent` → 500 with the reason (resolves the T3 advisory). USAGE gains EXIT CODES + `WAZUH_CTX_DEBUG`. Test hook `WAZUH_CTX_TEST_INTERNAL_ERROR=1` (no natural trigger for a bug). RED 15 tests; GREEN `bun test` 576 pass · 4 skip · 1 fail (openssl); smoke OK; differential: only `--help`/USAGE and the two deliberately changed cases differ. Parent spot check: 65 pass, typecheck clean. Follow-ups recorded, not done: filesystem write errors under `--out` still exit 70 rather than 2; `getUnknowns` still 500 for `absent`.
- L18 T5: RDD `high`; user chose "Omitir esta vez" — declined. PR #90 opened with auto-merge.
- L19 T11: `parseSkill` normalises CRLF → LF on entry. RED 2 tests (CRLF ≡ LF; no line keeps `\r`); GREEN skills suite 106 pass; real `skills-diff --extract` on the warm CRLF cache now completes (7 of 10 repos, 6 skills) where it crashed before. `bun test` 578 pass · 4 skip · 1 fail (openssl); typecheck clean.
- Known environmental failure (all tasks): `src/cli.test.ts` › `crosscheck --indexer (crosscheck-live-indexer)` › `--format json with --indexer: stdout parses as JSON with no preprocessing, and nothing else` — `Executable not found in $PATH: "openssl"`.
