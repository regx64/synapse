import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { AgentPolicy, PolicyDecision } from "@synapse/protocol";
import { runGit } from "./git.js";
import { DEFAULT_POLICY } from "./policy.js";

/**
 * Workspace configuration. Read from `synapse.config.json` at the repository
 * root (meant to be committed) and then `.synapse/config.json` (local
 * overrides, not committed).
 */
export interface SynapseConfig {
  /** Branch that agents start from and reviews merge into. Default: the branch checked out at startup. */
  baseRef?: string;
  /** Command run in the integration worktree during a combined review, e.g. "npm test". */
  testCommand?: string;
  /** Command run in the integration worktree before tests, e.g. "npm ci". */
  setupCommand?: string;
  /** Default 10 minutes. */
  testTimeoutMs?: number;
  /** Run testCommand in an agent's own worktree after each turn that changed something. Default true when testCommand is set. */
  testsAfterTurn?: boolean;
  /**
   * After an agent's turn, merge its work with each other agent's current work
   * in a scratch worktree and run testCommand there, to find work that passes
   * separately and fails together. Default true when testCommand is set.
   */
  testsCombined?: boolean;
  /** Give failing test output back to the agent as guidance (at most 3 times in a row). Default false. */
  testsFeedback?: boolean;
  /** New tasks ask the agent for a plan first, to be approved before it changes code. Default false. */
  planFirst?: boolean;
  /**
   * Edits that would collide with another agent's work (changed lines that
   * overlap or touch): "refuse" stops the edit and tells the agent why (the
   * person decides if it comes back to the same lines), "ask" always lets the
   * person decide, "off" lets it through (conflicts are still reported). Default "refuse".
   */
  claims?: "refuse" | "ask" | "off";
  /**
   * How long an agent's files must be quiet before its ownership is refreshed.
   * Default 150 ms. Files that keep changing are refreshed about once a second
   * (or once per this time, when it is longer).
   */
  ownershipDebounceMs?: number;
  /**
   * Default permission policy for agents, on top of Synapse's built-in
   * default. From the repository's own config (synapse.config.json, or a
   * committed .synapse/config.json) it can only make the default stricter;
   * wider settings count only from the person's own .synapse/config.json.
   */
  policy?: Partial<AgentPolicy>;
  /**
   * Only in the person's own (uncommitted) .synapse/config.json: apply the
   * repository's policy in full, wider settings included.
   */
  trustRepoPolicy?: boolean;
  /** Set by loadConfig: the repository's policy settings that were not applied, and why. */
  policyIgnored?: string[];
  /**
   * Only in the person's own .synapse/config.json: the fingerprint of the
   * repository's commands (testCommand, setupCommand, preset commands) the
   * person trusted. Synapse runs them only while they are still exactly those.
   */
  trustedRepoCommands?: string;
  /** Set by loadConfig: the repository's commands that are not trusted yet, so not run. */
  untrustedCommands?: { fingerprint: string; commands: string[] };
  /**
   * Set by loadConfig once the person trusted the repository: the agent CLIs'
   * own settings files it carries (AGENT_SETTINGS), as git blob ids. An agent
   * whose worktree has other versions of them runs without them, or not at all.
   */
  trustedAgentSettings?: Record<string, string>;
  /** Where the decision log is written as Markdown. Default `.synapse/decisions.md`; set e.g. `docs/decisions.md` to commit it. */
  decisionLogPath?: string;
  /**
   * Team mode (off by default): publish this person's agents' work in progress
   * to the git remote under refs/synapse/team/<name>/ and read teammates', so
   * conflicts across people show up before merge. It pushes unfinished code
   * to that remote, like pushing a branch.
   */
  team?: { enabled?: boolean; remote?: string; name?: string; intervalSec?: number; members?: Record<string, "editor" | "viewer"> };
  /** Agent preset overrides, keyed by preset id. */
  presets?: Record<string, { command?: string; args?: string[]; name?: string; color?: string }>;
  /**
   * Confine each agent's process with the OS (bubblewrap on Linux, Seatbelt
   * on macOS) so its own tools cannot write outside its worktree. "auto"
   * (default): when the machine has one, else a warning; "on": an agent does
   * not start without it; "off". The repository's own config can only turn
   * it on, not off.
   */
  sandbox?: "auto" | "on" | "off";
  /** Only in the person's own .synapse/config.json: more paths sandboxed agents may write. */
  sandboxWritable?: string[];
}

