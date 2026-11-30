/**
 * The single "load sources.yml -> fetch every repository" step.
 *
 * `matrix`, `crosscheck`, `skills-diff` and `sync` all start here. It used to
 * be copied four times in `cli.ts`, each copy mapping the same two failures
 * (an unloadable `sources.yml`, git missing from PATH) by hand; now there is
 * one mapping, to `AppError` (exit 2).
 */

import { fetchRepos } from "../fetch/index.ts";
import type { FetchIo, FetchOutcome } from "../fetch/types.ts";
import { toParseTargets } from "../parse/index.ts";
import type { ParseTarget } from "../parse/types.ts";
import type { Roots } from "../paths.ts";
import { loadSources } from "../sources.ts";
import type { Sources } from "../sources.ts";
import { AppError } from "./errors.ts";
import { cacheRootFor } from "./roots.ts";

export interface FetchSourcesOptions {
  readonly ref: string;
  readonly refresh: boolean;
}

export interface FetchSourcesDeps {
  readonly roots: Roots;
  readonly io: FetchIo;
}

export interface FetchedSources {
  readonly sources: Sources;
  readonly outcome: FetchOutcome;
  /**
   * Every fetched repository `sources.yml` names, with its kind and commit.
   * The one mapping from fetched checkouts to targets: parse/, the index
   * scan, skills/ and settings/ all read from this same list.
   */
  readonly targets: readonly ParseTarget[];
  readonly cacheRoot: string;
}

export async function fetchSources(options: FetchSourcesOptions, deps: FetchSourcesDeps): Promise<FetchedSources> {
  let sources: Sources;
  try {
    sources = await loadSources(deps.roots.dataRoot);
  } catch (error) {
    throw new AppError((error as Error).message);
  }

  const cacheRoot = cacheRootFor(deps.roots);

  let outcome: FetchOutcome;
  try {
    outcome = await fetchRepos({
      repos: sources.repos,
      ref: options.ref,
      cacheRoot,
      refresh: options.refresh,
      io: deps.io,
    });
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (err.code === "ENOENT") {
      throw new AppError(`git not found on PATH (${err.message})`);
    }
    throw error;
  }

  return { sources, outcome, targets: toParseTargets(sources, outcome.fetched), cacheRoot };
}
