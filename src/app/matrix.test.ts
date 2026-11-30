import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateMatrix } from "./matrix.ts";
import { fakeFetchIo, forbiddenClock, makeDataRoot } from "./test-support.ts";

describe("generateMatrix", () => {
  test("real data: resolvedAt is the OLDEST cache stamp, never the clock; --frozen-time pins generatedAt", async () => {
    const roots = await makeDataRoot([
      { name: "wazuh-dashboard", kind: "platform" },
      { name: "wazuh-dashboard-plugins", kind: "dashboard" },
    ]);
    const outDir = await mkdtemp(join(tmpdir(), "wazuh-ctx-app-out-"));
    try {
      const io = fakeFetchIo({
        stamps: {
          "wazuh-dashboard@5.0.0.fetch.json": JSON.stringify({ ref: "5.0.0", commit: "x", resolvedAt: "2026-03-01T00:00:00Z" }),
          "wazuh-dashboard-plugins@5.0.0.fetch.json": JSON.stringify({ ref: "5.0.0", commit: "y", resolvedAt: "2026-02-01T00:00:00Z" }),
        },
        now: forbiddenClock,
      });
      const result = await generateMatrix(
        { ref: "5.0.0", outDir, frozenTime: "2026-01-01T00:00:00Z", fixtures: false, refresh: false },
        { roots, io, clock: forbiddenClock },
      );
      expect(result.matrix.resolvedAt).toBe("2026-02-01T00:00:00Z");
      expect(result.matrix.meta.generatedAt).toBe("2026-01-01T00:00:00Z");
      expect(result.written).toEqual([join(outDir, "5.0.0", "matrix.json"), join(outDir, "5.0.0", "MATRIX.md")]);
      const onDisk = JSON.parse(await readFile(join(outDir, "5.0.0", "matrix.json"), "utf8")) as { payloadHash: string };
      expect(onDisk.payloadHash).toBe(result.matrix.payloadHash);
    } finally {
      await rm(roots.dataRoot, { recursive: true, force: true });
      await rm(outDir, { recursive: true, force: true });
    }
  });

  test("fixtures without --frozen-time: generatedAt comes from the injected clock", async () => {
    const roots = await makeDataRoot([{ name: "wazuh-dashboard-plugins", kind: "dashboard" }]);
    const outDir = await mkdtemp(join(tmpdir(), "wazuh-ctx-app-out-"));
    try {
      const result = await generateMatrix(
        { ref: "5.0.0", outDir, frozenTime: undefined, fixtures: true, refresh: false },
        { roots, io: fakeFetchIo(), clock: () => "2030-05-05T05:05:05Z" },
      );
      expect(result.matrix.meta.generatedAt).toBe("2030-05-05T05:05:05Z");
      expect(result.matrix.resolvedAt).toBe("2026-09-14T00:00:00Z");
    } finally {
      await rm(roots.dataRoot, { recursive: true, force: true });
      await rm(outDir, { recursive: true, force: true });
    }
  });
});
