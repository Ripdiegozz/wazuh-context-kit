/**
 * What every application use case is handed instead of reaching for globals:
 * where the data lives, how to fetch, and what time it is.
 *
 * The clock is injected so `--frozen-time` (and tests) can pin every
 * timestamp a run writes; nothing under `src/app/` calls `new Date()`.
 */

import type { FetchIo } from "../fetch/types.ts";
import type { Roots } from "../paths.ts";

export const VERSION = "0.1.0";
export const TOOL = `wazuh-ctx@${VERSION}`;

export interface AppDeps {
  readonly roots: Roots;
  readonly io: FetchIo;
  /** ISO-8601 "now"; read only when no `--frozen-time` was given. */
  readonly clock: () => string;
}
