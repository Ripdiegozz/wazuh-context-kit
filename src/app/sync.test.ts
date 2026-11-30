import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSkillsCorpus } from "./skills.ts";
import { syncStandards } from "./sync.ts";
import { fakeFetchIo, forbiddenClock, makeDataRoot } from "./test-support.ts";

describe("--frozen-time reaches the shared skills pipeline", () => {
  test("buildSkillsCorpus stamps generatedAt from --frozen-time and never reads the clock", async () => {
    const roots = await makeDataRoot([{ name: "wazuh-dashboard-plugins", kind: "dashboard" }]);
    try {
      const corpus = await buildSkillsCorpus(
        { ref: "5.0.0", refresh: false, frozenTime: "2026-01-01T00:00:00Z" },
        { roots, io: fakeFetchIo(), clock: forbiddenClock },
      );
      expect(corpus.skillsDiff.meta.generatedAt).toBe("2026-01-01T00:00:00Z");
      expect(corpus.targets.map((t) => t.repo)).toEqual(["wazuh-dashboard-plugins"]);
    } finally {
      await rm(roots.dataRoot, { recursive: true, force: true });
    }
  });

  test("buildSkillsCorpus without --frozen-time reads the injected clock", async () => {
    const roots = await makeDataRoot([{ name: "wazuh-dashboard-plugins", kind: "dashboard" }]);
    try {
      const corpus = await buildSkillsCorpus(
        { ref: "5.0.0", refresh: false, frozenTime: undefined },
        { roots, io: fakeFetchIo(), clock: () => "2031-01-01T00:00:00Z" },
      );
      expect(corpus.skillsDiff.meta.generatedAt).toBe("2031-01-01T00:00:00Z");
    } finally {
      await rm(roots.dataRoot, { recursive: true, force: true });
    }
  });

  test("syncStandards with --frozen-time never reads the wall clock (the S4 bug)", async () => {
    const roots = await makeDataRoot([{ name: "wazuh-dashboard-plugins", kind: "dashboard" }]);
    const target = await mkdtemp(join(tmpdir(), "wazuh-ctx-app-sync-"));
    try {
      const result = await syncStandards(
        { repo: "wazuh-dashboard-plugins", target, ref: "5.0.0", refresh: false, frozenTime: "2026-01-01T00:00:00Z" },
        { roots, io: fakeFetchIo(), clock: forbiddenClock },
      );
      expect(result.plan.repo).toBe("wazuh-dashboard-plugins");
      expect(result.target).toBe(target);
    } finally {
      await rm(roots.dataRoot, { recursive: true, force: true });
      await rm(target, { recursive: true, force: true });
    }
  });
});
