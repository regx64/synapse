import * as path from "node:path";
import { synapseRunDir, type AgentPolicy, type PermissionQuery, type PolicyDecision } from "@synapse/protocol";
import { realpathLoose } from "./util.js";

/**
 * The phase 3 permission model (risk C1). Pure functions: given an agent's
 * policy and a request, decide allow / ask / deny and name the rule.
 *
 * Isolation does most of the work: an agent edits only its own worktree,
 * so edits there are allowed by default. Commands are the dangerous part:
 * they run as the user, outside Synapse's control, so the default is to ask
 * unless every part of a command is on the allow list.
 */

export const DEFAULT_POLICY: AgentPolicy = {
  writable: ["**"],
  protected: [
    ".env",
    ".env.*",
    "**/.env",
    "**/.env.*",
    "**/*.pem",
    "**/*.key",
    "**/*.p12",
    "**/id_rsa*",
    "**/id_ed25519*",
    "**/.npmrc",
    "**/.pypirc",
    "**/secrets/**",
    "**/.aws/**",
    // Agent CLIs' own settings (hooks, MCP servers, permission rules): an agent that
    // wrote them would set its own rules. Synapse checks them at each start (agents.ts).
    ".claude/settings.json",
    ".claude/settings.local.json",
    ".mcp.json",
    ".codex/config.toml",
    ".gemini/settings.json",
    "**/.ssh/**",
  ],
  edits: "allow",
  commands: {
    allow: [
      "git status*",
      "git diff*",
      "git log*",
      "git show*",
      "ls*",
      "pwd",
      // Not tests or builds: they run code the agent itself can write (a test
      // file, a build script, package.json), so allowing them allows anything.
      // A project that accepts that adds them in synapse.config.json.
    ],
    deny: [
      "rm -rf /*",
      "rm -rf ~*",
      "rm -rf .git*",
      "sudo *",
      "git push*",
      "git remote *",
      "npm publish*",
      "cargo publish*",
      "* | sh",
      "* | bash",
      "chmod -R 777 *",
      "mkfs*",
      "dd if=*",
    ],
  },
  network: "ask",
  otherwise: "ask",
};

export function mergePolicy(base: AgentPolicy, patch: Partial<AgentPolicy> | undefined): AgentPolicy {
  if (!patch) return clone(base);
  return {
    writable: patch.writable ?? [...base.writable],
    protected: patch.protected ?? [...base.protected],
    edits: patch.edits ?? base.edits,
    commands: {
      allow: patch.commands?.allow ?? [...base.commands.allow],
      deny: patch.commands?.deny ?? [...base.commands.deny],
    },
    network: patch.network ?? base.network,
    otherwise: patch.otherwise ?? base.otherwise,
  };
}

const clone = (p: AgentPolicy): AgentPolicy => JSON.parse(JSON.stringify(p)) as AgentPolicy;

export function validatePolicy(p: AgentPolicy): void {
  const lists = [p.writable, p.protected, p.commands.allow, p.commands.deny];
  if (!lists.every((l) => Array.isArray(l) && l.every((x) => typeof x === "string"))) throw new Error("policy lists must be arrays of strings");
  for (const [k, v] of [["edits", p.edits], ["network", p.network], ["otherwise", p.otherwise]] as const) {
    const allowed = k === "edits" ? ["allow", "ask"] : ["allow", "ask", "deny"];
    if (!allowed.includes(v)) throw new Error(`policy.${k} must be one of ${allowed.join(", ")}`);
  }
}

// ---------------------------------------------------------------------------
// Globs

const globCache = new Map<string, RegExp>();

/** Glob to RegExp: `**` (any depth, including none), `*`, `?`, `{a,b}` (each a glob itself). Paths use `/`. */
export function globToRegExp(glob: string): RegExp {
  let r = globCache.get(glob);
  if (!r) globCache.set(glob, (r = new RegExp(`^${globSource(glob)}$`)));
  return r;
}

