import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/**
 * OS-level confinement of an agent's process, so the agent's own tools (its
 * shell, its edit tool) cannot write outside its worktree. Synapse's policy
 * only covers what goes through Synapse; this covers the rest.
 *
 * The agent can read everything it could before and keeps the network (it
 * needs its API). It can write only to:
 *   - its worktree, and its own part of the repository's .git (objects, its
 *     worktree's admin folder, its own branch), so `git commit` works;
 *   - its Synapse home (~/.synapse/agents/<hash>), temp folders, and caches
 *     agent CLIs need (~/.npm, ~/.cache);
 *   - the agent CLIs' own state (~/.claude, ~/.claude.json, ~/.gemini,
 *     ~/.codex), except their settings, hooks, commands, skills and plugins,
 *     which stay read-only: a hook planted there would run unconfined the
 *     next time the person used that CLI.
 *
 * It cannot read ~/.synapse, where the core's full-access token and the other
 * agents' connection files are, except its own Synapse home.
 *
 * Linux: bubblewrap (`bwrap`). macOS: Seatbelt (`sandbox-exec`). Windows: none.
 */

export type SandboxMode = "auto" | "on" | "off";

export interface SandboxSpec {
  repoRoot: string;
  worktree: string;
  agentHome: string;
  /** Extra writable paths from the person's own config. */
  writable?: string[];
}

export type SandboxKind = "bwrap" | "seatbelt";

let probed: SandboxKind | null | undefined;

/** Which sandbox works on this machine, if any (checked once by running it). */
export function sandboxAvailable(): SandboxKind | null {
  if (probed !== undefined) return probed;
  probed = null;
  if (process.platform === "linux") {
    const r = spawnSync("bwrap", ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "true"], { stdio: "ignore", timeout: 10_000 });
    if (r.status === 0) probed = "bwrap";
  } else if (process.platform === "darwin") {
    const r = spawnSync("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"], { stdio: "ignore", timeout: 10_000 });
    if (r.status === 0) probed = "seatbelt";
  }
  return probed;
}

/** Why there is no sandbox here, and what to do, for the person. */
export function sandboxMissingReason(): string {
  if (process.platform === "linux") {
    return "bubblewrap (bwrap) is not installed or cannot create a user namespace here. Install it (e.g. `apt install bubblewrap`); on Ubuntu 24.04 and later, AppArmor also has to allow it.";
  }
  if (process.platform === "darwin") return "sandbox-exec did not run.";
  return `there is no agent sandbox on ${process.platform} yet.`;
}

const real = (p: string): string => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
/** Like `real` for a file that may not be there yet: its folder decides. */
const realEvenIfMissing = (p: string): string => (fs.existsSync(p) ? real(p) : path.join(real(path.dirname(p)), path.basename(p)));
const exists = (p: string): boolean => fs.existsSync(p);

/** The paths an agent may write, those inside them that stay read-only, and those it cannot read. */
export function sandboxPaths(spec: SandboxSpec): { writable: string[]; readOnly: string[]; hidden: string[] } {
  const home = os.homedir();
  const gitDir = path.join(spec.repoRoot, ".git");
  const writable: string[] = [spec.worktree, spec.agentHome, os.tmpdir(), "/tmp", "/var/tmp", path.join(home, ".npm"), path.join(home, ".cache")];
  const readOnly: string[] = [];
  if (exists(gitDir) && fs.statSync(gitDir).isDirectory()) {
    writable.push(path.join(gitDir, "objects"));
    const admin = worktreeAdminDir(spec.worktree);
    if (admin) {
      writable.push(admin);
      // Which .git the worktree belongs to: Synapse and the person's editor run git
      // here unconfined, and git runs programs its config names (core.fsmonitor).
      const own = path.join(admin, "config.worktree"); // read when extensions.worktreeConfig is on
      if (!exists(own)) fs.writeFileSync(own, "");
      readOnly.push(path.join(spec.worktree, ".git"), path.join(admin, "commondir"), path.join(admin, "gitdir"), own);
    }
    const branch = currentBranchRef(admin);
    if (branch) {
      writable.push(path.join(gitDir, path.dirname(branch)));
      writable.push(path.join(gitDir, "logs", path.dirname(branch)));
    }
  }
  for (const d of [".claude", ".gemini", ".codex"]) {
    const dir = path.join(home, d);
    writable.push(dir);
    for (const f of ["settings.json", "settings.local.json", "CLAUDE.md", "GEMINI.md", "AGENTS.md", "config.toml", "hooks", "commands", "agents", "skills", "plugins"]) {
      readOnly.push(path.join(dir, f));
    }
  }
  writable.push(path.join(home, ".claude.json"));
  writable.push(...(spec.writable ?? []));
  // The main checkout, Synapse's own state and git's config and hooks stay read-only
  // even when the repository is under a writable folder such as /tmp.
  readOnly.push(spec.repoRoot);
  const hidden = [path.join(home, ".synapse")];
  return { writable: [...new Set(writable.filter(exists).map(real))], readOnly: [...new Set(readOnly.map(realEvenIfMissing))], hidden: hidden.filter(exists).map(real) };
}

