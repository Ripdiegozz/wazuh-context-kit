/**
 * `sync` use case — SPEC 2.3. Plans before it writes (design decision 1):
 * `planSync` decides what would be distributed and what is blocked,
 * `applySync` performs exactly that.
 *
 * The extraction comes from the SAME pipeline `skills-diff --extract` uses
 * (`buildSkillsCorpus` + `extractCorpus`), with the same `--frozen-time`.
 */

import { applySync } from "../standards/apply.ts";
import { planSync } from "../standards/plan.ts";
import type { SyncPlan } from "../standards/plan.ts";
import { TOOL } from "./context.ts";
import type { AppDeps } from "./context.ts";
import { AppError } from "./errors.ts";
import { buildSkillsCorpus, extractCorpus } from "./skills.ts";

export interface SyncOptions {
  readonly repo: string;
  readonly target: string;
  readonly ref: string;
  readonly refresh: boolean;
  readonly frozenTime: string | undefined;
}

export interface SyncResult {
  readonly plan: SyncPlan;
  readonly target: string;
  readonly written: readonly string[];
}

/**
 * An anchor that has become ambiguous since extraction is a FATAL error
 * (SPEC 2.1.1), not a warning — it surfaces as a thrown `Error` from
 * `planSync` (which resolves every override anchor through
 * `reconstructRepo`/`resolveAnchor` before anything is written), and becomes
 * an `AppError` with exit 1, distinct from "every skill blocked", which is
 * success: "sync with everything blocked is reported, not failed".
 */
export async function syncStandards(options: SyncOptions, deps: AppDeps): Promise<SyncResult> {
  const corpus = await buildSkillsCorpus(
    { ref: options.ref, refresh: options.refresh, frozenTime: options.frozenTime },
    deps,
  );
  const { extracted, mergedSettings } = extractCorpus(corpus);

  let plan: SyncPlan;
  try {
    plan = planSync(extracted, options.repo, TOOL, mergedSettings);
  } catch (error) {
    throw new AppError((error as Error).message, 1);
  }

  const { written } = await applySync(plan, options.target);
  return { plan, target: options.target, written };
}
