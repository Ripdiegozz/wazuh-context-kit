#!/usr/bin/env node
/**
 * wazuh-ctx — single binary for the whole kit (SPEC 1.1).
 *
 * The composition root and nothing more: parse the arguments into a typed
 * options object per command (`cli/options.ts`), call the use case
 * (`app/`), render its summary (`cli/summary.ts`), map the outcome to an exit
 * code. Exit codes: 0 ok, 1 a gate failed, 2 environment/fatal, 64 usage,
 * 70 internal error (a bug; see `reportFailure`).
 */

import { compareWithIndexer, generateCrosscheck } from "./app/crosscheck.ts";
import { TOOL, VERSION } from "./app/context.ts";
import type { AppDeps } from "./app/context.ts";
import { AppError } from "./app/errors.ts";
import { generateMatrix } from "./app/matrix.ts";
import { emitSkillsExtraction, generateSkillsDiff } from "./app/skills.ts";
import { syncStandards } from "./app/sync.ts";
import {
  checkOptions,
  crosscheckOptions,
  matrixOptions,
  mcpOptions,
  parseCliArgs,
  serveOptions,
  skillsDiffOptions,
  syncOptions,
} from "./cli/options.ts";
import type { CliValues } from "./cli/options.ts";
import { runMcp, runServe } from "./cli/servers.ts";
import {
  checkSummary,
  crosscheckSummary,
  extractionSummary,
  matrixSummary,
  skillsDiffSummary,
  syncSummary,
} from "./cli/summary.ts";
import { renderLiveComparisonJson, renderLiveComparisonText } from "./crosscheck/render-live.ts";
import { createFetchIo } from "./fetch/git-runner.ts";
import { createNodeTransport } from "./indexer/node-transport.ts";
import type { FetchLike } from "./indexer/types.ts";
import { DATA_ROOT_ENV, packageRoot, pathExists, resolveRoots } from "./paths.ts";
import type { Roots } from "./paths.ts";
import { checkStandards } from "./standards/apply.ts";

const USAGE = `wazuh-ctx ${VERSION}

  Generated, verifiable domain context for the Wazuh dashboard and indexer.

USAGE
  wazuh-ctx <command> [options]

COMMANDS
  matrix        Generate out/<ref>/matrix.json and MATRIX.md
  crosscheck    Declared indices vs indices the dashboard actually references
  skills-diff   Cross-repo diff of the shared .claude skills, classified and reported
                --extract also writes core/, overrides/<repo>/, conflicts/ (SPEC 2.1)
  sync          Materialise .claude/standards/ from the package (SPEC 2.3)
                --repo <name> --target <dir> are both required
  check         Verify .claude/standards/ against the package (SPEC 2.3)
                --target <dir> is required; reports not-applicable | in-sync | drifted
  serve         Local inspector UI (SPEC 1.5) — 127.0.0.1 only
  mcp           MCP server: docs | schema | runtime (stdio; SPEC Phase 3)

OPTIONS
  --ref <ref>           Branch to target (default: 5.0.0)
  --fixtures            Build from bundled fixtures; no clone, no network
  --refresh             Refresh cached checkouts in place instead of reusing them
  --strict              Exit non-zero when unknowns[] is non-empty
  --extract             skills-diff: also project core/, overrides/<repo>/, conflicts/
  --frozen-time <iso>   Pin meta.generatedAt for reproducible runs
  --out <dir>           Output directory (default: <data root>/out)
  --data-root <dir>     Where sources.yml, decisions.yml, .cache/ and out/ live
                        (default: cwd if it holds sources.yml, else the installed package)
  --repo <name>         sync: which repository's overrides to materialise
  --target <dir>        sync/check: the repository directory to write into / inspect
  --indexer <url>       crosscheck: also compare against a running indexer (read-only)
  --indexer-skip-tls-verify
                        crosscheck: accept a certificate that does not validate
  --format <text|json>  crosscheck: format of the --indexer comparison on stdout (default: text)
  --port <n>            serve: port to bind on 127.0.0.1 (default: 4590)
  --allow-ref-mismatch  mcp: serve schema even when the dataset ref does not
                        match the working tree's branch (refused by default)
  --no-telemetry        mcp: disable the local (plugin, field, resolved) sink entirely
  --runtime <url>       mcp: the optional runtime resource's live instance (read-only);
                        absent or unreachable degrades to "runtime unavailable" --
                        docs and schema are never affected
  -h, --help            Show this message
  -v, --version         Show version

EXIT CODES
  0     Success
  1     A gate failed (--strict unknowns, extract floor, sync anchor ambiguity, check drifted)
  2     Environment or input error (config missing or invalid, git missing,
        dataset refused, indexer unreachable)
  64    Usage error (unknown command or option, missing required flag)
  70    Internal error -- a bug in wazuh-ctx; rerun with WAZUH_CTX_DEBUG=1 and report it

ENVIRONMENT
  ${DATA_ROOT_ENV}   Same as --data-root (the flag wins)
  WAZUH_CTX_INDEXER_USERNAME, WAZUH_CTX_INDEXER_PASSWORD
                        crosscheck --indexer credentials. Never read from sources.yml.
  WAZUH_CTX_DEBUG=1     Print the stack trace of an internal error (exit 70)
`;

