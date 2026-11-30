/**
 * Paths derived from the two roots (data root vs workspace root, see
 * `src/paths.ts`). One definition each, shared by the CLI and every use case.
 */

import { join, resolve } from "node:path";
import type { Roots } from "../paths.ts";

/**
 * `--out` as the person typed it, or the data root's `out/`. Kept as the
 * literal `"out"` when the data root IS the cwd, so the summary lines every
 * command prints stay exactly what they were before the roots were split.
 */
export function outDirFor(out: string | undefined, roots: Roots): string {
  if (out !== undefined) return out;
  return roots.dataRoot === roots.workspaceRoot ? "out" : join(roots.dataRoot, "out");
}

export function cacheRootFor(roots: Roots): string {
  return resolve(roots.dataRoot, ".cache");
}
