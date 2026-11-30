/**
 * The human summaries each command prints, as lines. Pure: the CLI decides
 * which stream they go to (`crosscheck --indexer --format json` sends its
 * summary to stderr so stdout stays a JSON stream).
 *
 * These lines are a user-visible contract read by the CLI tests; change them
 * only on purpose.
 */

import type { CheckResult } from "../standards/verify.ts";
import type { CrosscheckResult } from "../app/crosscheck.ts";
import type { MatrixResult } from "../app/matrix.ts";
import type { ExtractionResult, SkillsDiffResult } from "../app/skills.ts";
import type { SyncResult } from "../app/sync.ts";
import { renderSyncSummary } from "../standards/render.ts";

export function matrixSummary({ matrix, written }: MatrixResult): string[] {
  const lines: string[] = [];
  const asserted = matrix.plugins.reduce(
    (total, plugin) => total + Object.keys(plugin.assertions).length,
    0,
  );

  lines.push(`ref           ${matrix.ref}`);
  lines.push(`plugins       ${matrix.plugins.length}`);
  const corePlugins = matrix.core.reduce((total, repo) => total + repo.plugins.length, 0);
  lines.push(`core plugins  ${corePlugins} from ${matrix.core.length} platform repo(s)`);
  lines.push(`unresolved    ${matrix.unresolvedDependencies.length} dependency edge(s)`);
  lines.push(`asserted      ${asserted} cell(s) from decisions.yml`);
  lines.push(`unknowns      ${matrix.unknowns.length}`);
  lines.push(`skipped       ${matrix.skipped.length}`);
  lines.push(`payloadHash   ${matrix.payloadHash}`);
  lines.push(`written       ${written[0]}`);
  lines.push(`              ${written[1]}`);

  if (matrix.unknowns.length > 0) {
    lines.push("\nunknowns — pending human decision (SPEC 1.5.4):");
    for (const unknown of matrix.unknowns) {
      lines.push(`  ${unknown.plugin}.${unknown.field}: ${unknown.reason}`);
    }
  }

  const conflicts = matrix.reconciliation.filter((entry) => entry.conflict === true);
  if (conflicts.length > 0) {
    lines.push("\nCONFLICTS — a rule or a decision is wrong (SPEC 5.4):");
    for (const entry of conflicts) {
      lines.push(
        `  ${entry.plugin}.${entry.field}: decided ${JSON.stringify(entry.decidedValue)}, ` +
          `derived ${JSON.stringify(entry.derivedValue)}`,
      );
    }
  }

  const retirable = matrix.reconciliation.filter(
    (entry) => entry.status === "superseded" && entry.conflict !== true,
  );
  if (retirable.length > 0) {
    lines.push("\nsuperseded — now derivable, retire from decisions.yml:");
    for (const entry of retirable) {
      lines.push(`  ${entry.plugin}.${entry.field}`);
    }
  }

  return lines;
}

export function crosscheckSummary({ crosscheck, declared, scannedRepos, written }: CrosscheckResult): string[] {
  return [
    `ref                    ${crosscheck.ref}`,
    `declared indices       ${declared.length}`,
    `recovered names        ${crosscheck.coverage.recoveredNames}`,
    `repos scanned          ${scannedRepos.length}`,
    `declared unreferenced  ${crosscheck.declaredUnreferenced.length}`,
    `referenced undeclared  ${crosscheck.referencedUndeclared.length}`,
    `wcs without consumer   ${crosscheck.wcsWithoutConsumer.length}`,
    `competing catalogs     ${crosscheck.competingCatalogs.length}`,
    `UNCOVERED mechanisms   ${crosscheck.coverage.uncovered.length}  <- this report is not complete`,
    `written                ${written[0]}`,
    `                       ${written[1]}`,
  ];
}

export function skillsDiffSummary({ corpus, written }: SkillsDiffResult): string[] {
  const { skillsDiff, loadedSettings, targets } = corpus;
  const included = skillsDiff.repos.filter((r) => r.included).length;
  const totalCounts = skillsDiff.skills.reduce(
    (sum, s) => ({
      common: sum.common + s.counts.common,
      override: sum.override + s.counts.override,
      sharedOverride: sum.sharedOverride + s.counts.sharedOverride,
      conflict: sum.conflict + s.counts.conflict,
    }),
    { common: 0, override: 0, sharedOverride: 0, conflict: 0 },
  );

  const lines = [
    `ref              ${skillsDiff.ref}`,
    `repos included   ${included} of ${skillsDiff.repos.length}`,
    `skills           ${skillsDiff.skills.length}`,
    `single-repo      ${skillsDiff.singleRepoSkills.length} (reported, not diffed)`,
    `common           ${totalCounts.common}`,
    `override         ${totalCounts.override}`,
    `sharedOverride   ${totalCounts.sharedOverride}`,
    `CONFLICT         ${totalCounts.conflict}`,
    `written          ${written[0]}`,
    `                 ${written[1]}`,
    `settings         ${loadedSettings.variants.length} of ${targets.length} repos carry .claude/settings.json`,
  ];
  for (const m of loadedSettings.missing) lines.push(`                   ${m.repo}: ${m.reason}`);
  return lines;
}

export function extractionSummary(diff: SkillsDiffResult, { extraction, written, report }: ExtractionResult): string[] {
  const { extracted, mergedSettings } = extraction;
  const lines: string[] = [];
  const distributable = extracted.filter((e) => e.distributable).length;
  lines.push(`extracted        ${extracted.length} skills`);
  lines.push(`distributable    ${distributable} of ${extracted.length}`);
  if (mergedSettings) {
    lines.push(
      `settings merged  ${diff.corpus.loadedSettings.variants.length} repos, ` +
        `${mergedSettings.conflicts.length} conflict(s)`,
    );
  }
  lines.push(`core share       ${(report.overall.coreShare * 100).toFixed(1)}% of core+overrides (floor ${(report.overall.floor * 100).toFixed(0)}%)`);
  lines.push(`conflicts share  ${(report.overall.conflictsShare * 100).toFixed(1)}% of core+overrides+conflicts (reported only, not gated)`);
  if (report.overall.reconstruction) {
    lines.push(
      `reconstructed    ${report.overall.reconstruction.reconstructed} of ${report.overall.reconstruction.total} ` +
        `(${report.overall.reconstruction.lossy} lossy)`,
    );
  }
  for (const path of written) lines.push(`written          ${path}`);
  return lines;
}

export function syncSummary({ plan, target, written }: SyncResult): string[] {
  const lines = [renderSyncSummary(plan), `target           ${target}`];
  for (const path of written) lines.push(`written          ${path}`);
  return lines;
}

export function checkSummary(target: string, result: CheckResult): string[] {
  const lines = [`target           ${target}`, `state            ${result.state}`, result.message];
  for (const drifted of result.drifted) {
    lines.push(`drifted          ${drifted.path} (${drifted.reason})`);
  }
  return lines;
}