const EXIT_USAGE = 64;
/** EX_SOFTWARE (sysexits.h): an internal error, i.e. a bug. */
const EXIT_INTERNAL = 70;
const DEBUG_ENV = "WAZUH_CTX_DEBUG";
const TEST_INTERNAL_ERROR_ENV = "WAZUH_CTX_TEST_INTERNAL_ERROR";

/** The process clock: the ONE place a use case's "now" comes from. */
const clock = (): string => new Date().toISOString();

function printLines(lines: readonly string[], print: (line: string) => void = console.log): void {
  for (const line of lines) print(line);
}

async function runMatrix(values: CliValues, deps: AppDeps): Promise<number> {
  const options = matrixOptions(values, deps.roots);
  const result = await generateMatrix(options, deps);
  printLines(matrixSummary(result));

  const unknowns = result.matrix.unknowns.length;
  if (options.strict && unknowns > 0) {
    console.error(`\n--strict: ${unknowns} unresolved field(s).`);
    return 1;
  }
  return 0;
}

/** `crosscheck` — SPEC 1.8. See `app/crosscheck.ts`. */
async function runCrosscheck(values: CliValues, deps: AppDeps): Promise<number> {
  const options = crosscheckOptions(values, deps.roots);

  // The crosscheck reads plugin SOURCE, which the fixtures do not carry.
  // Accepting the flag and cloning anyway would make a documented no-network
  // mode quietly reach the network.
  if (options.fixtures) {
    throw new AppError(
      "--fixtures is not supported; it applies to `matrix` only.\n" +
        "The crosscheck scans plugin source, which the bundled fixtures do not contain.",
    );
  }

  const result = await generateCrosscheck(options, deps);

  const indexerUrl = options.indexerUrl;
  // `--format json` is a documented machine-readable STREAM (docs/live-
  // indexer.md: "get the comparison as a machine-readable stream"). That
  // promise means stdout carries the JSON document and nothing else, so
  // `--indexer ... --format json | jq` works on the real output. The human
  // summary below still has somewhere to go -- stderr -- it just cannot
  // share stdout with the JSON. Text mode (the default, and the case with no
  // `--indexer` at all) is unaffected: the summary stays on stdout, which is
  // the existing, read-by-humans behaviour.
  const jsonStdoutOnly = indexerUrl !== undefined && options.format === "json";
  printLines(crosscheckSummary(result), jsonStdoutOnly ? console.error : console.log);

  // The live comparison, strictly after `generateCrosscheck` wrote both
  // artifact files -- see `compareWithIndexer`'s docblock.
  if (indexerUrl !== undefined) {
    const username = process.env.WAZUH_CTX_INDEXER_USERNAME;
    const password = process.env.WAZUH_CTX_INDEXER_PASSWORD;
    // Never both guessed at: either both are present, or none are sent.
    const credentials = username !== undefined && password !== undefined ? { username, password } : undefined;

    // node:https, not global fetch: Node's fetch ignores the per-request
    // `tls` override, so --indexer-skip-tls-verify did nothing on Node.
    const transport: FetchLike = createNodeTransport();

    const live = await compareWithIndexer(
      result,
      { url: indexerUrl, credentials, skipTlsVerify: options.skipTlsVerify },
      { transport },
    );
    if (jsonStdoutOnly) {
      // Nothing else may touch stdout in this mode -- not even a leading
      // blank line -- or the stream stops being valid JSON.
      console.log(renderLiveComparisonJson(live));
    } else {
      console.log("");
      console.log(renderLiveComparisonText(live));
    }
  }

  return 0;
}

/**
 * `skills-diff` — SPEC 2.1. See `app/skills.ts`. A CONFLICT is still exit
 * `0` (SPEC 2.1.1 — the expected output of an analysis, not a failure).
 *
 * Deliberately no `--fixtures` support: the bundled fixtures carry no skills
 * content, and accepting the flag anyway would make a documented no-network
 * mode silently report zero skills — the exact "confident, plausible, wrong
 * zero" this change exists to close (see `matrix, crosscheck` for the sibling
 * decision on `--fixtures` scope).
 */
async function runSkillsDiff(values: CliValues, deps: AppDeps): Promise<number> {
  const options = skillsDiffOptions(values, deps.roots);

  if (options.fixtures) {
    throw new AppError(
      "--fixtures is not supported; it applies to `matrix` only.\n" +
        "The bundled fixtures carry no .claude/skills content.",
    );
  }

  const result = await generateSkillsDiff(options, deps);
  printLines(skillsDiffSummary(result));

  if (options.extract) {
    const extraction = await emitSkillsExtraction(result);
    printLines(extractionSummary(result, extraction));

    // SPEC 2.4's companion to reconstruction: byte-identical reconstruction
    // alone is trivially satisfiable (an empty core, every file whole as
    // its own override) and proves nothing about whether the split means
    // anything. This is a HARD gate, independent of reconstruction success.
    const { overall } = extraction.report;
    if (!overall.meetsFloor) {
      console.error(
        `wazuh-ctx skills-diff --extract: core share ${(overall.coreShare * 100).toFixed(1)}% is ` +
          `below the ${(overall.floor * 100).toFixed(0)}% floor required by SPEC 2.4.`,
      );
      return 1;
    }
  }

  // A conflict is the expected output of an analysis, not a failure (SPEC 2.1.1).
  return 0;
}

