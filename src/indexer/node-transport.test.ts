import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createNodeTransport, type NodeRequestFn } from "./node-transport.ts";

let server: Server;
let base: string;
const seen: { method?: string | undefined; authorization?: string | undefined } = {};

beforeAll(async () => {
  server = createServer((request, response) => {
    seen.method = request.method;
    seen.authorization = request.headers.authorization;
    if (request.url === "/slow") return; // never answers: exercises the abort path
    if (request.url === "/missing") {
      response.writeHead(404, { "content-type": "application/json" });
      response.end("{}");
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ok: true, path: request.url }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("createNodeTransport over a real socket", () => {
  test("sends a GET with the given headers and parses the JSON body", async () => {
    const transport = createNodeTransport();
    const response = await transport(`${base}/_cat/indices`, {
      method: "GET",
      headers: { authorization: "Basic abc" },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, path: "/_cat/indices" });
    expect(seen).toEqual({ method: "GET", authorization: "Basic abc" });
  });

  test("a non-2xx status is returned, not thrown", async () => {
    const response = await createNodeTransport()(`${base}/missing`, { method: "GET", headers: {} });
    expect(response.status).toBe(404);
  });

  test("an aborted signal rejects with an abort-class error", async () => {
    const request = createNodeTransport()(`${base}/slow`, {
      method: "GET",
      headers: {},
      signal: AbortSignal.timeout(100),
    });
    await expect(request).rejects.toMatchObject({ name: expect.stringMatching(/AbortError|TimeoutError/) });
  });

  test("a refused connection rejects with the system error code", async () => {
    // Port 9 (discard) on loopback is closed on any normal machine.
    await expect(createNodeTransport()("http://127.0.0.1:9/", { method: "GET", headers: {} })).rejects.toMatchObject({
      code: "ECONNREFUSED",
    });
  });
});

describe("createNodeTransport TLS option", () => {
  function recordingHttps(): { fn: NodeRequestFn; options: Record<string, unknown>[] } {
    const options: Record<string, unknown>[] = [];
    const fn = ((url: URL, opts: Record<string, unknown>) => {
      options.push({ host: url.host, ...opts });
      // A request object that fails immediately, so nothing touches the network.
      const fake = {
        on(event: string, handler: (error: Error) => void) {
          if (event === "error") queueMicrotask(() => handler(Object.assign(new Error("stub"), { code: "STUB" })));
          return fake;
        },
        end() {},
      };
      return fake;
    }) as unknown as NodeRequestFn;
    return { fn, options };
  }

  test("skip-verify reaches the https request as rejectUnauthorized: false", async () => {
    const https = recordingHttps();
    const transport = createNodeTransport({ https: https.fn });
    await transport("https://indexer.example:9200/", {
      method: "GET",
      headers: {},
      tls: { rejectUnauthorized: false },
    }).catch(() => undefined);
    expect(https.options[0]).toMatchObject({ host: "indexer.example:9200", rejectUnauthorized: false });
  });

  test("without the option, certificates are verified", async () => {
    const https = recordingHttps();
    await createNodeTransport({ https: https.fn })("https://indexer.example:9200/", {
      method: "GET",
      headers: {},
    }).catch(() => undefined);
    expect(https.options[0]).toMatchObject({ rejectUnauthorized: true });
  });
});