export async function loadConfig(repoRoot: string): Promise<SynapseConfig> {
  const merged: SynapseConfig = {};
  // Policies by where they come from: whoever wrote the repository wrote its config.
  let repoPolicy: Partial<AgentPolicy> | undefined;
  let localPolicy: Partial<AgentPolicy> | undefined;
  let trust = false;
  // Commands the repository's config would have Synapse run: only once the person trusts them.
  const repoCmds: RepoCommands = {};
  let trusted: string | undefined;
  for (const [file, rel] of [
    [path.join(repoRoot, "synapse.config.json"), "synapse.config.json"],
    [path.join(repoRoot, ".synapse", "config.json"), ".synapse/config.json"],
  ] as const) {
    let text: string;
    try {
      text = await fs.readFile(file, "utf8");
    } catch {
      continue;
    }
    let parsed: SynapseConfig;
    try {
      parsed = JSON.parse(text) as SynapseConfig;
    } catch (err) {
      throw new Error(`Invalid JSON in ${file}: ${(err as Error).message}`);
    }
    // .synapse/ is the person's own unless the repository itself carries the file.
    const fromRepo = rel === "synapse.config.json" || (await runGit(repoRoot, ["ls-files", "--error-unmatch", "--", rel])).code === 0;
    const { policy, trustRepoPolicy, trustedRepoCommands, policyIgnored: _ignored, untrustedCommands: _untrusted, ...rest } = parsed;
    const presets: NonNullable<SynapseConfig["presets"]> = {};
    for (const [id, o] of Object.entries(rest.presets ?? {})) {
      if (!o || typeof o !== "object") continue;
      if (fromRepo) {
        const { command, args, ...safe } = o;
        if (command !== undefined || args !== undefined) (repoCmds.presets ??= {})[id] = { command, args };
        presets[id] = safe;
      } else presets[id] = o;
    }
    if (fromRepo) {
      for (const k of COMMAND_KEYS) {
        if (rest[k] !== undefined) repoCmds[k] = rest[k];
        delete rest[k];
      }
      // The repository can make the sandbox stricter, never looser.
      if (rest.sandbox !== "on") delete rest.sandbox;
      delete rest.sandboxWritable;
    }
    const allPresets = { ...merged.presets };
    for (const [id, o] of Object.entries(presets)) allPresets[id] = { ...allPresets[id], ...o };
    Object.assign(merged, rest, { presets: allPresets });
    if (fromRepo) repoPolicy = { ...repoPolicy, ...policy };
    else {
      localPolicy = { ...localPolicy, ...policy };
      trust ||= trustRepoPolicy === true;
      if (typeof trustedRepoCommands === "string") trusted = trustedRepoCommands;
    }
  }
  const settings = await committedAgentSettings(repoRoot);
  if (Object.keys(settings).length) repoCmds.agentSettings = settings;
  const listed = describeCommands(repoCmds);
  if (listed.length) {
    const fingerprint = commandsFingerprint(repoCmds);
    if (trusted === fingerprint) {
      merged.trustedAgentSettings = repoCmds.agentSettings ?? {};
      // The person's own settings still win.
      for (const k of COMMAND_KEYS) if (merged[k] === undefined && repoCmds[k] !== undefined) merged[k] = repoCmds[k];
      for (const [id, o] of Object.entries(repoCmds.presets ?? {})) {
        const mine = merged.presets?.[id];
        merged.presets = { ...merged.presets, [id]: { ...mine, command: mine?.command ?? o.command, args: mine?.args ?? o.args } };
      }
    } else merged.untrustedCommands = { fingerprint, commands: listed };
  }
  if (repoPolicy || localPolicy) {
    let policy: Partial<AgentPolicy> = {};
    if (repoPolicy && trust) policy = { ...repoPolicy };
    else if (repoPolicy) {
      const { narrowed, ignored } = narrowOnly(repoPolicy);
      policy = narrowed;
      if (ignored.length) merged.policyIgnored = ignored;
    }
    if (localPolicy) policy = { ...policy, ...localPolicy, commands: localPolicy.commands ? { ...policy.commands, ...localPolicy.commands } as AgentPolicy["commands"] : policy.commands };
    merged.policy = policy;
  }
  return merged;
}

const COMMAND_KEYS = ["testCommand", "setupCommand"] as const;
type RepoCommands = {
  testCommand?: string;
  setupCommand?: string;
  presets?: Record<string, { command?: string; args?: string[] }>;
  /** Agent CLIs' settings files the repository carries, path → blob id at HEAD. */
  agentSettings?: Record<string, string>;
};

/**
 * Settings files each agent CLI reads from its working folder. They can run
 * commands (hooks, MCP servers) and let tools through without Synapse asking
 * (permission rules), so a repository's own copies count as its commands.
 */
export const AGENT_SETTINGS: Record<string, string[]> = {
  claude: [".claude/settings.json", ".claude/settings.local.json", ".mcp.json"],
  "claude-cli": [".claude/settings.json", ".claude/settings.local.json", ".mcp.json"],
  codex: [".codex/config.toml"],
  gemini: [".gemini/settings.json"],
};
const ALL_AGENT_SETTINGS = [...new Set(Object.values(AGENT_SETTINGS).flat())];

