import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { Conflict } from "@synapse/protocol";
import { git, runGit, SYNAPSE_IDENTITY } from "./git.js";
import type { SynapseConfig } from "./config.js";
import { pairKey } from "./conflicts.js";
import { redact } from "./redact.js";
import { runShell } from "./review.js";
import type { StateStore } from "./store.js";
import { nowIso, shortHash } from "./util.js";

/** Peers checked together with an agent after each of its turns. */
const MAX_PEERS = 3;
const OUTPUT_TAIL = 4 * 1024;

interface Result {
  agents: [string, string];
  snapshots: [string, string];
  passed: boolean;
  output: string;
  at: string;
}

/**
 * Before anything is merged: after an agent's turn, its work is merged with
 * each other agent's current work in a scratch worktree, and the tests run
 * there. Work that passes alone and fails together (a changed signature and
 * a new caller, a renamed key, a removed export) shows as a conflict between
 * the two agents while they can still fix it.
 */
export class CombinedTests {
  private readonly results = new Map<string, Result>();
  private chain: Promise<unknown> = Promise.resolve();
  private setUpFor: string | undefined;

  constructor(
    private readonly store: StateStore,
    private readonly repoRoot: string,
    private readonly config: () => SynapseConfig,
    private readonly log: (msg: string) => void,
    private readonly onChange: () => void,
  ) {}

  private get dir(): string {
    return path.join(this.repoRoot, ".synapse", "combined");
  }

  /** After an agent's turn (its own tests already ran): checks it with its peers, one run at a time. */
  onTurnEnd(agentId: string): Promise<void> {
    const run = this.chain.then(() => this.check(agentId)).catch((e: Error) => this.log(`combined tests for ${agentId} failed to run: ${e.message}`));
    this.chain = run;
    return run;
  }

  /** Conflicts for pairs that failed together and have not changed since. */
  conflicts(): Conflict[] {
    const out: Conflict[] = [];
    for (const r of this.results.values()) {
      if (r.passed) continue;
      const [a, b] = r.agents;
      if (this.store.getOwnership(a)?.snapshot !== r.snapshots[0] || this.store.getOwnership(b)?.snapshot !== r.snapshots[1]) continue;
      const names = r.agents.map((id) => this.store.getAgent(id)?.name ?? id);
      out.push({
        id: `combined-tests-${shortHash([...r.agents].sort().join(","), 10)}`,
        kind: "combined-tests",
        severity: "error",
        agents: [...r.agents].sort(),
        path: "",
        message: `${names.join(" and ")}'s work passes its tests separately but not together. The end of the output:\n${r.output.trimEnd().split("\n").slice(-15).join("\n")}`,
        output: r.output,
        firstSeen: r.at,
      });
    }
    return out;
  }

  forget(agentId: string): void {
    for (const [k, r] of this.results) if (r.agents.includes(agentId)) this.results.delete(k);
  }

  private async check(agentId: string): Promise<void> {
    const cfg = this.config();
    if (!cfg.testCommand || cfg.testsCombined === false) return;
    const me = this.store.getAgent(agentId);
    const mine = this.store.getOwnership(agentId);
    // Only work that passes alone: a failure together must come from combining.
    if (!me || !mine?.snapshot || !mine.files.length || me.tests?.status !== "passed" || me.tests.snapshot !== mine.snapshot) return;
    const peers = this.store
      .listAgents()
      .filter((a) => a.id !== agentId)
      .map((a) => ({ a, o: this.store.getOwnership(a.id) }))
      .filter(({ a, o }) => o?.snapshot && o.files.length && a.tests?.status !== "failed")
      .sort((x, y) => (y.o!.updatedAt ?? "").localeCompare(x.o!.updatedAt ?? ""))
      .slice(0, MAX_PEERS);
    let changed = false;
    for (const { a, o } of peers) {
      const key = pairKey(agentId, a.id);
      const prev = this.results.get(key);
      const snapshots: [string, string] = [mine.snapshot, o!.snapshot!];
      if (prev && prev.agents[0] === agentId && prev.snapshots[0] === snapshots[0] && prev.snapshots[1] === snapshots[1]) continue;
      const merged = await runGit(this.repoRoot, ["merge-tree", "--write-tree", "--no-messages", snapshots[0], snapshots[1]]);
      if (merged.code !== 0) continue; // does not merge as text: reported (and stopped) elsewhere
      const tree = merged.stdout.trim().split("\n")[0]!;
      const commit = (await git(this.repoRoot, ["commit-tree", tree, "-p", snapshots[0], "-p", snapshots[1], "-m", "Synapse: combined check"], { env: SYNAPSE_IDENTITY })).trim();
      const r = await this.runIn(commit, cfg);
      this.results.set(key, { agents: [agentId, a.id], snapshots, passed: r.passed, output: tail(r.output), at: nowIso() });
      changed = true;
      if (!r.passed) this.log(`combined tests: ${me.name} and ${a.name} pass separately but fail together`);
    }
    if (changed) this.onChange();
  }

  /** Runs the tests on a commit in the scratch worktree (created once; setup once per base). */
  private async runIn(commit: string, cfg: SynapseConfig): Promise<{ passed: boolean; output: string }> {
    const timeout = cfg.testTimeoutMs ?? 600_000;
    try {
      await fs.access(path.join(this.dir, ".git"));
      await git(this.dir, ["checkout", "--detach", "--force", commit]);
      await git(this.dir, ["clean", "-fdq"]);
    } catch {
      await fs.rm(this.dir, { recursive: true, force: true });
      await runGit(this.repoRoot, ["worktree", "prune"]);
      await fs.mkdir(path.dirname(this.dir), { recursive: true });
      await git(this.repoRoot, ["worktree", "add", "--detach", this.dir, commit]);
    }
    const base = this.store.baseRef;
    if (cfg.setupCommand && this.setUpFor !== base) {
      const setup = await runShell(cfg.setupCommand, this.dir, timeout);
      if (!setup.passed) return { passed: true, output: "" }; // setup trouble is not a conflict between agents
      this.setUpFor = base;
    }
    const r = await runShell(cfg.testCommand!, this.dir, timeout);
    return { passed: r.passed, output: r.output };
  }
}

function tail(output: string): string {
  const r = redact(output);
  return r.length > OUTPUT_TAIL ? `…${r.slice(-OUTPUT_TAIL)}` : r;
}
