import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/**
 * Where running cores leave their discovery files: a private folder of the
 * user's (`~/.synapse/run`, mode 0700), outside every repository. It used to
 * be `<repo>/.synapse/core.json`, two folders up from every agent's worktree,
 * where an agent's own tools could read the core's full-access token.
 */
export function synapseRunDir(): string {
  return path.join(os.homedir(), ".synapse", "run");
}

/** The discovery file of the core serving `repoRoot`. */
export function discoveryPath(repoRoot: string): string {
  let root = path.resolve(repoRoot);
  try {
    root = fs.realpathSync.native(root);
  } catch {
    /* not there: as given */
  }
  return path.join(synapseRunDir(), `${createHash("sha1").update(root).digest("hex").slice(0, 16)}.json`);
}
