/**
 * The two long-running commands, `mcp` and `serve`. Unlike the pipeline
 * commands they do not return an artifact: they wire a server out of the
 * dataset and keep it alive, so they stay composition-root code rather than
 * application use cases.
 */

import { join, resolve } from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { AppError } from "../app/errors.ts";
import { cacheRootFor } from "../app/roots.ts";
import { createGitRunner } from "../fetch/git-runner.ts";
import { loadDataset } from "../mcp/dataset.ts";
import type { DocsFetchLike, DocsHttpResponseLike } from "../mcp/docs.ts";
import { resolveRuntimeBackend } from "../mcp/runtime.ts";
import type { RuntimeFetchLike, RuntimeHttpResponseLike } from "../mcp/runtime.ts";
import { buildMcpServer } from "../mcp/server.ts";
import { runStartup } from "../mcp/startup.ts";
import { createTelemetrySink } from "../mcp/telemetry.ts";
import type { Roots } from "../paths.ts";
import { createNodeServeFs } from "../serve/handlers.ts";
import { startServeServer } from "../serve/server.ts";
import { loadSources } from "../sources.ts";
import type { McpCommandOptions, ServeCommandOptions } from "./options.ts";

/**
 * `mcp` — SPEC Phase 3. Wires the startup gate sequence (design "`schema`:
 * the refusal gates run in order") and connects the resulting server over
 * stdio.
 *
 * `mcp` is a long-running server, unlike every other command: once
 * connected, it must keep serving until the client disconnects (stdin
 * closes) or the process is signalled, NOT the instant `server.connect`
 * resolves. `main()` unconditionally does `process.exit(await main())`, so
 * if this function returned right after `connect()`, the process would exit
 * the moment the transport started listening -- before it ever served a
 * request. So this function awaits the transport's own close instead
 * (chained after whatever `server.connect` itself already wired onto
 * `onclose`, never replacing it -- `McpServer` relies on that callback for
 * its own bookkeeping).
 *
 * Refusals (unloadable `sources.yml`, no dataset, a failed startup gate)
 * are `AppError`s, exit 2.
 */
export async function runMcp(options: McpCommandOptions, roots: Roots, clock: () => string): Promise<number> {
  const { ref, outDir, allowRefMismatch, telemetryEnabled, runtimeUrl } = options;

  let sources: Awaited<ReturnType<typeof loadSources>>;
  try {
    sources = await loadSources(roots.dataRoot);
  } catch (error) {
    throw new AppError((error as Error).message);
  }

  const dataset = await loadDataset(outDir, ref);
  if (!dataset.ok) throw new AppError(dataset.message);

  const startup = await runStartup({
    git: createGitRunner(),
    // The ONE place the workspace root is read: where the person is standing,
    // never where the dataset lives.
    cwd: roots.workspaceRoot,
    sources,
    matrix: dataset.matrix,
    allowRefMismatch,
    announce: (world) => {
      console.error(
        `wazuh-ctx mcp: cwd -> ${world.repoName ?? "(no repository recognised)"} -> world: ${world.world}`,
      );
    },
  });

  if (!startup.ok) throw new AppError(startup.message);

  const telemetry = createTelemetrySink({
    enabled: telemetryEnabled,
    // Under the data root, never the workspace: an agent's telemetry must not
    // appear as an untracked `.cache/` inside the consumer's own checkout.
    path: join(cacheRootFor(roots), "mcp-telemetry.jsonl"),
    clock,
  });

  // Real global `fetch`, structurally compatible with `DocsFetchLike` /
  // `RuntimeFetchLike` (both narrowed subsets of WHATWG/Bun `fetch`) --
  // exactly `docs.integration.test.ts`'s own precedent for the same cast.
  const docsTransport: DocsFetchLike = (url, init) =>
    fetch(url, init as RequestInit) as unknown as Promise<DocsHttpResponseLike>;
  const runtimeTransport: RuntimeFetchLike = (url, init) =>
    fetch(url, init as RequestInit) as unknown as Promise<RuntimeHttpResponseLike>;

  // Never throws (runtime.ts's own docblock): "no instance configured" and
  // "instance unreachable" both resolve to `null` here, and `null` is what
  // makes `buildMcpServer` skip registering `runtime` entirely (SPEC
  // "`runtime` absent never blocks `docs` or `schema`").
  const runtimeSnapshot = await resolveRuntimeBackend(
    runtimeTransport,
    runtimeUrl !== undefined ? { url: runtimeUrl } : undefined,
  );

  const server = buildMcpServer({
    dataset,
    clock,
    sources,
    docsTransport,
    telemetry,
    runtimeSnapshot,
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(
    `wazuh-ctx mcp: serving ref ${dataset.matrix.ref} over stdio ` +
      `(runtime ${runtimeSnapshot === null ? "unavailable" : "available"}; ` +
      `telemetry ${telemetryEnabled ? "on" : "off"}).`,
  );

  await new Promise<void>((resolvePromise) => {
    const previousOnClose = transport.onclose;
    transport.onclose = () => {
      previousOnClose?.();
      resolvePromise();
    };
    // The SDK's StdioServerTransport listens for `data` and `error` on stdin
    // but never for `end`, so a client that disconnects (closes our stdin)
    // left this process running forever -- one orphaned server per editor
    // session. EOF on stdin IS the disconnect; close the transport on it,
    // which fires `onclose` above.
    const closeOnEof = (): void => {
      void transport.close();
    };
    process.stdin.once("end", closeOnEof);
    process.stdin.once("close", closeOnEof);
  });

  return 0;
}

/**
 * `wazuh-ctx serve` — the Phase 1.5 inspector (SPEC 1.5.1).
 *
 * Binds 127.0.0.1 only. This is an instrument for the person maintaining the
 * dataset, not a service: the agent consumes the dataset over MCP, and nothing
 * here is meant to be reachable from another machine.
 *
 * The API writes only `decisions.yml`, `annotations.yml` and
 * `decisions.local.yml`, through one allow-list chokepoint, and a save shows
 * its YAML diff before it writes anything. SPEC 1.5.1: the save button does not
 * mutate state, it produces a diff to commit.
 */
export async function runServe(options: ServeCommandOptions, roots: Roots, clock: () => string): Promise<number> {
  const { ref, outDir, port } = options;

  const root = roots.dataRoot;
  const outRoot = resolve(roots.workspaceRoot, outDir);

  // Fail here rather than on the first request: a dashboard that loads and then
  // reports "no dataset" has wasted the reader's attention to say what the
  // command already knew.
  const dataset = await loadDataset(outDir, ref);
  if (!dataset.ok) throw new AppError(dataset.message);

  let server: Awaited<ReturnType<typeof startServeServer>>;
  try {
    server = await startServeServer({
      outRoot,
      ref,
      root,
      port,
      clock,
      telemetryPath: join(cacheRootFor(roots), "mcp-telemetry.jsonl"),
      fs: createNodeServeFs(),
    });
  } catch (error) {
    throw new AppError(`could not bind port ${port} — ${(error as Error).message}`);
  }

  console.log(`wazuh-ctx serve: inspector for ref ${dataset.matrix.ref} at ${server.url}`);
  console.log("  writes are limited to decisions.yml, annotations.yml and decisions.local.yml.");
  console.log("  Ctrl-C to stop.");

  await new Promise<void>((resolvePromise) => {
    const stop = (): void => {
      void server.stop().then(resolvePromise);
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });

  return 0;
}
