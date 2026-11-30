/**
 * Argument parsing for `wazuh-ctx`: one `parseArgs` call, then one typed
 * options object per command. Business code never sees the raw parsed values.
 *
 * node:util parseArgs on purpose. Six subcommands do not justify commander or
 * yargs.
 */

import { parseArgs } from "node:util";
import { AppError } from "../app/errors.ts";
import { outDirFor } from "../app/roots.ts";
import type { CrosscheckOptions } from "../app/crosscheck.ts";
import type { MatrixOptions } from "../app/matrix.ts";
import type { SkillsDiffOptions } from "../app/skills.ts";
import type { SyncOptions } from "../app/sync.ts";
import type { Roots } from "../paths.ts";

export const DEFAULT_REF = "5.0.0";

/** Matches the dev proxy target in `ui/vite.config.ts`; both must move together. */
export const DEFAULT_SERVE_PORT = 4590;

export function parseCliArgs(args: readonly string[]) {
  return parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      ref: { type: "string" },
      out: { type: "string" },
      "data-root": { type: "string" },
      "frozen-time": { type: "string" },
      fixtures: { type: "boolean" },
      refresh: { type: "boolean" },
      strict: { type: "boolean" },
      extract: { type: "boolean" },
      repo: { type: "string" },
      target: { type: "string" },
      indexer: { type: "string" },
      "indexer-skip-tls-verify": { type: "boolean" },
      port: { type: "string" },
      format: { type: "string" },
      "allow-ref-mismatch": { type: "boolean" },
      "no-telemetry": { type: "boolean" },
      runtime: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
}

export type CliValues = ReturnType<typeof parseCliArgs>["values"];

export interface MatrixCommandOptions extends MatrixOptions {
  readonly strict: boolean;
}

export function matrixOptions(values: CliValues, roots: Roots): MatrixCommandOptions {
  return {
    ref: values.ref ?? DEFAULT_REF,
    outDir: outDirFor(values.out, roots),
    frozenTime: values["frozen-time"],
    fixtures: values.fixtures === true,
    refresh: values.refresh === true,
    strict: values.strict === true,
  };
}

export interface CrosscheckCommandOptions extends CrosscheckOptions {
  readonly fixtures: boolean;
  readonly indexerUrl: string | undefined;
  readonly skipTlsVerify: boolean;
  /** Anything but `json` is text, the default. */
  readonly format: string;
}

export function crosscheckOptions(values: CliValues, roots: Roots): CrosscheckCommandOptions {
  return {
    ref: values.ref ?? DEFAULT_REF,
    outDir: outDirFor(values.out, roots),
    frozenTime: values["frozen-time"],
    refresh: values.refresh === true,
    fixtures: values.fixtures === true,
    indexerUrl: values.indexer,
    skipTlsVerify: values["indexer-skip-tls-verify"] === true,
    format: values.format ?? "text",
  };
}

export interface SkillsDiffCommandOptions extends SkillsDiffOptions {
  readonly fixtures: boolean;
  readonly extract: boolean;
}

export function skillsDiffOptions(values: CliValues, roots: Roots): SkillsDiffCommandOptions {
  return {
    ref: values.ref ?? DEFAULT_REF,
    outDir: outDirFor(values.out, roots),
    frozenTime: values["frozen-time"],
    refresh: values.refresh === true,
    fixtures: values.fixtures === true,
    extract: values.extract === true,
  };
}

/** Throws `AppError` (exit 64) when `--repo` or `--target` is missing. */
export function syncOptions(values: CliValues): SyncOptions {
  const repo = values.repo;
  const target = values.target;
  if (!repo) throw new AppError("--repo <name> is required.", 64);
  if (!target) throw new AppError("--target <dir> is required.", 64);
  return {
    repo,
    target,
    ref: values.ref ?? DEFAULT_REF,
    refresh: values.refresh === true,
    frozenTime: values["frozen-time"],
  };
}

export interface CheckCommandOptions {
  readonly target: string;
}

/** Throws `AppError` (exit 64) when `--target` is missing. */
export function checkOptions(values: CliValues): CheckCommandOptions {
  const target = values.target;
  if (!target) throw new AppError("--target <dir> is required.", 64);
  return { target };
}

export interface McpCommandOptions {
  readonly ref: string;
  readonly outDir: string;
  readonly allowRefMismatch: boolean;
  readonly telemetryEnabled: boolean;
  readonly runtimeUrl: string | undefined;
}

export function mcpOptions(values: CliValues, roots: Roots): McpCommandOptions {
  return {
    ref: values.ref ?? DEFAULT_REF,
    outDir: outDirFor(values.out, roots),
    allowRefMismatch: values["allow-ref-mismatch"] === true,
    telemetryEnabled: values["no-telemetry"] !== true,
    runtimeUrl: values.runtime,
  };
}

export interface ServeCommandOptions {
  readonly ref: string;
  readonly outDir: string;
  readonly port: number;
}

/** Throws `AppError` (exit 64) when `--port` is not an integer 0-65535. */
export function serveOptions(values: CliValues, roots: Roots): ServeCommandOptions {
  const portValue = values.port;
  const port = portValue === undefined ? DEFAULT_SERVE_PORT : Number(portValue);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new AppError(`--port must be an integer 0-65535, got '${portValue}'.`, 64);
  }
  return {
    ref: values.ref ?? DEFAULT_REF,
    outDir: outDirFor(values.out, roots),
    port,
  };
}
