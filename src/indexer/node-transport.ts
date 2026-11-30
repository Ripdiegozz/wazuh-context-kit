/**
 * The real `FetchLike` for `fetchClusterState`, on `node:http` / `node:https`.
 *
 * Why not global `fetch`: the per-request TLS override (design decision 5,
 * `--indexer-skip-tls-verify`) was written against Bun's non-standard
 * `fetch(url, { tls: { rejectUnauthorized } })`. Node's `fetch` silently
 * ignores that key, so on the shipped Node runtime the flag did nothing and a
 * self-signed indexer stayed unreachable. `https.request` takes
 * `rejectUnauthorized` per request on every runtime, and it stays scoped to
 * this one request -- never `NODE_TLS_REJECT_UNAUTHORIZED`, which is
 * process-global.
 *
 * Errors are the request's own system errors (`code` on the error itself,
 * e.g. `DEPTH_ZERO_SELF_SIGNED_CERT`, `ECONNREFUSED`), which is the flat
 * shape `classifyTransportError` already reads first.
 */

import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { FetchLike, HttpResponseLike } from "./types.ts";

export type NodeRequestFn = typeof httpsRequest;

export interface NodeTransportDeps {
  readonly http?: NodeRequestFn;
  readonly https?: NodeRequestFn;
}

export function createNodeTransport(deps: NodeTransportDeps = {}): FetchLike {
  const http = deps.http ?? (httpRequest as unknown as NodeRequestFn);
  const https = deps.https ?? httpsRequest;

  return (rawUrl, init) =>
    new Promise<HttpResponseLike>((resolvePromise, rejectPromise) => {
      const url = new URL(rawUrl);
      const isHttps = url.protocol === "https:";
      const send = isHttps ? https : http;

      const options = {
        method: init.method,
        headers: { accept: "application/json", ...init.headers },
        ...(init.signal ? { signal: init.signal } : {}),
        ...(isHttps ? { rejectUnauthorized: init.tls?.rejectUnauthorized ?? true } : {}),
      };

      const request = send(url, options, (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("error", rejectPromise);
        response.on("end", () => {
          const body = Buffer.concat(chunks).toString("utf8");
          resolvePromise({
            status: response.statusCode ?? 0,
            json: async () => JSON.parse(body) as unknown,
          });
        });
      });

      request.on("error", rejectPromise);
      request.end();
    });
}
