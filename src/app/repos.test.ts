import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cacheDirFor } from "../fetch/clone.ts";
import { AppError } from "./errors.ts";
import { fetchSources } from "./repos.ts";
import { FAKE_SHA, fakeFetchIo, makeDataRoot } from "./test-support.ts";

describe("fetchSources (the one load-sources -> fetch step)", () => {
  test("git missing on PATH (spawn ENOENT) becomes an AppError with exit 2", async () => {
    const roots = await makeDataRoot([{ name: "wazuh-dashboard-plugins", kind: "dashboard" }]);
    try {
      const io = fakeFetchIo({
        run: async () => {
          const error = new Error("spawn git ENOENT") as NodeJS.ErrnoException;
          error.code = "ENOENT";
          throw error;
        },
      });
      const outcome = await fetchSources({ ref: "5.0.0", refresh: false }, { roots, io }).then(
        () => null,
        (error: unknown) => error,
      );
      expect(outcome).toBeInstanceOf(AppError);
      expect((outcome as AppError).exitCode).toBe(2);
      expect((outcome as AppError).message).toBe("git not found on PATH (spawn git ENOENT)");
    } finally {
      await rm(roots.dataRoot, { recursive: true, force: true });
    }
  });

  test("any other fetch failure is not reworded: it propagates as-is", async () => {
    const roots = await makeDataRoot([{ name: "wazuh-dashboard-plugins", kind: "dashboard" }]);
    try {
      const boom = new Error("disk on fire");
      const io = fakeFetchIo({
        run: async () => {
          throw boom;
        },
      });
      const outcome = await fetchSources({ ref: "5.0.0", refresh: false }, { roots, io }).then(
        () => null,
        (error: unknown) => error,
      );
      expect(outcome).toBe(boom);
      expect(outcome).not.toBeInstanceOf(AppError);
    } finally {
      await rm(roots.dataRoot, { recursive: true, force: true });
    }
  });

  test("a missing sources.yml is an AppError with exit 2 carrying the loader's message", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wazuh-ctx-app-"));
    try {
      const outcome = await fetchSources(
        { ref: "5.0.0", refresh: false },
        { roots: { dataRoot: dir, workspaceRoot: dir, source: "flag" }, io: fakeFetchIo() },
      ).then(
        () => null,
        (error: unknown) => error,
      );
      expect(outcome).toBeInstanceOf(AppError);
      expect((outcome as AppError).exitCode).toBe(2);
      expect((outcome as AppError).message).toContain("sources.yml");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("fetched repositories become typed targets under <data root>/.cache", async () => {
    const roots = await makeDataRoot([
      { name: "wazuh-dashboard", kind: "platform" },
      { name: "wazuh-dashboard-plugins", kind: "dashboard" },
    ]);
    try {
      const fetched = await fetchSources({ ref: "5.0.0", refresh: false }, { roots, io: fakeFetchIo() });
      const cacheRoot = resolve(roots.dataRoot, ".cache");
      expect(fetched.cacheRoot).toBe(cacheRoot);
      expect(fetched.outcome.skipped).toEqual([]);
      expect(fetched.targets).toEqual([
        { repo: "wazuh-dashboard", repoKind: "platform", dir: cacheDirFor(cacheRoot, "wazuh-dashboard", "5.0.0"), commit: FAKE_SHA },
        {
          repo: "wazuh-dashboard-plugins",
          repoKind: "dashboard",
          dir: cacheDirFor(cacheRoot, "wazuh-dashboard-plugins", "5.0.0"),
          commit: FAKE_SHA,
        },
      ]);
    } finally {
      await rm(roots.dataRoot, { recursive: true, force: true });
    }
  });
});
