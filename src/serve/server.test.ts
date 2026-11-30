/**
 * Tests for the HTTP wiring (`wazuh-ctx serve`, SPEC 1.5.1). Binds to
 * `127.0.0.1` only (never `0.0.0.0`) and never sends
 * `Access-Control-Allow-Origin: *`.
 *
 * Strict TDD: written before `server.ts` exists.
 */

import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNodeServeFs } from "./handlers.ts";
import { startServeServer } from "./server.ts";

const REPO_ROOT = join(import.meta.dir, "..", "..");
const REAL_OUT_ROOT = join(REPO_ROOT, "out");
const REF = "5.0.0";

function makeServer(root: string) {
  return startServeServer({
    outRoot: REAL_OUT_ROOT,
    ref: REF,
    root,
    clock: () => "2026-09-17T12:00:00.000Z",
    telemetryPath: join(root, "telemetry.jsonl"),
    fs: createNodeServeFs(),
    port: 0,
  });
}

describe("startServeServer", () => {
  test("binds to 127.0.0.1 only, never 0.0.0.0", async () => {
    const server = await makeServer(REPO_ROOT);
    try {
      expect(server.hostname).toBe("127.0.0.1");
    } finally {
      await server.stop();
    }
  });

  test("GET /api/matrix serves the fixture dataset", async () => {
    const server = await makeServer(REPO_ROOT);
    try {
      const response = await fetch(`${server.url}api/matrix`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as { matrix: { ref: string } };
      expect(body.matrix.ref).toBe(REF);
    } finally {
      await server.stop();
    }
  });

  test("GET /api/unknowns serves the telemetry-ordered work queue", async () => {
    const server = await makeServer(REPO_ROOT);
    try {
      const response = await fetch(`${server.url}api/unknowns`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as { unknowns: unknown[] };
      expect(Array.isArray(body.unknowns)).toBe(true);
    } finally {
      await server.stop();
    }
  });

  test("GET /api/crosscheck serves the bipartite view", async () => {
    const server = await makeServer(REPO_ROOT);
    try {
      const response = await fetch(`${server.url}api/crosscheck`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as { orphans: unknown };
      expect(body.orphans).toBeDefined();
    } finally {
      await server.stop();
    }
  });

  test("GET /api/decisions serves the current parsed decisions.yml entries", async () => {
    const server = await makeServer(REPO_ROOT);
    try {
      const response = await fetch(`${server.url}api/decisions`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as { target: string; entries: unknown[] };
      expect(body.target).toBe("decisions.yml");
      expect(Array.isArray(body.entries)).toBe(true);
    } finally {
      await server.stop();
    }
  });

  test("GET /api/decisions?target=decisions.local.yml serves the local overlay", async () => {
    const server = await makeServer(REPO_ROOT);
    try {
      const response = await fetch(`${server.url}api/decisions?target=decisions.local.yml`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as { target: string; entries: unknown[] };
      expect(body.target).toBe("decisions.local.yml");
    } finally {
      await server.stop();
    }
  });

  test("GET /api/annotations serves the current parsed annotations.yml entries", async () => {
    const server = await makeServer(REPO_ROOT);
    try {
      const response = await fetch(`${server.url}api/annotations`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as { target: string; entries: unknown[] };
      expect(body.target).toBe("annotations.yml");
      expect(Array.isArray(body.entries)).toBe(true);
    } finally {
      await server.stop();
    }
  });

  test("POST /api/decisions in preview mode never sets Access-Control-Allow-Origin: *", async () => {
    const server = await makeServer(REPO_ROOT);
    try {
      const response = await fetch(`${server.url}api/decisions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ target: "decisions.yml", confirm: false, entries: [] }),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("access-control-allow-origin")).not.toBe("*");
    } finally {
      await server.stop();
    }
  });

  test("a POST body that is not JSON answers 400, never 500", async () => {
    const server = await makeServer(REPO_ROOT);
    try {
      const response = await fetch(`${server.url}api/decisions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not json",
      });
      expect(response.status).toBe(400);
      const body = (await response.json()) as { error: string };
      expect(body.error).toBe("bad-request");
    } finally {
      await server.stop();
    }
  });

  describe("a JSON body that does not validate is the client's fault: 400 bad-request, never 500", () => {
    const cases: readonly { name: string; path: string; body: unknown; mentions?: string }[] = [
      {
        name: "decisions entries that fail the schema",
        path: "api/decisions",
        body: { target: "decisions.yml", confirm: false, entries: [{ plugin: 1 }] },
        mentions: "decisions (request body)",
      },
      {
        name: "annotations entries that fail the schema",
        path: "api/annotations",
        body: { target: "annotations.yml", confirm: false, entries: [{ plugin: "p" }] },
        mentions: "annotations (request body)",
      },
      { name: "a body that is JSON null", path: "api/decisions", body: null },
      { name: "a body that is a JSON array", path: "api/annotations", body: [] },
      { name: "a target that is not a string", path: "api/decisions", body: { target: 42, entries: [] } },
    ];

    for (const { name, path, body, mentions } of cases) {
      test(name, async () => {
        const server = await makeServer(REPO_ROOT);
        try {
          const response = await fetch(`${server.url}${path}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          });
          expect(response.status).toBe(400);
          const payload = (await response.json()) as { error: string; message: string };
          expect(payload.error).toBe("bad-request");
          expect(payload.message.length).toBeGreaterThan(0);
          if (mentions !== undefined) expect(payload.message).toContain(mentions);
        } finally {
          await server.stop();
        }
      });
    }
  });

  describe("GET /api/matrix: only an absent dataset is a 404; an unusable one is a 500 named by its refusal", () => {
    async function withOutRoot(matrixJson: string | undefined, fn: (outRoot: string) => Promise<void>): Promise<void> {
      const outRoot = await mkdtemp(join(tmpdir(), "wazuh-ctx-serve-out-"));
      try {
        if (matrixJson !== undefined) {
          await mkdir(join(outRoot, REF), { recursive: true });
          await writeFile(join(outRoot, REF, "matrix.json"), matrixJson, "utf8");
        }
        await fn(outRoot);
      } finally {
        await rm(outRoot, { recursive: true, force: true });
      }
    }

    async function realMatrixWith(patch: Record<string, unknown>): Promise<string> {
      const real = JSON.parse(await readFile(join(REAL_OUT_ROOT, REF, "matrix.json"), "utf8")) as Record<string, unknown>;
      return JSON.stringify({ ...real, ...patch });
    }

    const cases: readonly { reason: string; status: number; content: () => Promise<string | undefined> }[] = [
      { reason: "absent", status: 404, content: async () => undefined },
      { reason: "malformed", status: 500, content: async () => "{not json" },
      { reason: "schema-incompatible", status: 500, content: async () => JSON.stringify({ schemaVersion: 999 }) },
      {
        reason: "hash-mismatch",
        status: 500,
        content: () => realMatrixWith({ payloadHash: `sha256:${"0".repeat(64)}` }),
      },
    ];

    for (const { reason, status, content } of cases) {
      test(`${reason} -> ${status} { error: "${reason}" }`, async () => {
        await withOutRoot(await content(), async (outRoot) => {
          const server = await startServeServer({
            outRoot,
            ref: REF,
            root: REPO_ROOT,
            clock: () => "2026-09-17T12:00:00.000Z",
            telemetryPath: join(outRoot, "telemetry.jsonl"),
            fs: createNodeServeFs(),
            port: 0,
          });
          try {
            const response = await fetch(`${server.url}api/matrix`);
            expect(response.status).toBe(status);
            const payload = (await response.json()) as { error: string; message: string };
            expect(payload.error).toBe(reason);
            expect(payload.message).toContain("matrix.json");
          } finally {
            await server.stop();
          }
        });
      });
    }
  });

  test("stop() releases the port", async () => {
    const server = await makeServer(REPO_ROOT);
    await server.stop();
    await expect(fetch(`${server.url}api/matrix`)).rejects.toThrow();
  });

  test("an unknown route answers 404", async () => {
    const server = await makeServer(REPO_ROOT);
    try {
      const response = await fetch(`${server.url}api/does-not-exist`);
      expect(response.status).toBe(404);
    } finally {
      await server.stop();
    }
  });
});