/** The worktree's folder in the repository's .git (from its `.git` file). */
function worktreeAdminDir(worktree: string): string | undefined {
  try {
    const m = /^gitdir: (.+)$/m.exec(fs.readFileSync(path.join(worktree, ".git"), "utf8"));
    return m ? path.resolve(worktree, m[1]!.trim()) : undefined;
  } catch {
    return undefined;
  }
}

/** The branch the worktree has checked out, as "refs/heads/…", if any. */
function currentBranchRef(admin: string | undefined): string | undefined {
  if (!admin) return undefined;
  try {
    const m = /^ref: (refs\/heads\/.+)$/m.exec(fs.readFileSync(path.join(admin, "HEAD"), "utf8"));
    return m?.[1]?.trim();
  } catch {
    return undefined;
  }
}

/** The command that runs `command args` confined, or null when there is no sandbox. */
export function sandboxCommand(command: string, args: string[], spec: SandboxSpec, kind = sandboxAvailable()): { command: string; args: string[] } | null {
  if (!kind) return null;
  fs.mkdirSync(spec.agentHome, { recursive: true, mode: 0o700 });
  const { writable, readOnly, hidden } = sandboxPaths(spec);
  // The worktree sits under the read-only checkout: write grants go after it, and
  // grants inside the checkout (its worktree, its part of .git) after that.
  const repo = real(spec.repoRoot);
  const inRepo = (p: string) => p === repo || p.startsWith(repo + path.sep);
  const outside = writable.filter((p) => !inRepo(p));
  const inside = writable.filter(inRepo);
  const protectedFiles = readOnly.filter((p) => p !== repo);
  if (kind === "bwrap") {
    const a = ["--die-with-parent", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc"];
    for (const p of hidden) a.push("--tmpfs", p);
    for (const p of outside) a.push("--bind", p, p);
    a.push("--ro-bind", repo, repo);
    for (const p of inside) a.push("--bind", p, p);
    // Only what is there can be mounted read-only: a settings file the person does
    // not have yet can still be made (SECURITY.md).
    for (const p of protectedFiles.filter(exists)) a.push("--ro-bind", p, p);
    a.push("--", command, ...args);
    return { command: "bwrap", args: a };
  }
  // Seatbelt: the last rule that matches wins.
  const lit = (p: string) => JSON.stringify(p);
  const rules = [
    "(version 1)",
    "(allow default)",
    ...hidden.map((p) => `(deny file-read* file-write* (subpath ${lit(p)}))`),
    "(deny file-write*)",
    '(allow file-write* (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper") (regex #"^/dev/ttys[0-9]+$") (regex #"^/dev/fd/"))',
    ...outside.map((p) => `(allow file-write* (subpath ${lit(p)}))`),
    `(allow file-read* file-write* (subpath ${lit(real(spec.agentHome))}))`,
    `(deny file-write* (subpath ${lit(repo)}))`,
    ...inside.map((p) => `(allow file-write* (subpath ${lit(p)}))`),
    ...protectedFiles.map((p) => `(deny file-write* (subpath ${lit(p)}))`),
  ];
  return { command: "/usr/bin/sandbox-exec", args: ["-p", rules.join("\n"), command, ...args] };
}
