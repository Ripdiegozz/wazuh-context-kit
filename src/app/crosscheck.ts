/**
 * `crosscheck` use case — SPEC 1.8. Which indices the indexer declares,
 * against which the dashboard actually references.
 *
 * Scanning source is deliberately NOT part of `matrix`: it reads thousands of
 * files and the matrix does not need it. Only this command pays for it.
 *
 * Two use cases, called in this order by the CLI: `generateCrosscheck` builds
 * and WRITES the offline artifact; `compareWithIndexer` then reaches the live
 * indexer. Keeping them separate is what keeps runtime data out of the
 * committed artifact (see `compareWithIndexer`).
 */

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildCrosscheck } from "../crosscheck/build.ts";
import { buildLiveComparison, declaredFromWcsModules } from "../crosscheck/live.ts";
import type { LiveComparison } from "../crosscheck/live-types.ts";
import { renderCrosscheckMarkdown } from "../crosscheck/render.ts";
import { fetchClusterState } from "../indexer/client.ts";
import { IndexerError } from "../indexer/types.ts";
import type { FetchLike, IndexerCredentials } from "../indexer/types.ts";
import type { CrosscheckJson, DeclaredIndex, WcsModule } from "../matrix/types.ts";
import { parseFetchedRepos } from "../parse/index.ts";
import { scanIndexReferences } from "../parse/index-references.ts";
import { TOOL } from "./context.ts";
import type { AppDeps } from "./context.ts";
import { AppError } from "./errors.ts";
import { fetchSources } from "./repos.ts";

export interface CrosscheckOptions {
  readonly ref: string;
  readonly outDir: string;
  readonly frozenTime: string | undefined;
  readonly refresh: boolean;
}

export interface CrosscheckResult {
  readonly crosscheck: CrosscheckJson;
  /** Templates only — the OFFLINE declared set (see `compareWithIndexer`). */
  readonly declared: readonly DeclaredIndex[];
  readonly wcsModules: readonly WcsModule[];
  readonly scannedRepos: readonly string[];
  /** `[crosscheck.json, CROSSCHECK.md]`, as the paths were written. */
  readonly written: readonly [string, string];
}

export async function generateCrosscheck(options: CrosscheckOptions, deps: AppDeps): Promise<CrosscheckResult> {
  const { ref } = options;
  const { targets } = await fetchSources({ ref, refresh: options.refresh }, deps);
  const parsed = await parseFetchedRepos(targets);

  // One DeclaredIndex per pattern: a template may declare several.
  const declared = parsed.templates.flatMap((template) =>
    template.indexPatterns.map((pattern) => ({
      pattern,
      template: template.path,
      group: template.group,
    })),
  );

  const references = [];
  const uncovered = [];
  const scannedRepos: string[] = [];
  for (const target of targets) {
    if (target.repoKind !== "dashboard") continue;
    const scan = await scanIndexReferences(target);
    references.push(...scan.references);
    uncovered.push(...scan.uncovered);
    scannedRepos.push(target.repo);
  }

  const crosscheck = buildCrosscheck({
    ref,
    generatedAt: options.frozenTime ?? deps.clock(),
    tool: TOOL,
    declared,
    references,
    uncovered,
    wcsModules: parsed.wcsModules.map((m) => ({ name: m.name, indexPatterns: m.indexPatterns })),
    scannedRepos,
  });

  const target = join(options.outDir, ref);
  await mkdir(target, { recursive: true });
  const jsonPath = join(target, "crosscheck.json");
  const markdownPath = join(target, "CROSSCHECK.md");
  await writeFile(jsonPath, `${JSON.stringify(crosscheck, null, 2)}\n`, "utf8");
  await writeFile(markdownPath, renderCrosscheckMarkdown(crosscheck), "utf8");

  return { crosscheck, declared, wcsModules: parsed.wcsModules, scannedRepos, written: [jsonPath, markdownPath] };
}

export interface IndexerOptions {
  readonly url: string;
  /**
   * Never both guessed at: either both are present, or none are sent. A 401
   * already covers "missing or wrong"; there is no third message to invent
   * for "half-supplied".
   */
  readonly credentials: IndexerCredentials | undefined;
  readonly skipTlsVerify: boolean;
}

export interface IndexerDeps {
  /** The one place that touches the real network for the whole command. */
  readonly transport: FetchLike;
}

/**
 * The live comparison. The CLI calls this strictly after
 * `generateCrosscheck` has returned, i.e. after both artifact files are on
 * disk. This is what makes the byte-identical guarantee (SPEC: "runtime data
 * never enters the committed artifact") hold BY CONSTRUCTION: nothing here
 * can reach the values already written to out/<ref>/, because by the time it
 * runs they are already on disk.
 *
 * An `IndexerError` (unreachable, 401, bad TLS, ...) becomes an `AppError`
 * (exit 2); anything else propagates.
 */
export async function compareWithIndexer(
  result: CrosscheckResult,
  options: IndexerOptions,
  deps: IndexerDeps,
): Promise<LiveComparison> {
  try {
    const state = await fetchClusterState(deps.transport, options.url, options.credentials, {
      skipTlsVerify: options.skipTlsVerify,
    });
    // The live comparison's declared set is templates PLUS WCS modules: a
    // WCS module's own template-settings.json declares patterns exactly
    // like an indexer template does, and `declared` above (used for the
    // OFFLINE crosscheck) deliberately does not carry them -- see
    // declaredFromWcsModules's docblock for the defect this fixes.
    const liveDeclared = [...result.declared, ...declaredFromWcsModules(result.wcsModules)];
    return buildLiveComparison(state, liveDeclared);
  } catch (error) {
    if (error instanceof IndexerError) {
      throw new AppError(error.message);
    }
    throw error;
  }
}
