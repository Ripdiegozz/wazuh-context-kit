/**
 * `startServeServer` — the HTTP wiring for `wazuh-ctx serve` (SPEC 1.5.1).
 *
 * A thin adapter over `./handlers.ts`, mirroring `src/mcp/server.ts`'s own
 * description of itself: the actual logic lives one layer down, already
 * tested directly; this module only turns an HTTP request into a handler
 * call and a handler result into an HTTP response.
 *
 * Built on `node:http`, not `Bun.serve`: the shipped CLI runs on Node >= 22,
 * where `Bun` does not exist, so the previous adapter made `serve` a
 * ReferenceError for every installed user.
 *
 * Two hard requirements, both load-bearing (task brief):
 * - Binds to `127.0.0.1` ONLY, never `0.0.0.0` -- this is a local inspector
 *   for the person maintaining the dataset, not a service exposed to the
 *   network.
 * - Never sends `Access-Control-Allow-Origin: *` (or any CORS header at
 *   all): nothing here needs to be reachable from an arbitrary origin.
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  createServeHandlers,
  type PostAnnotationsRequest,
  type PostDecisionsRequest,
  type ServeHandlersOptions,
} from "./handlers.ts";

const BIND_HOSTNAME = "127.0.0.1";

/** Far above any real decisions.yml edit; a guard against an unbounded body, not a quota. */
const MAX_BODY_BYTES = 1024 * 1024;

export interface StartServeServerOptions extends ServeHandlersOptions {
  /** `0` picks a free port (used by tests); a caller running `wazuh-ctx serve` passes a fixed one. */
  readonly port?: number;
}

export interface RunningServeServer {
  readonly hostname: string;
  readonly port: number;
  /** Base URL, always ending in `/`, e.g. `http://127.0.0.1:54321/`. */
  readonly url: string;
  stop(): Promise<void>;
}

interface RouteResult {
  readonly status: number;
  readonly body: unknown;
}

class BadRequest extends Error {}

function sendJson(response: ServerResponse, result: RouteResult): void {
  const payload = JSON.stringify(result.body);
  response.writeHead(result.status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
  });
  response.end(payload);
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new BadRequest(`request body exceeds ${MAX_BODY_BYTES} bytes`);
    chunks.push(buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new BadRequest("request body is not valid JSON");
  }
}

export async function startServeServer(options: StartServeServerOptions): Promise<RunningServeServer> {
  const handlers = createServeHandlers(options);

  async function route(request: IncomingMessage): Promise<RouteResult> {
    const url = new URL(request.url ?? "/", `http://${BIND_HOSTNAME}`);
    const method = request.method ?? "GET";

    if (method === "GET" && url.pathname === "/api/matrix") return handlers.getMatrix();
    if (method === "GET" && url.pathname === "/api/unknowns") return handlers.getUnknowns();
    if (method === "GET" && url.pathname === "/api/crosscheck") return handlers.getCrosscheck();
    if (method === "GET" && url.pathname === "/api/decisions") {
      return handlers.getDecisions(url.searchParams.get("target") ?? undefined);
    }
    if (method === "GET" && url.pathname === "/api/annotations") return handlers.getAnnotations();
    if (method === "POST" && url.pathname === "/api/decisions") {
      return handlers.postDecisions((await readJsonBody(request)) as PostDecisionsRequest);
    }
    if (method === "POST" && url.pathname === "/api/annotations") {
      return handlers.postAnnotations((await readJsonBody(request)) as PostAnnotationsRequest);
    }

    return { status: 404, body: { error: "not-found", message: `no route for ${method} ${url.pathname}` } };
  }

  const server = createServer((request, response) => {
    route(request).then(
      (result) => sendJson(response, result),
      (error: unknown) => {
        if (error instanceof BadRequest) {
          sendJson(response, { status: 400, body: { error: "bad-request", message: error.message } });
          return;
        }
        sendJson(response, {
          status: 500,
          body: { error: "internal", message: (error as Error).message ?? String(error) },
        });
      },
    );
  });

  await new Promise<void>((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.listen(options.port ?? 0, BIND_HOSTNAME, () => {
      server.off("error", rejectPromise);
      resolvePromise();
    });
  });

  const address = server.address() as AddressInfo;

  return {
    hostname: address.address,
    port: address.port,
    url: `http://${address.address}:${address.port}/`,
    stop() {
      return new Promise<void>((resolvePromise) => {
        server.close(() => resolvePromise());
        server.closeAllConnections();
      });
    },
  };
}
