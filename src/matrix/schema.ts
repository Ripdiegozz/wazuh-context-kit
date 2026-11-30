/**
 * The published dataset's contract: `out/<ref>/matrix.json`.
 *
 * `MATRIX_SCHEMA_VERSION` is written by `buildMatrix` into every dataset and
 * checked by every reader before anything else. Bump it whenever a change to
 * `MatrixJson` would make an older reader misread a newer file (a field
 * removed, renamed, or changing meaning); purely additive optional fields do
 * not need a bump.
 *
 * The zod schema validates SHAPE only. Readers must keep using the parsed
 * JSON itself, not zod's output: zod strips keys it does not know, and the
 * payload hash is computed over the file as written.
 */

import { z } from "zod";
import type { MatrixJson } from "./types.ts";

export const MATRIX_SCHEMA_VERSION = 1 as const;

const derivedEvidence = z.object({
  kind: z.literal("derived"),
  manifestPath: z.string(),
  packageJsonPath: z.string().nullable(),
  commit: z.string(),
});

const assertedEvidence = z.object({
  kind: z.literal("human-assertion"),
  source: z.string(),
  author: z.string(),
  date: z.string(),
  reason: z.string(),
  overlay: z.literal("local").optional(),
});

const annotation = z.object({
  kind: z.enum(["warning", "note", "ownership"]),
  text: z.string(),
  author: z.string(),
  date: z.string(),
});

const plugin = z.object({
  repo: z.string(),
  pluginId: z.string(),
  pluginDir: z.string(),
  world: z.enum(["platform", "wazuh-native", "upstream-fork", "unknown"]),
  versionScheme: z.enum(["osd", "wazuh", "unknown"]),
  configPath: z.array(z.string()),
  serverApiAccess: z.enum(["wazuh-core", "none"]),
  indexerAccess: z.array(z.enum(["osd-data", "osd-data-source", "os-plugin-bound"])),
  requiredOSDataSourcePlugins: z.array(z.string()),
  requiredPlugins: z.array(z.string()),
  optionalPlugins: z.array(z.string()),
  requiredBundles: z.array(z.string()),
  evidence: z.discriminatedUnion("kind", [derivedEvidence, assertedEvidence]),
  assertions: z.record(z.string(), assertedEvidence),
  annotations: z.array(annotation),
});

const corePlugin = z.object({
  pluginId: z.string(),
  pluginDir: z.string(),
  requiredPlugins: z.array(z.string()),
  optionalPlugins: z.array(z.string()),
  requiredBundles: z.array(z.string()),
  evidence: derivedEvidence,
});

export const matrixJsonSchema = z.object({
  schemaVersion: z.literal(MATRIX_SCHEMA_VERSION),
  meta: z.object({ generatedAt: z.string(), tool: z.string() }),
  payloadHash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  ref: z.string().min(1),
  resolvedAt: z.string(),
  resolvedRefs: z.record(z.string(), z.string()),
  plugins: z.array(plugin),
  core: z.array(z.object({ repo: z.string(), version: z.string().nullable(), plugins: z.array(corePlugin) })),
  unresolvedDependencies: z.array(
    z.object({
      plugin: z.string(),
      repo: z.string(),
      dependency: z.string(),
      field: z.enum(["requiredPlugins", "requiredBundles"]),
    }),
  ),
  indexer: z.object({
    templates: z.array(
      z.object({ name: z.string(), path: z.string(), group: z.string(), indexPatterns: z.array(z.string()) }),
    ),
    wcsModules: z.array(
      z.object({
        name: z.string(),
        fieldsCsv: z.string(),
        fieldCount: z.number().int().nonnegative(),
        indexPatterns: z.array(z.string()),
      }),
    ),
  }),
  skipped: z.array(z.object({ repo: z.string(), reason: z.string() })),
  unknowns: z.array(z.object({ plugin: z.string(), field: z.string(), reason: z.string() })),
  reconciliation: z.array(
    z.object({
      plugin: z.string(),
      field: z.string(),
      status: z.enum(["active", "superseded", "orphaned"]),
      note: z.string(),
      decidedValue: z.unknown().optional(),
      derivedValue: z.unknown().optional(),
      conflict: z.boolean().optional(),
    }),
  ),
});

/**
 * Compile-time guard: every `MatrixJson` the generator can produce must pass
 * the schema. If `types.ts` gains a required field the schema lacks a
 * matching rule for, or narrows one, this line stops compiling.
 */
type AssertAssignable<T extends U, U> = T;
export type _MatrixJsonSatisfiesSchema = AssertAssignable<MatrixJson, z.input<typeof matrixJsonSchema>>;

export type MatrixValidation =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "schema-incompatible"; readonly message: string };

/**
 * Is this a JSON object carrying the schemaVersion this reader understands?
 * Cheap, and safe to run before anything else touches the value.
 */
export function validateMatrixVersion(value: unknown): MatrixValidation {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ok: false, reason: "schema-incompatible", message: "the dataset is not a JSON object" };
  }

  const version = (value as { schemaVersion?: unknown }).schemaVersion;
  if (version !== MATRIX_SCHEMA_VERSION) {
    const found =
      version === undefined
        ? "no schemaVersion (written by an older wazuh-ctx)"
        : `schemaVersion ${JSON.stringify(version)}`;
    return {
      ok: false,
      reason: "schema-incompatible",
      message:
        `dataset has ${found}; this wazuh-ctx reads schemaVersion ${MATRIX_SCHEMA_VERSION} ` +
        "-- regenerate it with this version, or use a matching wazuh-ctx",
    };
  }

  return { ok: true };
}

/** Version AND full shape of an already-parsed dataset. Never throws. */
export function validateMatrixJson(value: unknown): MatrixValidation {
  const version = validateMatrixVersion(value);
  if (!version.ok) return version;

  const parsed = matrixJsonSchema.safeParse(value);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    return { ok: false, reason: "schema-incompatible", message: `dataset does not match schemaVersion ${MATRIX_SCHEMA_VERSION}: ${issues}` };
  }

  return { ok: true };
}