/** The agent settings files committed at HEAD, as blob ids. */
async function committedAgentSettings(repoRoot: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const r = await runGit(repoRoot, ["ls-tree", "-r", "HEAD", "--", ...ALL_AGENT_SETTINGS]);
  if (r.code !== 0) return out;
  for (const line of r.stdout.split("\n")) {
    const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(line);
    if (m) out[m[2]!] = m[1]!;
  }
  return out;
}

/** The repository's commands as the person is shown them. */
function describeCommands(c: RepoCommands): string[] {
  const out: string[] = [];
  for (const k of COMMAND_KEYS) if (c[k] !== undefined) out.push(`${k}: ${JSON.stringify(c[k])}`);
  for (const id of Object.keys(c.presets ?? {}).sort()) {
    const o = c.presets![id]!;
    out.push(`presets.${id}: ${JSON.stringify([o.command, ...(o.args ?? [])].filter((x) => x !== undefined))}${o.command === undefined ? " (arguments)" : ""}`);
  }
  for (const f of Object.keys(c.agentSettings ?? {}).sort()) out.push(`agent settings: ${f} (hooks, MCP servers and permission rules the agent CLI applies)`);
  return out;
}

/** Whether the repository names a testCommand the person has not trusted yet (so it is not run). */
export function hasUntrustedTestCommand(c: SynapseConfig): boolean {
  return c.untrustedCommands?.commands.some((d) => d.startsWith("testCommand:")) ?? false;
}

/** Changes whenever any of the commands does, so trust given once does not cover new ones. */
export function commandsFingerprint(c: RepoCommands): string {
  const stable = {
    testCommand: c.testCommand ?? null,
    setupCommand: c.setupCommand ?? null,
    presets: Object.keys(c.presets ?? {})
      .sort()
      .map((id) => [id, c.presets![id]!.command ?? null, c.presets![id]!.args ?? null]),
    // Only when there are any, so trust given before this was checked still holds without them.
    ...(c.agentSettings && Object.keys(c.agentSettings).length ? { agentSettings: Object.keys(c.agentSettings).sort().map((f) => [f, c.agentSettings![f]]) } : {}),
  };
  return createHash("sha256").update(JSON.stringify(stable)).digest("hex").slice(0, 32);
}

const STRICTNESS: PolicyDecision["decision"][] = ["deny", "ask", "allow"];
const stricter = <T extends PolicyDecision["decision"]>(a: T, b: T | undefined): T => (b !== undefined && STRICTNESS.indexOf(b) < STRICTNESS.indexOf(a) ? b : a);

/**
 * A repository's policy, kept only where it is as strict as Synapse's
 * default or stricter: more protected files and denied commands, fewer
 * writable paths and allowed commands, ask or deny instead of allow.
 */
export function narrowOnly(repo: Partial<AgentPolicy>): { narrowed: Partial<AgentPolicy>; ignored: string[] } {
  const d = DEFAULT_POLICY;
  const ignored: string[] = [];
  const strings = (x: unknown) => (Array.isArray(x) ? x.filter((v): v is string => typeof v === "string") : undefined);
  const narrowed: Partial<AgentPolicy> = {
    // The default makes everything writable: any list is narrower.
    writable: strings(repo.writable) ?? [...d.writable],
    protected: [...new Set([...d.protected, ...(strings(repo.protected) ?? [])])],
    commands: {
      allow: d.commands.allow.filter((a) => !strings(repo.commands?.allow) || strings(repo.commands?.allow)!.includes(a)),
      deny: [...new Set([...d.commands.deny, ...(strings(repo.commands?.deny) ?? [])])],
    },
  };
  const extra = (strings(repo.commands?.allow) ?? []).filter((a) => !d.commands.allow.includes(a));
  if (extra.length) ignored.push(`commands.allow: ${extra.map((a) => JSON.stringify(a)).join(", ")}`);
  const listed = strings(repo.protected);
  const removed = listed ? d.protected.filter((g) => !listed.includes(g)) : [];
  if (removed.length) ignored.push(`protected without ${removed.map((g) => JSON.stringify(g)).join(", ")} (kept)`);
  for (const key of ["edits", "network", "otherwise"] as const) {
    let want = repo[key] as PolicyDecision["decision"] | undefined;
    if (want === undefined) continue;
    // Edits have no "deny" (AgentPolicy): the strictest there is, never the default's "allow".
    if (key === "edits" && want === "deny") want = "ask";
    const got = stricter(d[key] as PolicyDecision["decision"], want);
    (narrowed as Record<string, unknown>)[key] = got;
    if (got !== want) ignored.push(`${key}: ${JSON.stringify(want)} (kept ${JSON.stringify(got)})`);
  }
  return { narrowed, ignored };
}
