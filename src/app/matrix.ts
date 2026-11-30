/**
 * `matrix` use case — build `out/<ref>/matrix.json` and `MATRIX.md` from the
 * bundled fixtures or from real fetched repositories, write both, and return
 * what was built. Rendering the summary and the `--strict` gate are the CLI's.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { allFacts } from "../../fixtures/facts.ts";
import { loadHumanLayers } from "../decisions/load.ts";
import type { LoadedLayers } from "../decisions/load.ts";
import { cacheDirFor } from "../fetch/clone.ts";
import { parseFetchedRepos } from "../parse/index.ts";
import { buildMatrix } from "../matrix/build.ts";
import { renderMatrixMarkdown } from "../matrix/render.ts";
import type { BuildInput } from "../matrix/types.ts";
import { TOOL } from "./context.ts";
import type { AppDeps } from "./context.ts";
import { AppError } from "./errors.ts";
import { fetchSources } from "./repos.ts";

/** Fixture SHAs are fixed, so the instant they were "resolved" is fixed too. */
const FIXTURE_RESOLVED_AT = "2026-09-14T00:00:00Z";

export interface MatrixOptions {
  readonly ref: string;
  readonly outDir: string;
  readonly frozenTime: string | undefined;
  readonly fixtures: boolean;
  readonly refresh: boolean;
}

export interface MatrixResult {
  readonly matrix: ReturnType<typeof buildMatrix>;
  /** `[matrix.json, MATRIX.md]`, as the paths were written. */
  readonly written: readonly [string, string];
}

/** Oldest wins: staleness must be conservative (design decision, resolvedAt). */
function oldestIso(values: readonly string[]): string | null {
  if (values.length === 0) return null;
  return values.reduce((oldest, current) => (current < oldest ? current : oldest));
}

function buildFromFixtures(layers: LoadedLayers, ref: string, generatedAt: string): BuildInput {
  return {
    decisions: layers.decisions,
    annotations: layers.annotations,
    localOverrides: layers.localOverrides,
    ref,
    facts: allFacts,
    // Fixtures declare no platform repository, so there is no core section to
    // build. Empty by construction, not by omission.
    coreRepos: [],
    resolvedRefs: Object.fromEntries(
      [...new Set(allFacts.map((f) => f.repo))].map((repo) => [
        repo,
        allFacts.find((f) => f.repo === repo)!.commit,
      ]),
    ),
    // Fixture SHAs are constants, so their resolution instant is one too.
    resolvedAt: FIXTURE_RESOLVED_AT,
    generatedAt,
    tool: TOOL,
    skipped: [{ repo: "wazuh-dashboard-ml-commons", reason: "no 5.0.0 branch" }],
  };
}

async function buildFromRealData(
  layers: LoadedLayers,
  options: MatrixOptions,
  generatedAt: string,
  deps: AppDeps,
): Promise<BuildInput> {
  const { ref } = options;
  const { outcome, targets, cacheRoot } = await fetchSources({ ref, refresh: options.refresh }, deps);
  const parsed = await parseFetchedRepos(targets);

  // resolvedAt lives inside the hashed payload (build.ts) and must never come
  // from the wall clock (design finding 1): read it back from the cache
  // stamp fetch/ already wrote, oldest across all fetched repos.
  const stampResolvedAts = await Promise.all(
    outcome.fetched.map(async (repo) => {
      const stampPath = `${cacheDirFor(cacheRoot, repo.repo, ref)}.fetch.json`;
      const raw = await deps.io.readStamp(stampPath);
      if (raw === null) return null;
      try {
        return (JSON.parse(raw) as { resolvedAt: string }).resolvedAt;
      } catch {
        return null;
      }
    }),
  );
  const validResolvedAts = stampResolvedAts.filter((value): value is string => value !== null);
  // Edge case: nothing fetched at all (every repo skipped) — nothing to be
  // deterministic about, so the clock is the only reasonable source left.
  const resolvedAt = oldestIso(validResolvedAts) ?? deps.io.now();

  return {
    decisions: layers.decisions,
    annotations: layers.annotations,
    localOverrides: layers.localOverrides,
    ref,
    facts: parsed.facts,
    coreRepos: parsed.coreRepos,
    templates: parsed.templates,
    wcsModules: parsed.wcsModules,
    resolvedRefs: Object.fromEntries(outcome.fetched.map((f) => [f.repo, f.commit])),
    resolvedAt,
    generatedAt,
    tool: TOOL,
    skipped: outcome.skipped,
  };
}

export async function generateMatrix(options: MatrixOptions, deps: AppDeps): Promise<MatrixResult> {
  // An invalid decisions.yml / decisions.local.yml / annotations.yml is the
  // person's to fix, not a bug: exit 2 with the loader's own one-line message,
  // which names the file and the failing entry -- same mapping as
  // `fetchSources` gives an unloadable sources.yml.
  let layers: LoadedLayers;
  try {
    layers = await loadHumanLayers(deps.roots.dataRoot);
  } catch (error) {
    throw new AppError((error as Error).message);
  }
  const generatedAt = options.frozenTime ?? deps.clock();

  const input = options.fixtures
    ? buildFromFixtures(layers, options.ref, generatedAt)
    : await buildFromRealData(layers, options, generatedAt, deps);

  const matrix = buildMatrix(input);
  const markdown = renderMatrixMarkdown(matrix);

  const target = join(options.outDir, options.ref);
  await mkdir(target, { recursive: true });
  const jsonPath = join(target, "matrix.json");
  const markdownPath = join(target, "MATRIX.md");
  await writeFile(jsonPath, `${JSON.stringify(matrix, null, 2)}\n`, "utf8");
  await writeFile(markdownPath, markdown, "utf8");

  return { matrix, written: [jsonPath, markdownPath] };
}