function globSource(glob: string): string {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") {
      if (glob[i + 1] === "*") {
        const slash = glob[i + 2] === "/";
        re += slash ? "(?:.*/)?" : ".*";
        i += slash ? 2 : 1;
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else if (c === "{") {
      const braces = bracesAt(glob, i);
      if (!braces) re += "\\{";
      else {
        re += `(?:${braces.parts.map(globSource).join("|")})`;
        i = braces.end;
      }
    } else re += escapeRe(c);
  }
  return re;
}

/** The alternatives of the `{` at `start` and where its `}` is; undefined when it is not closed. */
function bracesAt(glob: string, start: number): { parts: string[]; end: number } | undefined {
  const parts: string[] = [];
  let depth = 0;
  let from = start + 1;
  for (let i = start; i < glob.length; i++) {
    const c = glob[i];
    if (c === "{") depth++;
    else if (c === "}") depth--;
    if (depth === 0 || (depth === 1 && c === ",")) {
      parts.push(glob.slice(from, i));
      from = i + 1;
    }
    if (depth === 0) return { parts, end: i };
  }
  return undefined;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function matchesAny(globs: string[], relPath: string): string | undefined {
  const p = relPath.replace(/\\/g, "/").replace(/^\.\//, "");
  return globs.find((g) => globToRegExp(g).test(p));
}

// ---------------------------------------------------------------------------
// Commands

/**
 * Splits a shell command on operators that chain, pipe or background
 * commands. A single `&` counts too (`ls & rm -rf src` is two commands), but
 * not inside a redirection (`2>&1`, `&>file`).
 */
export function commandParts(command: string): string[] {
  return command
    .split(/\|\||&&|;|\||\n|(?<![<>])&(?!>)/)
    .map((s) => s.trim().replace(/\s+/g, " "))
    .filter(Boolean);
}

function wildcard(pattern: string): RegExp {
  return new RegExp(`^${pattern.split("*").map(escapeRe).join(".*")}$`, "s");
}

const NETWORK_COMMAND = /^(curl|wget|nc|ncat|ssh|scp|rsync|ftp|telnet)\b|^git (push|fetch|pull|clone)\b|^npm (publish|login)\b|^(pip|pip3) install\b/;
const RISKY = /\brm\s+-[a-z]*r[a-z]*f|\brm\s+-[a-z]*f[a-z]*r|\bgit\s+push\b|\bsudo\b|\|\s*(ba|z)?sh\b|\bnpm\s+publish\b|\bdeploy\b|\bkubectl\s+(apply|delete)\b|\bterraform\s+(apply|destroy)\b|\.env\b|id_rsa|\.pem\b|\bmkfs\b|\bdd\s+if=/;

export function isRisky(command: string | undefined): boolean {
  return !!command && RISKY.test(command);
}

/** Options that write a command's output to a file (`git diff --output=x`, `sort -o x`). */
const OUTPUT_OPTION = /^(--output(-directory|-file)?|--out(-file)?|--log-file)(=|$)|^-o(.|$)/;

/**
 * The paths a shell word may name, as the shell would see them: quotes
 * removed, and an option's value (`--file=.env`) too. Words whose meaning the
 * shell decides later (wildcards, variables, `~`, braces, escapes) come back
 * as undefined: what they name cannot be known here.
 */
function wordPaths(word: string): (string | undefined)[] {
  if (/[*?[\]{}$\\]/.test(word) || /^~|[=:]~/.test(word)) return [undefined];
  // A redirection's file counts too (`cat <.env`); `2>&1` names none.
  const plain = word.replace(/['"]/g, "").replace(/^(\d*|&)[<>]+&?/, "");
  if (!plain || /^\d+$/.test(plain) || plain === "&") return [];
  let value = plain;
  if (plain.startsWith("-")) {
    const eq = plain.indexOf("=");
    if (eq <= 0 || eq === plain.length - 1) return [];
    value = plain.slice(eq + 1);
  }
  // A URL names no local file; in "HEAD:src/a.ts" (a git object) the path is after the colon.
  // Only a Windows drive path ("C:\x") keeps its colon.
  if (/^[a-z][\w+.-]*:\/\//i.test(value)) return [];
  if (value.includes(":") && !/^[A-Za-z]:[\\/]/.test(value)) value = value.slice(value.lastIndexOf(":") + 1);
  return value ? [value] : [];
}

/**
 * Decides a shell command. With `cwd` (the agent's worktree), a path outside
 * it is not auto-allowed, and paths inside it are checked against the
 * protected globs as the repository-relative path they are.
 */
export function evaluateCommand(policy: AgentPolicy, command: string, cwd?: string): PolicyDecision {
  const whole = command.trim().replace(/\s+/g, " ");
  const parts = commandParts(command);
  for (const pattern of policy.commands.deny) {
    const re = wildcard(pattern);
    if (re.test(whole) || parts.some((p) => re.test(p))) return { decision: "deny", rule: `commands.deny: ${pattern}` };
  }
  const notAllowed = policy.otherwise === "deny" ? "deny" : "ask";
  // Touching a protected file from the shell (cat .env, cp id_rsa, --file=.env ...).
  // A word the shell expands later, or a path outside the worktree, cannot be
  // checked here: such a command asks instead of being allowed.
  let unknown: string | undefined;
  // Both sides resolved the same way (Windows short names like RUNNER~1, macOS /var → /private/var).
  const root = cwd ? realpathLoose(cwd) : undefined;
  for (const word of whole.split(" ")) {
    // As written first (cat ~/.ssh/id_rsa is denied, not just asked about).
    const plain = word.replace(/['"]/g, "").replace(/^(\d*|&)[<>]+&?/, "");
    // Also an option's value (--file=.env) and a git object path (HEAD:.env, :.env).
    const value = plain.startsWith("-") ? (plain.includes("=") ? plain.slice(plain.indexOf("=") + 1) : "") : plain;
    const lexical = [value, value.includes(":") ? value.slice(value.lastIndexOf(":") + 1) : ""].filter(Boolean).map((v) => matchesAny(policy.protected, v)).find(Boolean);
    if (lexical) return { decision: "deny", rule: `protected: ${lexical}` };
    // Synapse's own run folder holds the core's full-access token: never from an agent's shell.
    if (/(^|[\\/=:~])\.synapse[\\/]run([\\/]|$)/.test(plain)) return { decision: "deny", rule: "Synapse's own files" };
    for (const p of wordPaths(word)) {
      if (p === undefined) {
        unknown ??= "a path the shell expands (wildcard, variable, ~)";
        continue;
      }
      if (p === "/dev/null") continue;
      let rel = p;
      const escapes = path.isAbsolute(p) || p === ".." || p.startsWith("../") || p.startsWith("..\\") || /[\\/]\.\.([\\/]|$)/.test(p);
      if (root) {
        // Resolved as the shell would, links included (a link in the worktree to ~/.ssh/id_rsa).
        // Words that are not paths (status, origin/main) resolve inside and change nothing.
        const real = realpathLoose(path.resolve(root, p));
        if (isUnder(realpathLoose(synapseRunDir()), real)) return { decision: "deny", rule: "Synapse's own files" };
        const inside = path.relative(root, real);
        if (inside === ".." || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)) {
          unknown ??= "a path outside the worktree";
          continue;
        }
        if (escapes || inside) rel = inside.split(path.sep).join("/") || p;
      } else if (escapes) {
        unknown ??= "a path outside the worktree";
        continue;
      }
      const g = matchesAny(policy.protected, rel);
      if (g) return { decision: "deny", rule: `protected: ${g}` };
    }
  }
  if (parts.some((p) => NETWORK_COMMAND.test(p))) {
    if (policy.network === "deny") return { decision: "deny", rule: "network: deny" };
    if (policy.network === "ask") return { decision: "ask", rule: "network: ask" };
  }
  // Substitutions can hide anything: never auto-allow them (process substitution too).
  if (/\$\(|`|[<>]\(/.test(command)) return { decision: policy.otherwise === "deny" ? "deny" : "ask", rule: "command substitution" };
  // Writing output to a file can reach anywhere (`ls > ~/.bashrc`): not auto-allowed.
  // Joining streams (2>&1) and discarding output (> /dev/null) are fine.
  const rest = command.replace(/\d*>&\d+/g, "").replace(/(?:\d*|&)>>?\s*\/dev\/null\b/g, "");
  if (/>/.test(rest)) return { decision: notAllowed, rule: "output written to a file" };
  // The same through an option (git diff --output=FILE): `ls -o` is a listing format, not a file.
  if (parts.some((p) => !/^ls\b/.test(p) && p.split(" ").slice(1).some((w) => OUTPUT_OPTION.test(w.replace(/['"]/g, ""))))) return { decision: notAllowed, rule: "output written to a file" };
  if (unknown) return { decision: notAllowed, rule: unknown };
  const allowed = parts.length > 0 && parts.every((p) => policy.commands.allow.some((pattern) => wildcard(pattern).test(p)));
  if (allowed) return { decision: "allow", rule: "commands.allow" };
  return { decision: policy.otherwise, rule: "otherwise" };
}

// ---------------------------------------------------------------------------
// Requests

export function evaluatePermission(policy: AgentPolicy, q: PermissionQuery, cwd?: string): PolicyDecision {
  const kind = q.toolKind ?? "other";
  if (q.path) {
    const prot = matchesAny(policy.protected, q.path);
    if (prot) return { decision: "deny", rule: `protected: ${prot}` };
  }
  switch (kind) {
    case "read":
    case "search":
      return { decision: "allow", rule: "reads inside the worktree" };
    case "edit":
    case "delete":
    case "move": {
      if (q.path && !matchesAny(policy.writable, q.path)) return { decision: "deny", rule: "outside writable" };
      return policy.edits === "allow" ? { decision: "allow", rule: "edits: allow" } : { decision: "ask", rule: "edits: ask" };
    }
    case "execute":
      return q.command ? evaluateCommand(policy, q.command, cwd) : { decision: policy.otherwise, rule: "otherwise (no command given)" };
    case "fetch":
      return { decision: policy.network, rule: `network: ${policy.network}` };
    default:
      if (q.command) return evaluateCommand(policy, q.command, cwd);
      return { decision: policy.otherwise, rule: "otherwise" };
  }
}

const SHELLS = /^(?:.*[\\/])?(?:ba|z|da|k)?sh(?:\.exe)?$/;

/** Pulls a command line out of an agent's raw tool input (shapes differ per agent). */
export function commandFromRawInput(raw: unknown): string | undefined {
  if (!raw || typeof raw !== "object") return typeof raw === "string" ? raw : undefined;
  const r = raw as Record<string, unknown>;
  const c = r.command ?? r.cmd ?? r.commandLine;
  if (typeof c === "string") return c;
  if (Array.isArray(c) && c.every((x) => typeof x === "string")) {
    // ["bash", "-lc", "npm test"] → "npm test": only that exact shape. Anything
    // else is judged as the whole argv, since "-c" later on (["python", "evil.py",
    // "-c", "ls"]) does not say what runs.
    const arr = c as string[];
    if (arr.length === 3 && SHELLS.test(arr[0]!) && /^-l?c$/.test(arr[1]!) && arr[2]) return arr[2];
    return arr.map((x) => (/^[\w@%+=:,./-]+$/.test(x) ? x : `'${x.replace(/'/g, "'\\''")}'`)).join(" ");
  }
  return undefined;
}

export function pathFromRawInput(raw: unknown): string | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const p = r.file_path ?? r.path ?? r.filePath ?? r.abs_path;
  return typeof p === "string" ? p : undefined;
}

export function urlFromRawInput(raw: unknown): string | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const u = (raw as Record<string, unknown>).url;
  return typeof u === "string" ? u : undefined;
}

function isUnder(dir: string, p: string): boolean {
  const rel = path.relative(dir, p);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}
