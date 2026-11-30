/**
 * Loading the human layers from disk. The only I/O in src/decisions/.
 *
 * Kept separate from apply.ts so the overlay logic stays pure and testable
 * without a filesystem (SPEC 6.1).
 */

import { readFile } from "node:fs/promises";
import { parse as parseYaml } from "yaml";
import {
  type Annotation,
  type Decision,
  parseAnnotations,
  parseDecisions,
} from "./schema.ts";

/**
 * An absent file is an empty layer. Every other failure names the file it
 * came from, on one line: the YAML parser's own message spans several lines
 * (a code frame) and never says which file it was reading, which is the one
 * thing the person fixing it needs first.
 */
async function readYamlIfPresent(path: string, label: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`${label}: cannot be read — ${(error as Error).message}`);
  }
  try {
    return parseYaml(text);
  } catch (error) {
    // First line only, without the colon that introduces the dropped code frame.
    const firstLine = ((error as Error).message.split(/\r?\n/)[0] ?? "").replace(/:\s*$/, "");
    throw new Error(`${label}: invalid YAML — ${firstLine || "unknown"}`);
  }
}

export interface LoadedLayers {
  decisions: Decision[];
  annotations: Annotation[];
  /** Handles overridden by decisions.local.yml, for `overlay: "local"` marking. */
  localOverrides: Set<string>;
}

/**
 * decisions.local.yml is the escape hatch (SPEC 5.3). It is gitignored, and
 * every cell it touches must be served marked -- never silently.
 *
 * Throws a plain `Error` whose one-line message names the offending file and,
 * for a schema failure, the entry and field; the application layer turns it
 * into the CLI's exit 2.
 */
export async function loadHumanLayers(root: string): Promise<LoadedLayers> {
  const shared = parseDecisions(
    await readYamlIfPresent(`${root}/decisions.yml`, "decisions.yml"),
    "decisions.yml",
  );
  const local = parseDecisions(
    await readYamlIfPresent(`${root}/decisions.local.yml`, "decisions.local.yml"),
    "decisions.local.yml",
  );
  const annotations = parseAnnotations(
    await readYamlIfPresent(`${root}/annotations.yml`, "annotations.yml"),
    "annotations.yml",
  );

  const localOverrides = new Set(local.map((d) => `${d.plugin}::${d.field}`));

  // Local entries are applied last so they win over the shared layer.
  return { decisions: [...shared, ...local], annotations, localOverrides };
}
