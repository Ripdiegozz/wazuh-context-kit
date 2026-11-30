/**
 * The two roots every command runs against.
 *
 * - **Data root** — where the kit's own inputs and outputs live: `sources.yml`,
 *   `decisions.yml`, `annotations.yml`, `decisions.local.yml`, the build cache
 *   (`.cache/`) and the dataset (`out/<ref>/`).
 * - **Workspace root** — where the person is standing (`process.cwd()`). Only
 *   world detection (`mcp`) reads it; nothing is ever written there.
 *
 * Until these were separated, both were `process.cwd()`, so an installed
 * `wazuh-ctx mcp` run from a dashboard checkout looked for `sources.yml` in
 * that checkout and never found the dataset shipped inside the package.
 *
 * Precedence, first match wins:
 *   1. `--data-root <dir>`       (resolved against cwd)
 *   2. `WAZUH_CTX_DATA_ROOT`     (resolved against cwd; empty is ignored)
 *   3. cwd, when it holds `sources.yml` — the maintainer's checkout, and the
 *      behaviour every build-time command had before this module existed
 *   4. the installed package directory — the consumer case
 */

import { access } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DATA_ROOT_ENV = "WAZUH_CTX_DATA_ROOT";

export type DataRootSource = "flag" | "env" | "cwd" | "package";

export interface Roots {
  readonly dataRoot: string;
  readonly workspaceRoot: string;
  readonly source: DataRootSource;
}

export interface ResolveRootsOptions {
  readonly flag?: string | undefined;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  readonly packageRoot: string;
  readonly exists: (path: string) => Promise<boolean>;
}

/**
 * The directory that holds this package's `package.json`.
 *
 * Both layouts sit exactly one level below it: `src/paths.ts` when run from
 * source, and `dist/cli.js` once bundled (the bundle is a single file, so
 * `import.meta.url` is the bundle's own URL).
 */
export function packageRoot(): string {
  return fileURLToPath(new URL("..", import.meta.url));
}

export async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export async function resolveRoots(options: ResolveRootsOptions): Promise<Roots> {
  const workspaceRoot = resolve(options.cwd);

  if (options.flag !== undefined && options.flag !== "") {
    return { dataRoot: resolve(workspaceRoot, options.flag), workspaceRoot, source: "flag" };
  }

  const fromEnv = options.env[DATA_ROOT_ENV];
  if (fromEnv !== undefined && fromEnv !== "") {
    return { dataRoot: resolve(workspaceRoot, fromEnv), workspaceRoot, source: "env" };
  }

  if (await options.exists(join(workspaceRoot, "sources.yml"))) {
    return { dataRoot: workspaceRoot, workspaceRoot, source: "cwd" };
  }

  return { dataRoot: resolve(options.packageRoot), workspaceRoot, source: "package" };
}
