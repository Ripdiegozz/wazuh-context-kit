import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { packageRoot, resolveRoots } from "./paths.ts";

const CWD = resolve("/work/consumer-repo");
const PKG = resolve("/opt/pkg/wazuh-context-kit");

function existsOnly(...paths: string[]): (path: string) => Promise<boolean> {
  const set = new Set(paths.map((p) => resolve(p)));
  return async (path) => set.has(resolve(path));
}

describe("resolveRoots", () => {
  test("--data-root wins over everything, resolved against cwd", async () => {
    const roots = await resolveRoots({
      flag: "kit",
      env: { WAZUH_CTX_DATA_ROOT: "/elsewhere" },
      cwd: CWD,
      packageRoot: PKG,
      exists: existsOnly(join(CWD, "sources.yml")),
    });
    expect(roots).toEqual({ dataRoot: join(CWD, "kit"), workspaceRoot: CWD, source: "flag" });
  });

  test("WAZUH_CTX_DATA_ROOT wins over cwd and package", async () => {
    const roots = await resolveRoots({
      env: { WAZUH_CTX_DATA_ROOT: "/elsewhere" },
      cwd: CWD,
      packageRoot: PKG,
      exists: existsOnly(join(CWD, "sources.yml")),
    });
    expect(roots).toEqual({ dataRoot: resolve("/elsewhere"), workspaceRoot: CWD, source: "env" });
  });

  test("an empty WAZUH_CTX_DATA_ROOT is ignored", async () => {
    const roots = await resolveRoots({
      env: { WAZUH_CTX_DATA_ROOT: "" },
      cwd: CWD,
      packageRoot: PKG,
      exists: existsOnly(),
    });
    expect(roots.source).toBe("package");
  });

  test("cwd holding sources.yml is the data root (the maintainer's checkout)", async () => {
    const roots = await resolveRoots({
      env: {},
      cwd: CWD,
      packageRoot: PKG,
      exists: existsOnly(join(CWD, "sources.yml")),
    });
    expect(roots).toEqual({ dataRoot: CWD, workspaceRoot: CWD, source: "cwd" });
  });

  test("otherwise the installed package is the data root; cwd stays the workspace", async () => {
    const roots = await resolveRoots({ env: {}, cwd: CWD, packageRoot: PKG, exists: existsOnly() });
    expect(roots).toEqual({ dataRoot: PKG, workspaceRoot: CWD, source: "package" });
  });
});

describe("packageRoot", () => {
  test("points at the directory holding package.json and the shipped dataset", () => {
    const root = packageRoot();
    expect(existsSync(join(root, "package.json"))).toBe(true);
    expect(existsSync(join(root, "sources.yml"))).toBe(true);
  });
});
