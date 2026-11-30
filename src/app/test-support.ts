/**
 * Shared fakes for the `src/app/` unit tests. Not a test file itself (no
 * `.test.ts` suffix, so `bun test` does not collect it) and not imported by
 * any production module.
 */

import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FetchIo, GitCommand, GitResult } from "../fetch/types.ts";
import type { Roots } from "../paths.ts";

export const FAKE_SHA = "a".repeat(40);

/** A data root holding a minimal, valid `sources.yml` with the given repos. */
export async function makeDataRoot(
  repos: readonly { name: string; kind: "platform" | "dashboard" | "indexer" }[],
): Promise<Roots> {
  const dir = await mkdtemp(join(tmpdir(), "wazuh-ctx-app-"));
  const lines = ['refs:', '  - "5.0.0"', "repos:", ...repos.map((r) => `  - { name: ${r.name}, kind: ${r.kind} }`)];
  await writeFile(join(dir, "sources.yml"), `${lines.join("\n")}\n`, "utf8");
  return { dataRoot: dir, workspaceRoot: dir, source: "flag" };
}

export interface FakeIoOptions {
  /** Answers every git call; defaults to "cache hit" for `rev-parse HEAD`. */
  readonly run?: (command: GitCommand) => Promise<GitResult>;
  /** Stamp body per stamp path suffix (matched with `endsWith`). */
  readonly stamps?: Readonly<Record<string, string>>;
  readonly now?: () => string;
}

/**
 * A `FetchIo` that never touches git or the disk. By default every repository
 * is a warm cache hit (`rev-parse HEAD` answers a 40-hex SHA), so `fetchRepos`
 * reports it fetched at `cacheDirFor(cacheRoot, repo, ref)` without cloning.
 */
export function fakeFetchIo(options: FakeIoOptions = {}): FetchIo {
  const stamps = options.stamps ?? {};
  return {
    run: options.run ?? (async () => ({ code: 0, stdout: `${FAKE_SHA}\n`, stderr: "" })),
    now: options.now ?? (() => "2099-12-31T00:00:00Z"),
    readStamp: async (path) => {
      const normalised = path.replaceAll("\\", "/");
      for (const [suffix, body] of Object.entries(stamps)) {
        if (normalised.endsWith(suffix)) return body;
      }
      return null;
    },
    writeStamp: async () => {},
    ensureDir: async () => {},
  };
}

/** A clock that fails the test the moment anything reads it. */
export function forbiddenClock(): string {
  throw new Error("the wall clock was read although --frozen-time was given");
}
