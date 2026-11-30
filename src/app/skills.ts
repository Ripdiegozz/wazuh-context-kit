/**
 * The skills pipeline — SPEC 2.1 — built ONCE and shared by `skills-diff`
 * and `sync`.
 *
 * `buildSkillsCorpus` fetches, loads and diffs; `extractCorpus` turns that
 * diff into `ExtractedSkill[]` (plus merged settings). `skills-diff` writes
 * the diff and, with `--extract`, emits the extraction; `sync` feeds the
 * extraction to `planSync`. `sync` used to carry its own copy of this
 * pipeline, which stamped `new Date()` instead of honouring `--frozen-time`.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ParseTarget } from "../parse/types.ts";
import { buildSkillsDiffJson } from "../skills/diff.ts";
import { emitExtraction } from "../skills/emit.ts";
import { extractSkill } from "../skills/extract.ts";
import type { ExtractedSkill } from "../skills/extract.ts";
import { loadSkills } from "../skills/load.ts";
import type { LoadedSkills } from "../skills/load.ts";
import { renderSkillsDiffMarkdown } from "../skills/render.ts";
import { loadSettingsVariants } from "../settings/load.ts";
import type { LoadedSettings } from "../settings/load.ts";
import { mergeSettings } from "../settings/merge.ts";
import type { MergedSettings } from "../settings/types.ts";
import { TOOL } from "./context.ts";
import type { AppDeps } from "./context.ts";
import { fetchSources } from "./repos.ts";

export interface SkillsCorpusOptions {
  readonly ref: string;
  readonly refresh: boolean;
  readonly frozenTime: string | undefined;
}

export interface SkillsCorpus {
  readonly skillsDiff: ReturnType<typeof buildSkillsDiffJson>;
  readonly loaded: LoadedSkills;
  readonly loadedSettings: LoadedSettings;
  /** The fetched repositories skills and settings were both read from. */
  readonly targets: readonly ParseTarget[];
}

export async function buildSkillsCorpus(options: SkillsCorpusOptions, deps: AppDeps): Promise<SkillsCorpus> {
  const { ref } = options;
  const { outcome, targets } = await fetchSources({ ref, refresh: options.refresh }, deps);

  const loaded = await loadSkills(targets);

  // `.claude/settings.json` sits beside `.claude/skills/`, not inside it
  // (`skills/load.ts`'s own docblock), so it is loaded separately, over the
  // SAME `targets` skills were loaded from — one fetch, two independent
  // reads of what it produced. A repository with no `settings.json` is
  // reported, never thrown and never silently dropped (`loadSettingsVariants`'s
  // own docblock).
  const loadedSettings = await loadSettingsVariants(targets);

  // `fetchRepos` reports non-fatal skips SEPARATELY from what it fetched
  // (e.g. `wazuh-dashboard-ml-commons`, skipped because it has no `5.0.0`
  // branch). Left out of `repos`, a skipped repository would simply vanish
  // from the artifact and the denominator — the exact "resolved and
  // contributed nothing" vs "could not be resolved" collapse
  // `repo-fetch`'s own requirement forbids ("A repository contributing no
  // facts is still reported"). Each skip becomes its own excluded
  // `RepoSelection`, with a reason distinct from "no .claude/skills", merged
  // in before building the artifact.
  const skippedRepos = outcome.skipped.map((s) => ({
    repo: s.repo,
    included: false,
    reason: `not fetched: ${s.reason}`,
  }));
  const allRepos = [...loaded.repos, ...skippedRepos];

  const skillsDiff = buildSkillsDiffJson({
    ref,
    generatedAt: options.frozenTime ?? deps.clock(),
    tool: TOOL,
    repos: allRepos,
    variantsBySkill: loaded.variantsBySkill,
    singleRepoSkills: loaded.singleRepoSkills,
  });

  return { skillsDiff, loaded, loadedSettings, targets };
}

