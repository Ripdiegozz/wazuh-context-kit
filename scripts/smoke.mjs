#!/usr/bin/env node
/**
 * Smoke test of the BUILT CLI under Node — the runtime consumers actually get.
 *
 *   node scripts/smoke.mjs [path/to/dist/cli.js]
 *
 * Each check runs from an empty temporary cwd, the way a consumer runs the
 * tool from their own checkout, so it also proves the packaged dataset is
 * found through the data root (src/paths.ts) and nothing is written to cwd.
 *
 * 1. `--version` matches package.json.
 * 2. `mcp`: a real MCP handshake over stdio (initialize -> resources/list),
 *    then stdin EOF must end the process with exit 0.
 * 3. `serve --port 0`: GET /api/matrix answers 200 with the dataset.
 */

import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cli = resolve(process.argv[2] ?? join(root, "dist", "cli.js"));
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const TIMEOUT_MS = 20_000;

function fail(message) {
  console.error(`smoke: FAIL — ${message}`);
  process.exit(1);
}

function withTimeout(promise, what, child) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        child?.kill();
        reject(new Error(`${what} timed out after ${TIMEOUT_MS} ms`));
      }, TIMEOUT_MS);
    }),
  ]).finally(() => clearTimeout(timer));
}

function freshCwd() {
  return mkdtempSync(join(tmpdir(), "wazuh-ctx-smoke-"));
}

function assertCwdUntouched(cwd, what) {
  const entries = readdirSync(cwd);
  if (entries.length > 0) fail(`${what} wrote into the consumer cwd: ${entries.join(", ")}`);
}

async function checkVersion() {
  const cwd = freshCwd();
  try {
    const child = spawn(process.execPath, [cli, "--version"], { cwd });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    const code = await withTimeout(new Promise((r) => child.on("close", r)), "--version", child);
    if (code !== 0) fail(`--version exited ${code}`);
    if (out.trim() !== pkg.version) fail(`--version printed '${out.trim()}', package.json says '${pkg.version}'`);
    console.log(`smoke: --version ${out.trim()}`);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

async function checkMcp() {
  const cwd = freshCwd();
  try {
    const child = spawn(process.execPath, [cli, "mcp", "--no-telemetry"], { cwd, stdio: ["pipe", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (d) => (stderr += d));
    const closed = new Promise((r) => child.on("close", r));

    let buffer = "";
    const pending = new Map();
    child.stdout.on("data", (d) => {
      buffer += d;
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        const message = JSON.parse(line);
        pending.get(message.id)?.(message);
      }
    });

    const call = (id, method, params) =>
      withTimeout(
        new Promise((resolveCall) => {
          pending.set(id, resolveCall);
          child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
        }),
        `mcp ${method}`,
        child,
      );

    const init = await call(1, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "wazuh-ctx-smoke", version: "0" },
    }).catch((error) => fail(`${error.message}\n${stderr}`));
    if (!init.result?.serverInfo) fail(`initialize returned no serverInfo: ${JSON.stringify(init)}\n${stderr}`);

    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    const listed = await call(2, "resources/list", {}).catch((error) => fail(`${error.message}\n${stderr}`));
    const uris = (listed.result?.resources ?? []).map((r) => r.uri);
    if (uris.length === 0) fail(`resources/list returned no resources: ${JSON.stringify(listed)}`);

    child.stdin.end();
    const code = await withTimeout(closed, "mcp exit on stdin EOF", child).catch((error) => fail(error.message));
    if (code !== 0) fail(`mcp exited ${code} after stdin EOF\n${stderr}`);
    assertCwdUntouched(cwd, "mcp");
    console.log(`smoke: mcp ${init.result.serverInfo.name} — resources: ${uris.join(", ")}`);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

async function checkServe() {
  const cwd = freshCwd();
  const child = spawn(process.execPath, [cli, "serve", "--port", "0"], { cwd, stdio: ["ignore", "pipe", "pipe"] });
  try {
    let stdout = "";
    let stderr = "";
    child.stderr.on("data", (d) => (stderr += d));
    const url = await withTimeout(
      new Promise((resolveUrl, rejectUrl) => {
        child.stdout.on("data", (d) => {
          stdout += d;
          const match = /at (http:\/\/127\.0\.0\.1:\d+\/)/.exec(stdout);
          if (match) resolveUrl(match[1]);
        });
        child.on("close", (code) => rejectUrl(new Error(`serve exited ${code} before listening\n${stderr}`)));
      }),
      "serve startup",
      child,
    ).catch((error) => fail(error.message));

    const response = await fetch(`${url}api/matrix`);
    if (response.status !== 200) fail(`GET /api/matrix answered ${response.status}`);
    const body = await response.json();
    if (typeof body.matrix?.ref !== "string") fail(`GET /api/matrix carried no matrix.ref`);
    assertCwdUntouched(cwd, "serve");
    console.log(`smoke: serve ${url} — matrix ref ${body.matrix.ref}`);
  } finally {
    // Wait for the process to be gone before removing its cwd: Windows refuses
    // to delete a directory a live process is standing in.
    const gone = child.exitCode !== null ? Promise.resolve() : new Promise((r) => child.once("close", r));
    child.kill();
    await gone;
    rmSync(cwd, { recursive: true, force: true });
  }
}

await checkVersion();
await checkMcp();
await checkServe();
console.log("smoke: OK");