/**
 * `sync` — SPEC 2.3. See `app/sync.ts`. "Every skill blocked" is the tool
 * working as designed, not a failure; a fatal anchor ambiguity is an
 * `AppError` with exit 1, and that is the only condition that does.
 */
async function runSync(values: CliValues, deps: AppDeps): Promise<number> {
  const result = await syncStandards(syncOptions(values), deps);
  printLines(syncSummary(result));
  return 0;
}

/**
 * `check` — SPEC 2.3/2.4. Three states, never a boolean (design decision 3):
 * `not-applicable` and `in-sync` both exit `0`, `drifted` exits non-zero —
 * the ONLY place in this project that exit-code mapping is decided, kept
 * out of the pure `verifyStandards` on purpose.
 */
async function runCheck(values: CliValues): Promise<number> {
  const { target } = checkOptions(values);
  const result = await checkStandards(target, TOOL);
  printLines(checkSummary(target, result));
  return result.state === "drifted" ? 1 : 0;
}

async function dispatch(command: string, values: CliValues, roots: Roots): Promise<number> {
  const deps: AppDeps = { roots, io: createFetchIo(), clock };
  switch (command) {
    case "matrix":
      return runMatrix(values, deps);
    case "crosscheck":
      return runCrosscheck(values, deps);
    case "skills-diff":
      return runSkillsDiff(values, deps);
    case "sync":
      return runSync(values, deps);
    case "check":
      return runCheck(values);
    case "serve":
      return runServe(serveOptions(values, roots), roots, clock);
    case "mcp":
      return runMcp(mcpOptions(values, roots), roots, clock);
    default:
      console.error(`wazuh-ctx: unknown command '${command}'\n`);
      console.log(USAGE);
      return EXIT_USAGE;
  }
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const command = argv[0];

  if (!command || command === "-h" || command === "--help" || command === "help") {
    console.log(USAGE);
    return 0;
  }

  if (command === "-v" || command === "--version" || command === "version") {
    console.log(VERSION);
    return 0;
  }

  let parsed;
  try {
    parsed = parseCliArgs(argv.slice(1));
  } catch (error) {
    console.error(`wazuh-ctx: ${(error as Error).message}`);
    return EXIT_USAGE;
  }

  if (parsed.values.help === true) {
    console.log(USAGE);
    return 0;
  }

  try {
    const roots = await resolveRoots({
      flag: parsed.values["data-root"],
      env: process.env,
      cwd: process.cwd(),
      packageRoot: packageRoot(),
      exists: pathExists,
    });

    // Test hook, deliberately absent from USAGE: a bug has no natural trigger
    // (one that did would be fixed), so `src/cli-errors.test.ts` drives the
    // internal-error path through this one variable instead.
    if (process.env[TEST_INTERNAL_ERROR_ENV] === "1") {
      throw new Error(`simulated failure (${TEST_INTERNAL_ERROR_ENV}=1)`);
    }

    return await dispatch(command, parsed.values, roots);
  } catch (error) {
    return reportFailure(error, command);
  }
}

/**
 * The one top-level handler. A use case's named failure (`AppError`) is one
 * line on stderr and its own exit code. Anything else is a bug: exit 70
 * (EX_SOFTWARE) -- never 1, which means "a gate failed" -- with the stack
 * trace only under `WAZUH_CTX_DEBUG=1`.
 */
function reportFailure(error: unknown, command?: string): number {
  if (error instanceof AppError) {
    console.error(`${command === undefined ? "wazuh-ctx" : `wazuh-ctx ${command}`}: ${error.message}`);
    return error.exitCode;
  }

  const message = error instanceof Error ? error.message : String(error);
  console.error(`wazuh-ctx: internal error: ${message}`);
  if (process.env[DEBUG_ENV] === "1") {
    console.error(error instanceof Error && error.stack ? error.stack : String(error));
  } else {
    console.error(`wazuh-ctx: rerun with ${DEBUG_ENV}=1 for the stack trace.`);
  }
  return EXIT_INTERNAL;
}

// A failure that escapes `main`'s promise chain -- an emitter's `error`, a
// promise nobody awaited, typically inside the long-running `serve`/`mcp` --
// would otherwise end the process with Node's default exit 1 and a raw trace.
// Route it through the same handler so a bug is never mistaken for a gate.
const exitOnStray = (error: unknown): void => {
  process.exit(reportFailure(error));
};
process.on("uncaughtException", exitOnStray);
process.on("unhandledRejection", exitOnStray);

process.exit(await main().catch((error: unknown) => reportFailure(error)));