export interface Extraction {
  readonly extracted: readonly ExtractedSkill[];
  readonly mergedSettings: MergedSettings | undefined;
  readonly originalsBySkill: ReadonlyMap<string, ReadonlyMap<string, readonly string[]>>;
}

/** Pure: the same corpus always extracts to the same result. */
export function extractCorpus(corpus: SkillsCorpus): Extraction {
  const { skillsDiff, loaded, loadedSettings } = corpus;
  const extracted = skillsDiff.skills.map((skill) => extractSkill(skill));

  // Merged only when at least one repository actually carries
  // `.claude/settings.json` — merging zero variants would silently emit an
  // empty `core/.claude/settings.json` for a run that never saw the file
  // at all, which is exactly the "confident, plausible, wrong zero" this
  // change exists to avoid (see `skills/load.ts`'s own "no .claude/skills"
  // reporting for the same reasoning applied to skills).
  const mergedSettings: MergedSettings | undefined =
    loadedSettings.variants.length > 0 ? mergeSettings(loadedSettings.variants) : undefined;

  // `skill.name -> repo -> that repo's original flattened body` — the
  // ONLY place this exists, since `extractSkill`'s output does not retain
  // the inputs it was built from (the proof is that reconstruction
  // recovers them, not that they were kept around). Built from the same
  // `loaded.variantsBySkill` `skillsDiff` itself was built from, so this
  // never drifts from what was actually diffed.
  const originalsBySkill = new Map(
    skillsDiff.skills.map((skill) => {
      const variants = loaded.variantsBySkill.get(skill.skill) ?? [];
      const repoLines = new Map(
        variants.map((v) => [v.repo, v.skill.sections.flatMap((s) => s.lines)] as const),
      );
      return [skill.skill, repoLines] as const;
    }),
  );

  return { extracted, mergedSettings, originalsBySkill };
}

export interface SkillsDiffOptions extends SkillsCorpusOptions {
  readonly outDir: string;
}

export interface SkillsDiffResult {
  readonly corpus: SkillsCorpus;
  /** `out/<ref>` — where the diff was written and an extraction would go. */
  readonly target: string;
  /** `[skills-diff.json, SKILLS-DIFF.md]`, as the paths were written. */
  readonly written: readonly [string, string];
}

/**
 * `skills-diff` — SPEC 2.1. Classifies every divergent block across the
 * repositories that carry `.claude/skills/`, and writes the report. It never
 * resolves conflicts: a CONFLICT is the expected output of an analysis, not a
 * failure (SPEC 2.1.1).
 */
export async function generateSkillsDiff(options: SkillsDiffOptions, deps: AppDeps): Promise<SkillsDiffResult> {
  const corpus = await buildSkillsCorpus(options, deps);
  const { skillsDiff } = corpus;

  const target = join(options.outDir, options.ref);
  await mkdir(target, { recursive: true });
  const jsonPath = join(target, "skills-diff.json");
  const markdownPath = join(target, "SKILLS-DIFF.md");
  await writeFile(jsonPath, `${JSON.stringify(skillsDiff, null, 2)}\n`, "utf8");
  await writeFile(markdownPath, renderSkillsDiffMarkdown(skillsDiff), "utf8");

  return { corpus, target, written: [jsonPath, markdownPath] };
}

export interface ExtractionResult {
  readonly extraction: Extraction;
  readonly written: readonly string[];
  readonly report: Awaited<ReturnType<typeof emitExtraction>>["report"];
}

/**
 * `skills-diff --extract` — SPEC 2.1/2.4. Projects core/, overrides/<repo>/
 * and conflicts/ next to the diff. The quality floor in `report.overall` is a
 * gate the CLI maps to an exit code; this only reports it.
 */
export async function emitSkillsExtraction(result: SkillsDiffResult): Promise<ExtractionResult> {
  const extraction = extractCorpus(result.corpus);
  const { written, report } = await emitExtraction(
    result.target,
    extraction.extracted,
    extraction.originalsBySkill,
    extraction.mergedSettings,
  );
  return { extraction, written, report };
}
