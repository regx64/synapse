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
  /** Debounce for ownership refreshes after file changes. Default 750 ms. */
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
}

export async function loadConfig(repoRoot: string): Promise<SynapseConfig> {
  const merged: SynapseConfig = {};
  // Policies by where they come from: whoever wrote the repository wrote its config.
  let repoPolicy: Partial<AgentPolicy> | undefined;
  let localPolicy: Partial<AgentPolicy> | undefined;
  let trust = false;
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
    const { policy, trustRepoPolicy, policyIgnored: _ignored, ...rest } = parsed;
    Object.assign(merged, rest, { presets: { ...merged.presets, ...parsed.presets } });
    if (fromRepo) repoPolicy = { ...repoPolicy, ...policy };
    else {
      localPolicy = { ...localPolicy, ...policy };
      trust ||= trustRepoPolicy === true;
    }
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
    const want = repo[key] as PolicyDecision["decision"] | undefined;
    if (want === undefined) continue;
    if (key === "edits" && want === "deny") continue;
    const got = stricter(d[key] as PolicyDecision["decision"], want);
    (narrowed as Record<string, unknown>)[key] = got;
    if (got !== want) ignored.push(`${key}: ${JSON.stringify(want)} (kept ${JSON.stringify(got)})`);
  }
  return { narrowed, ignored };
}
