import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { allFacts } from "../../fixtures/facts.ts";
import { buildMatrix } from "./build.ts";
import { verifyPayloadHash } from "./hash.ts";
import { MATRIX_SCHEMA_VERSION, validateMatrixJson, validateMatrixVersion } from "./schema.ts";

const REPO_ROOT = join(import.meta.dir, "..", "..");

function fixtureMatrix() {
  return buildMatrix({
    ref: "5.0.0",
    facts: allFacts,
    resolvedRefs: { "wazuh-dashboard-plugins": "5157de35" },
    resolvedAt: "2026-01-01T00:00:00Z",
    generatedAt: "2026-01-01T00:00:00Z",
    tool: "wazuh-ctx@test",
  });
}

describe("matrix.json contract", () => {
  test("buildMatrix writes the current schemaVersion first and passes its own schema", () => {
    const matrix = fixtureMatrix();
    expect(Object.keys(matrix)[0]).toBe("schemaVersion");
    expect(matrix.schemaVersion).toBe(MATRIX_SCHEMA_VERSION);
    expect(validateMatrixJson(JSON.parse(JSON.stringify(matrix)))).toEqual({ ok: true });
  });

  test("the committed dataset passes the schema", () => {
    const committed = JSON.parse(readFileSync(join(REPO_ROOT, "out", "5.0.0", "matrix.json"), "utf8"));
    expect(validateMatrixJson(committed)).toEqual({ ok: true });
  });

  test("schemaVersion is part of the hashed payload: editing it breaks the seal", () => {
    const matrix = fixtureMatrix();
    expect(verifyPayloadHash(matrix).ok).toBe(true);
    const edited = { ...matrix, schemaVersion: 2 } as unknown as typeof matrix;
    expect(verifyPayloadHash(edited).ok).toBe(false);
  });

  test("non-objects and arrays are refused without throwing", () => {
    for (const value of [null, 42, "x", []]) {
      const result = validateMatrixVersion(value);
      expect(result.ok).toBe(false);
    }
  });
});
