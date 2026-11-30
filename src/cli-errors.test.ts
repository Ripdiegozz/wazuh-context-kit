/**
 * The CLI's one error model (S5), observed through the spawned process.
 *
 * Two kinds of failure, and the contract keeps them apart:
 * - a user error the tool can name (an invalid `decisions.yml`, a missing
 *   flag) is ONE line on stderr and its own exit code, never a stack trace;
 * - anything else is a bug: `wazuh-ctx: internal error: <message>`, a hint to
 *   rerun with `WAZUH_CTX_DEBUG=1`, and exit 70 (EX_SOFTWARE) -- never exit 1,
 *   which already means "a gate failed".
 *
 * A bug has no natural trigger by definition (one that did would be fixed), so
 * the internal-error path is driven through the documented test hook
 * `WAZUH_CTX_TEST_INTERNAL_ERROR=1` read in `src/cli.ts`'s top-level path.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO_ROOT = join(import.meta.dir, "..");
const CLI = join(REPO_ROOT, "src", "cli.ts");

/** A stack frame as V8 and JavaScriptCore both print it. */
const STACK_FRAME = /^\s+at /m;

interface RunResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** The parent's env minus the two variables this suite controls explicitly. */
function baseEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (key === "WAZUH_CTX_DEBUG" || key === "WAZUH_CTX_TEST_INTERNAL_ERROR") continue;
    env[key] = value;
  }
  return env;
}

async function runCli(args: readonly string[], cwd: string, extraEnv: Record<string, string> = {}): Promise<RunResult> {
  const child = Bun.spawn([process.execPath, CLI, ...args], {
    cwd,
    env: { ...baseEnv(), ...extraEnv },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, stdout, stderr };
}

function nonEmptyLines(text: string): string[] {
  return text.split(/\r?\n/).filter((line) => line.trim() !== "");
}

const scratch: string[] = [];

afterEach(async () => {
  for (const dir of scratch.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** A data root holding the fixture `sources.yml` and nothing else. */
async function dataRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "wazuh-ctx-cli-errors-"));
  scratch.push(dir);
  await copyFile(join(REPO_ROOT, "fixtures", "sources", "ok", "sources.yml"), join(dir, "sources.yml"));
  return dir;
}

function matrixArgs(root: string): string[] {
  return ["matrix", "--fixtures", "--data-root", root, "--out", join(root, "out"), "--frozen-time", "2026-01-01T00:00:00Z"];
}

describe("an invalid human layer is a user error: exit 2, one line, no stack trace", () => {
  const cases: readonly { name: string; file: string; content: string }[] = [
    { name: "decisions.yml with an entry that fails the schema", file: "decisions.yml", content: "- plugin: 1\n" },
    { name: "decisions.yml that is not valid YAML", file: "decisions.yml", content: "- plugin: [unclosed\n" },
    { name: "decisions.local.yml with an entry that fails the schema", file: "decisions.local.yml", content: "- field: x\n" },
    { name: "annotations.yml with an entry that fails the schema", file: "annotations.yml", content: "- plugin: p\n" },
  ];

  for (const { name, file, content } of cases) {
    test(name, async () => {
      const root = await dataRoot();
      await writeFile(join(root, file), content, "utf8");

      const result = await runCli(matrixArgs(root), root);

      expect(result.code).toBe(2);
      expect(result.stdout).toBe("");
      const lines = nonEmptyLines(result.stderr);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toStartWith("wazuh-ctx matrix: ");
      expect(lines[0]).toContain(file);
      expect(result.stderr).not.toMatch(STACK_FRAME);
      // Refused before anything was written.
      expect(existsSync(join(root, "out"))).toBe(false);
    });
  }
});

describe("an unexpected error is a bug: exit 70, never 1", () => {
  test("prints `internal error` and the WAZUH_CTX_DEBUG hint, without a stack trace", async () => {
    const root = await dataRoot();

    const result = await runCli(matrixArgs(root), root, { WAZUH_CTX_TEST_INTERNAL_ERROR: "1" });

    expect(result.code).toBe(70);
    expect(result.stdout).toBe("");
    const lines = nonEmptyLines(result.stderr);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toStartWith("wazuh-ctx: internal error: ");
    expect(lines[0]).toContain("WAZUH_CTX_TEST_INTERNAL_ERROR");
    expect(lines[1]).toContain("WAZUH_CTX_DEBUG=1");
    expect(result.stderr).not.toMatch(STACK_FRAME);
    expect(existsSync(join(root, "out"))).toBe(false);
  });

  test("with WAZUH_CTX_DEBUG=1 the stack trace is printed too", async () => {
    const root = await dataRoot();

    const result = await runCli(matrixArgs(root), root, {
      WAZUH_CTX_TEST_INTERNAL_ERROR: "1",
      WAZUH_CTX_DEBUG: "1",
    });

    expect(result.code).toBe(70);
    expect(result.stdout).toBe("");
    expect(nonEmptyLines(result.stderr)[0]).toStartWith("wazuh-ctx: internal error: ");
    expect(result.stderr).toMatch(STACK_FRAME);
  });
});

describe("--help documents the exit codes and the debug variable", () => {
  test("EXIT CODES lists 0, 1, 2, 64 and 70; ENVIRONMENT lists WAZUH_CTX_DEBUG", async () => {
    const result = await runCli(["--help"], REPO_ROOT);

    expect(result.code).toBe(0);
    const exitCodes = result.stdout.split("EXIT CODES")[1]?.split("ENVIRONMENT")[0] ?? "";
    for (const code of ["0", "1", "2", "64", "70"]) {
      expect(exitCodes).toMatch(new RegExp(`^\\s+${code}\\s`, "m"));
    }
    expect(result.stdout.split("ENVIRONMENT")[1] ?? "").toContain("WAZUH_CTX_DEBUG");
  });
});
