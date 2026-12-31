import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentMethods, AgentPolicy, AgentState, Conflict, CoreEvent, CoreMethods, CoreMethodName, InitPlan, ParamsOf } from "@synapse/protocol";
import { CORE_API_VERSION, ErrorCodes, RpcError } from "@synapse/protocol";
import type { AcpMcpServerStdio } from "./acp.js";
import { AgentManager, type AcpDiffContent, type EditVerdict } from "./agents.js";
import { ClaimService, proposedEdit } from "./claims.js";
import { CombinedTests } from "./combined-tests.js";
import { CollabService } from "./collab.js";
import { DEFAULT_POLICY, mergePolicy } from "./policy.js";
import { addSecret } from "./redact.js";
import { loadConfig, type SynapseConfig } from "./config.js";
import { detectDecisionConflicts } from "./anchors.js";
import { CommentService } from "./comments.js";
import { TeamService } from "./team.js";
import { computeTextConflicts, detectConflictsChecked } from "./conflicts.js";
import { currentBranch, ensureLocalExclude, repoRootOf, revParse, runGit } from "./git.js";
import { OwnershipService } from "./ownership.js";
import { listPresets } from "./presets.js";
import { ReviewService } from "./review.js";
import { detectProject, diagnose } from "./setup.js";
import { StateStore } from "./store.js";
import { TranscriptStore } from "./transcripts.js";
import { tellAboutConflict } from "./conflict-help.js";
import { AgentTestService } from "./agent-tests.js";
import { GoalService } from "./goals.js";
import { MergeQueue } from "./merge-queue.js";
import { AgentReviewService } from "./agent-review.js";
import { CONCURRENCY, debounce, KeyedSerializer, mapLimit } from "./util.js";
import { WorktreeManager } from "./worktrees.js";

export interface CoreOptions {
  /** Any directory inside the repository. */
  workspace: string;
  /** Overrides config.baseRef and the checked-out branch. */
  baseRef?: string;
  /** Keep state in memory only (tests). */
  ephemeral?: boolean;
  log?: (msg: string) => void;
}

type Handler<M extends CoreMethodName> = (params: CoreMethods[M]["params"]) => Promise<CoreMethods[M]["result"]> | CoreMethods[M]["result"];
export type CoreHandlers = { [M in Exclude<CoreMethodName, "session.hello" | "events.subscribe" | "events.unsubscribe">]: Handler<M> };
type AgentHandler<M extends keyof AgentMethods> = (params: AgentMethods[M]["params"]) => Promise<AgentMethods[M]["result"]> | AgentMethods[M]["result"];
export type AgentHandlers = { [M in Exclude<keyof AgentMethods, "agent.hello">]: AgentHandler<M> };

/** Path of the Synapse MCP server script that agents start (bundled .mjs or compiled .js). */
function mcpServerScript(): string | undefined {
  return bundledScript("mcp-server");
}

/** A script that ships next to the core: `<name>.mjs` in the bundle, `<name>.js` in a build. */
function bundledScript(name: string): string | undefined {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  for (const f of [`${name}.mjs`, `${name}.js`]) if (fs.existsSync(path.join(dir, f))) return path.join(dir, f);
  return undefined;
}

// How soon an agent's edit shows up as a conflict. Each wait lets a burst of
// changes end first; the longest wait is for changes that do not pause.
const OWNERSHIP_REFRESH_MS = 150;
const OWNERSHIP_REFRESH_MAX_MS = 1000;
const CONFLICT_CHECK_MS = 100;
const CONFLICT_CHECK_MAX_MS = 500;
// File watching can miss a change (a folder made and filled at once, too many
// changes at a time), so after refreshes that trusted it, one looks at everything.
const FULL_REFRESH_MS = 2000;
const FULL_REFRESH_MAX_MS = 10_000;

/**
 * synapse-core: owns all collaboration state and logic. UIs are clients of
 * the API it serves (see server.ts); nothing here depends on VS Code.
 */
export class SynapseCore {
  readonly store: StateStore;
  readonly worktrees: WorktreeManager;
  readonly ownership: OwnershipService;
  readonly claims: ClaimService;
  readonly combinedTests: CombinedTests;
  readonly agents: AgentManager;
  readonly reviews: ReviewService;
  readonly comments: CommentService;
  readonly transcripts: TranscriptStore;
  readonly agentTests: AgentTestService;
  readonly goals: GoalService;
  readonly mergeQueue: MergeQueue;
  readonly agentReviews: AgentReviewService;
  readonly team: TeamService;
  readonly collab: CollabService;
  /** Where the API is served; set by serve(). Agents' MCP servers connect back here. */
  socket?: string;
  private readonly agentTokens = new Map<string, string>();
  private config: SynapseConfig;
  private readonly refreshers = new Map<string, ReturnType<typeof debounce>>();
  private readonly fullRefreshers = new Map<string, ReturnType<typeof debounce>>();
  private readonly conflictSerializer = new KeyedSerializer();
  private readonly scheduleConflictCheck = debounce(() => void this.checkConflicts().catch((e) => this.log(`conflict check failed: ${e.message}`)), CONFLICT_CHECK_MS, CONFLICT_CHECK_MAX_MS);
  private closed = false;
  readonly log: (msg: string) => void;

  private constructor(
    readonly repoRoot: string,
    baseRef: string,
    config: SynapseConfig,
    opts: CoreOptions,
  ) {
    this.log = opts.log ?? (() => {});
    this.config = config;
    this.store = new StateStore(repoRoot, baseRef, opts.ephemeral ? undefined : path.join(repoRoot, ".synapse", "state.json"), () => this.defaultPolicy());
    this.worktrees = new WorktreeManager(repoRoot);
    this.ownership = new OwnershipService(this.store, repoRoot, this.log);
    this.agents = new AgentManager({
      store: this.store,
      worktrees: this.worktrees,
      presets: () => listPresets(this.config),
      onFilesChanged: (id, paths) => this.scheduleRefresh(id, paths),
      log: this.log,
      defaultPolicy: () => this.defaultPolicy(),
      onTurnEnd: (id, stopReason, error) => {
        void this.collab
          .onTurnEnd(id, stopReason, error)
          .catch((e: Error) => this.log(`task update failed: ${e.message}`))
          .then(() => this.goals.onTurnEnd(id, stopReason, error))
          .then(() => this.agentReviews.onTurnEnd(id, stopReason, error))
          .then(() => this.agentTests.onTurnEnd(id, stopReason))
          .then(() => (stopReason === "end_turn" ? this.combinedTests.onTurnEnd(id) : undefined))
          .then(() => this.moveAndTell(id))
          .then(() => this.mergeQueue.kick())
          .catch((e: Error) => this.log(`tests for ${id} failed to run: ${e.message}`));
      },
      mcpServerFor: (id) => this.mcpServerFor(id),
      checkEdit: (id, worktree, filePath, content, raw) => this.checkEdit(id, worktree, filePath, content, raw),
      trustedAgentSettings: () => this.config.trustedAgentSettings,
      hookConnection: (id) => this.hookConnection(id),
      readNotice: (id, filePath) => this.claims.readNotice(id, filePath),
      sandbox: () => ({ mode: this.config.sandbox ?? "auto", writable: this.config.sandboxWritable }),
    });
    this.claims = new ClaimService(this.store, this.ownership, this.repoRoot, () => this.config.claims ?? "refuse");
    this.combinedTests = new CombinedTests(this.store, this.repoRoot, () => this.config, this.log, () => this.scheduleConflictCheck());
    this.collab = new CollabService({
      store: this.store,
      agents: this.agents,
      config: () => this.config,
      refreshOwnership: (id) => this.ownership.refresh(id),
      log: this.log,
      isWaiting: (id) => this.claims.isWaiting(id),
    });
    this.transcripts = new TranscriptStore(this.store);
    this.agentTests = new AgentTestService({ store: this.store, agents: this.agents, config: () => this.config, refreshOwnership: (id) => this.ownership.refresh(id), log: this.log });
    this.goals = new GoalService({ store: this.store, agents: this.agents, collab: this.collab });
    this.comments = new CommentService({ store: this.store, agents: this.agents, collab: this.collab, ownership: this.ownership });
    this.agentReviews = new AgentReviewService(this.store, this.agents, this.comments);
    this.team = new TeamService({ store: this.store, config: () => this.config, log: this.log, onPeersChanged: () => this.scheduleConflictCheck() });
    this.reviews = new ReviewService({
      store: this.store,
      ownership: this.ownership,
      config: () => this.config,
      checkConflicts: () => this.checkConflicts(),
      resetAgent: (id, ref) => this.agents.reset(id, ref),
      log: this.log,
    });
    this.mergeQueue = new MergeQueue({ store: this.store, reviews: this.reviews, collab: this.collab, log: this.log });
  }

  static async open(opts: CoreOptions): Promise<SynapseCore> {
    const repoRoot = fs.realpathSync.native(await repoRootOf(opts.workspace));
    const config = await loadConfig(repoRoot);
    const baseRef = opts.baseRef ?? config.baseRef ?? (await currentBranch(repoRoot));
    if (!baseRef) throw new Error("Cannot determine the base branch: HEAD is detached. Check out a branch or set baseRef in synapse.config.json.");
    await revParse(repoRoot, baseRef);
    await ensureLocalExclude(repoRoot, "/.synapse/");
    const core = new SynapseCore(repoRoot, baseRef, config, opts);
    core.store.load();
    if (core.store.loadWarning) core.log(`warning: ${core.store.loadWarning}`);
    core.warnIgnoredPolicy();
    await core.team.start();
    // Agents restored from disk are stopped; refresh what they own.
    for (const a of core.store.listAgents()) void core.ownership.refresh(a.id).catch(() => {});
    core.scheduleConflictCheck();
    // Pinned decisions: notice when the base branch moves (a merge, or the person's own commits).
    core.baseWatch = setInterval(() => {
      void core.collab.checkDecisionAnchors().catch((e: Error) => core.log(`decision anchor check failed: ${e.message}`));
    }, 10_000);
    core.baseWatch.unref();
    return core;
  }

  private baseWatch?: NodeJS.Timeout;

  defaultPolicy(): AgentPolicy {
    return mergePolicy(DEFAULT_POLICY, this.config.policy);
  }

  /** A per-agent token for the restricted agent API; regenerated each core run. */
  agentToken(agentId: string): string {
    let t = this.agentTokens.get(agentId);
    if (!t) {
      t = randomBytes(24).toString("hex");
      this.agentTokens.set(agentId, t);
      addSecret(t);
    }
    return t;
  }

  agentForToken(token: string): string | undefined {
    for (const [agentId, t] of this.agentTokens) if (t === token && this.store.getAgent(agentId)) return agentId;
    return undefined;
  }

  /** Drops all that is kept by an agent's id: one added later under the same id is another agent. */
  private forgetAgent(id: string): void {
    this.agentTokens.delete(id);
    for (const refreshers of [this.refreshers, this.fullRefreshers]) {
      refreshers.get(id)?.cancel();
      refreshers.delete(id);
    }
    this.toMove.delete(id);
    this.ownership.forget(id);
    this.claims.forget(id);
    this.combinedTests.forget(id);
    this.agentTests.forget(id);
  }

  /** How the Claude CLI's hook script reaches this core as the agent (claude-hook.ts). */
  private hookConnection(agentId: string): { socket: string; agentToken: string; hookScript: string; nodePath: string } | undefined {
    const script = bundledScript("claude-hook");
    if (!script || !this.socket) return undefined;
    return { socket: this.socket, agentToken: this.agentToken(agentId), hookScript: script, nodePath: process.execPath };
  }

  private mcpServerFor(agentId: string): AcpMcpServerStdio | undefined {
    const script = mcpServerScript();
    if (!script || !this.socket) return undefined;
    const env = [
      { name: "SYNAPSE_SOCKET", value: this.socket },
      { name: "SYNAPSE_AGENT_TOKEN", value: this.agentToken(agentId) },
    ];
    if (process.env.ELECTRON_RUN_AS_NODE) env.push({ name: "ELECTRON_RUN_AS_NODE", value: "1" });
    return { name: "synapse", command: process.execPath, args: [script], env };
  }


  async reloadConfig(): Promise<void> {
    this.config = await loadConfig(this.repoRoot);
    this.warnIgnoredPolicy();
  }

  /** The repository's config asked for wider agent permissions, or names commands to run: say what was not applied, and how to accept it. */
  private warnIgnoredPolicy(): void {
    const untrusted = this.config.untrustedCommands;
    if (untrusted) {
      const message =
        `This repository's config names commands Synapse would run (${untrusted.commands.join("; ")}). ` +
        `They are not run until you trust them: "Synapse: Trust This Repository's Commands" in the editor, or \`synapse trust\`.`;
      this.log(`warning: ${message}`);
      this.store.emitEvent("core.log", { level: "warning", message });
    }
    const ignored = this.config.policyIgnored;
    if (!ignored?.length) return;
    const message =
      `synapse.config.json asks for wider agent permissions than Synapse's default, which a repository's own config cannot give: ${ignored.join("; ")}. ` +
      `Not applied. To accept them, put them in .synapse/config.json (not committed), or set "trustRepoPolicy": true there.`;
    this.log(`warning: ${message}`);
    this.store.emitEvent("core.log", { level: "warning", message });
  }

  /**
   * Trusts the repository's commands as they are now (the fingerprint the
   * person was shown): written to their own .synapse/config.json.
   */
  private async trustRepoCommands(fingerprint: string): Promise<{ commands: string[] }> {
    this.config = await loadConfig(this.repoRoot);
    const untrusted = this.config.untrustedCommands;
    if (!untrusted) throw new RpcError(ErrorCodes.Conflict, "This repository's config names no commands that need trust");
    if (fingerprint !== untrusted.fingerprint) throw new RpcError(ErrorCodes.Conflict, "The repository's commands changed since they were shown: look at them again");
    const tracked = (await runGit(this.repoRoot, ["ls-files", "--error-unmatch", "--", ".synapse/config.json"])).code === 0;
    if (tracked) throw new RpcError(ErrorCodes.Conflict, "This repository commits its own .synapse/config.json, so trust cannot be recorded there. Remove it from the repository first.");
    this.writeLocalConfig({ trustedRepoCommands: fingerprint });
    await this.reloadConfig();
    this.log(`trusted the repository's commands: ${untrusted.commands.join("; ")}`);
    return { commands: untrusted.commands };
  }

  /**
   * config.init: what the repository's files say about its tests, and (with
   * `write`) recording it. It never overwrites a config the repository
   * carries, and leaves a test command the person already set unless `force`.
   */
  private async initRepo(p: Exclude<ParamsOf<"config.init">, void>): Promise<InitPlan> {
    this.config = await loadConfig(this.repoRoot);
    const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
    const repoFile = path.join(this.repoRoot, "synapse.config.json");
    const localFile = path.join(this.repoRoot, ".synapse", "config.json");
    const readJson = (f: string): Record<string, unknown> | undefined => {
      try {
        return JSON.parse(fs.readFileSync(f, "utf8")) as Record<string, unknown>;
      } catch {
        return undefined;
      }
    };
    const file = p.shared ? "synapse.config.json" : ".synapse/config.json";
    const untrusted = this.config.untrustedCommands;

    const repoCfg = readJson(repoFile);
    if (repoCfg?.testCommand !== undefined) {
      // The repository chose its own commands; init does not rewrite them.
      return { file, existing: { file: "synapse.config.json", testCommand: str(repoCfg.testCommand), setupCommand: str(repoCfg.setupCommand) }, untrusted, written: false };
    }
    const localCfg = readJson(localFile);
    if (!p.shared && localCfg?.testCommand !== undefined && !p.force && !str(p.testCommand)) {
      return { file, existing: { file: ".synapse/config.json", testCommand: str(localCfg.testCommand), setupCommand: str(localCfg.setupCommand) }, untrusted, written: false };
    }

    const found = detectProject(this.repoRoot);
    const testCommand = str(p.testCommand) ?? found.testCommand;
    const setupCommand = str(p.setupCommand) ?? (str(p.testCommand) ? undefined : found.setupCommand);
    const plan: InitPlan = { file, testCommand, setupCommand, detectedFrom: str(p.testCommand) ? "given" : found.detectedFrom, untrusted, written: false };
    if (!p.write || !testCommand) return plan;

    const keys: Record<string, unknown> = { testCommand, ...(setupCommand ? { setupCommand } : {}) };
    if (p.shared) {
      fs.writeFileSync(repoFile, JSON.stringify({ ...(repoCfg ?? {}), ...keys }, null, 2) + "\n");
      // The person chose these commands just now (they were shown before writing), so they are
      // trusted; but only when they are all the repository's config names: other commands already
      // in it (agent presets) still need the person's own look.
      const after = await loadConfig(this.repoRoot);
      const ours = new Set(Object.entries(keys).map(([k, v]) => `${k}: ${JSON.stringify(v)}`));
      if (after.untrustedCommands && after.untrustedCommands.commands.every((x) => ours.has(x))) await this.trustRepoCommands(after.untrustedCommands.fingerprint);
    } else {
      const tracked = (await runGit(this.repoRoot, ["ls-files", "--error-unmatch", "--", ".synapse/config.json"])).code === 0;
      if (tracked) throw new RpcError(ErrorCodes.Conflict, "This repository commits its own .synapse/config.json. Use --shared, or set testCommand in synapse.config.json.");
      const next: Record<string, unknown> = { ...(localCfg ?? {}), ...keys };
      if (p.force && !setupCommand) delete next.setupCommand;
      fs.mkdirSync(path.dirname(localFile), { recursive: true });
      fs.writeFileSync(localFile, JSON.stringify(next, null, 2) + "\n");
    }
    await this.reloadConfig();
    this.log(`init: ${file} now runs tests with: ${testCommand}${setupCommand ? ` (setup: ${setupCommand})` : ""}`);
    return { ...plan, untrusted: this.config.untrustedCommands, written: true };
  }

  /** Merges keys into the person's own .synapse/config.json. */
  private writeLocalConfig(patch: Record<string, unknown>): void {
    const file = path.join(this.repoRoot, ".synapse", "config.json");
    let local: Record<string, unknown> = {};
    try {
      local = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    } catch {
      /* no local config yet */
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ ...local, ...patch }, null, 2) + "\n");
  }

  /** Team mode on for this clone: `.synapse/config.json` gets `team.enabled` (and the name and remote, when given). */
  private async enableTeam(name?: string, remote?: string): Promise<ReturnType<TeamService["status"]>> {
    let local: Record<string, unknown> = {};
    try {
      local = JSON.parse(fs.readFileSync(path.join(this.repoRoot, ".synapse", "config.json"), "utf8")) as Record<string, unknown>;
    } catch {
      /* no local config yet */
    }
    const team: Record<string, unknown> = { ...((local.team as Record<string, unknown> | undefined) ?? {}), enabled: true };
    if (name?.trim()) team.name = name.trim();
    if (remote?.trim()) team.remote = remote.trim();
    this.writeLocalConfig({ team });
    await this.reloadConfig();
    this.team.stop();
    await this.team.start();
    return this.team.sync();
  }

  /** Refreshes the agent's ownership soon; `paths` as in AgentManagerDeps.onFilesChanged. */
  scheduleRefresh(agentId: string, paths?: string[]): void {
    if (this.closed) return;
    this.ownership.touch(agentId, paths);
    if (paths) {
      let full = this.fullRefreshers.get(agentId);
      if (!full) this.fullRefreshers.set(agentId, (full = debounce(() => this.scheduleRefresh(agentId), FULL_REFRESH_MS, FULL_REFRESH_MAX_MS)));
      full();
    }
    let r = this.refreshers.get(agentId);
    if (!r) {
      const ms = this.config.ownershipDebounceMs ?? OWNERSHIP_REFRESH_MS;
      r = debounce(() => {
        void this.ownership
          .refreshTouched(agentId)
          .then(() => {
            this.scheduleConflictCheck();
            if (this.team.status().enabled) this.team.syncSoon();
            return this.comments.relocate(agentId);
          })
          .catch((err: Error) => this.log(`ownership refresh failed for ${agentId}: ${err.message}`));
      }, ms, Math.max(ms, OWNERSHIP_REFRESH_MAX_MS));
      this.refreshers.set(agentId, r);
    }
    r();
  }

  /** Whether an agent's edit may go ahead (claims.ts): refused once with the reason, then the person decides. */
  private async checkEdit(agentId: string, worktree: string, filePath: string | undefined, content: AcpDiffContent[] | undefined, raw: unknown): Promise<EditVerdict> {
    const edit = await proposedEdit(worktree, filePath, content, raw);
    if (!edit) return { action: "allow" };
    const o = await this.claims.check(agentId, edit);
    if (!o) return { action: "allow" };
    const holder = this.store.getAgent(o.holder)?.name ?? o.holder;
    const me = this.store.getAgent(agentId)?.name ?? agentId;
    const what = o.calls ? `${holder}'s ${o.calls.signatureOwner === o.holder ? "change to" : "calls to"} \`${o.calls.symbol}\`` : `${holder}'s lines ${o.lines[0]}–${o.lines[1]} of ${o.path}`;
    if (this.claims.decide(agentId, o) === "ask") return { action: "ask", note: o.calls ? `Breaks with ${what}` : `Overlaps ${what}` };
    this.log(`claims: stopped ${me}'s edit to ${edit.path} (${o.calls ? `it does not fit ${what}` : `${holder} is changing lines ${o.lines[0]}–${o.lines[1]}`})`);
    const cycle = this.claims.deadlock();
    if (cycle) this.log(`warning: ${cycle.map((id) => this.store.getAgent(id)?.name ?? id).join(" and ")} are each waiting for lines the other is changing. Let one of them finish, or reset one.`);
    return { action: "refuse", message: this.claims.explain(o, agentId) };
  }

  /** Agents told lines are free while busy: moved onto the new base and told after their turn. */
  private readonly toMove = new Map<string, string>();

  /**
   * Tells agents waiting for another agent's lines that they are free. The
   * lines are usually free because that work was merged: the waiting agent is
   * first moved onto the new base (keeping its own work), so it changes the
   * merged version, not the old one.
   */
  private releaseClaims(): void {
    for (const { agentId, overlap, taskId } of this.claims.released()) {
      const holder = this.store.getAgent(overlap.holder)?.name ?? overlap.holder;
      // Back to the agent's own task, restated: E2b's refused agent, told only
      // that the lines were free, took up the other agent's task instead.
      // Only a task still in progress (the person may have closed it meanwhile).
      const found = taskId ? this.store.getTask(taskId) : undefined;
      const task = found?.status === "in_progress" ? found : undefined;
      const desc = task?.description?.trim();
      const back = task
        ? `Go back to your own task "${task.title}"${desc ? `:\n\n${desc.length > 2000 ? `${desc.slice(0, 2000)}…` : desc}\n\n` : ". "}Finish it, then end with a short summary of what you changed.`
        : "Go back to your own task and finish it.";
      this.toMove.set(
        agentId,
        [
          overlap.calls
            ? `${holder}'s work, which your edit to \`${overlap.calls.symbol}\` would have broken with, is merged or set aside now. Look at \`${overlap.calls.symbol}\` in ${overlap.path} as it is now before you go on.`
            : `Lines ${overlap.lines[0]}–${overlap.lines[1]} of ${overlap.path}, which ${holder} was changing, are free now. Read ${overlap.path} again before you edit it: it may now have ${holder}'s change.`,
          back,
        ].join("\n"),
      );
      void this.moveAndTell(agentId);
    }
  }

  private async moveAndTell(agentId: string): Promise<void> {
    const text = this.toMove.get(agentId);
    const a = this.store.getAgent(agentId);
    if (!text || !a) return void this.toMove.delete(agentId);
    if (a.status === "working" || a.status === "awaiting-approval" || a.status === "starting") return; // after its turn
    this.toMove.delete(agentId);
    try {
      const moved = await this.agents.moveOntoBase(agentId);
      const note = moved ? "" : " Your worktree could not be moved onto the latest base (your work does not merge onto it); the person decides what to do.";
      if (!moved) this.log(`warning: ${a.name}'s work does not merge onto the latest ${this.store.baseRef}; it stays on its old base`);
      if (a.status === "idle") this.agents.prompt(agentId, text + note, undefined, "synapse");
    } catch (err) {
      this.log(`could not tell ${agentId} that lines are free: ${(err as Error).message}`);
    }
  }

  async refreshOwnership(agentId?: string) {
    const ids = agentId ? [agentId] : this.store.listAgents().map((a) => a.id);
    for (const id of ids) if (!this.store.getAgent(id)) throw new RpcError(ErrorCodes.NotFound, `No agent "${id}"`);
    await mapLimit(ids, CONCURRENCY, async (id) => {
      await this.ownership.refresh(id);
      await this.comments.relocate(id);
    });
    await this.checkConflicts();
    return this.store.allOwnership().filter((o) => ids.includes(o.agentId));
  }

  /** Method names defined by more than one type, per base (conflicts.ts findAmbiguousMethods). */
  private readonly ambiguityCache = new Map<string, boolean>();

  async checkConflicts(): Promise<Conflict[]> {
    await this.conflictSerializer.run("conflicts", async () => {
      const local = this.store.listAgents();
      // Teammates' agents (team mode) take part; only conflicts that involve one of ours are kept.
      const peers = this.team.peers();
      const peerDetails = new Map(peers.map((p) => [p.agent.id, p.details]));
      const ownership = [...this.store.allOwnership(), ...peers.map((p) => p.ownership)];
      const textConflicts = await computeTextConflicts(this.repoRoot, ownership);
      const mine = new Set(local.map((a) => a.id));
      const conflicts = (
        await detectConflictsChecked(
          {
            agents: [...local, ...peers.map((p) => p.agent as AgentState)],
            ownership,
            details: (id) => peerDetails.get(id) ?? this.ownership.detailsFor(id),
            textConflicts,
          },
          this.repoRoot,
          this.store.baseRef,
          this.ambiguityCache,
        )
      ).filter((c) => c.agents.some((a) => mine.has(a)));
      await this.collab.checkDecisionAnchors().catch((e: Error) => this.log(`decision anchor check failed: ${e.message}`));
      conflicts.push(...detectDecisionConflicts(this.store.listDecisions(), this.store.listAgents(), ownership));
      conflicts.push(...this.combinedTests.conflicts().filter((c) => c.agents.some((a) => mine.has(a))));
      this.store.setConflicts(conflicts);
      this.releaseClaims();
    });
    return this.store.getConflicts();
  }

  /** Method table served over JSON-RPC. */
  handlers(): CoreHandlers {
    return {
      "state.get": () => this.store.snapshot(),
      "agents.presets": () => listPresets(this.config),
      "agents.list": () => this.store.listAgents(),
      "agents.add": (p) => this.agents.add(p ?? {}),
      "agents.remove": async (p) => {
        await this.agents.remove(req(p, "id"), p.keepWorktree);
        this.forgetAgent(p.id);
        this.scheduleConflictCheck();
        return null;
      },
      "agents.start": (p) => this.agents.start(req(p, "id")),
      "agents.stop": (p) => this.agents.stop(req(p, "id")),
      "agents.restart": (p) => this.agents.restart(req(p, "id")),
      "agents.openTerminal": (p) => this.agents.openTerminal(req(p, "id"), !!p.typesPrompts),
      "agents.closeTerminal": (p) => this.agents.closeTerminal(req(p, "id")),
      "agents.steer": (p) => this.agents.steer(req(p, "id"), req(p, "text"), p.mode ?? "next"),
      "agents.diff": (p) => this.comments.diff(req(p, "id"), p.path),
      "agents.test": (p) => this.agentTests.runNow(req(p, "id")),
      "agents.rewind": async (p) => {
        const entry = this.transcripts.list(req(p, "id")).find((e) => e.n === p.n);
        if (!entry?.checkpoint) throw new RpcError(ErrorCodes.NotFound, "No checkpoint before that turn (it may be older than the 30 kept)");
        return this.agents.rewind(p.id, entry.checkpoint, `before turn ${p.n}`);
      },
      "agents.transcript": (p) => {
        if (!this.store.getAgent(req(p, "id"))) throw new RpcError(ErrorCodes.NotFound, `No agent "${p.id}"`);
        return this.transcripts.list(p.id, p.from, p.limit);
      },
      "comments.list": (p) => this.comments.list(p?.agentId),
      "comments.add": (p) => this.comments.add(p),
      "team.status": () => this.team.status(),
      "team.sync": () => this.team.sync(),
      "team.enable": (p) => this.enableTeam(p?.name, p?.remote),
      // Read again: the person may have just edited the config.
      "config.untrustedCommands": async () => {
        this.config = await loadConfig(this.repoRoot);
        return this.config.untrustedCommands ?? null;
      },
      "config.trustRepoCommands": (p) => this.trustRepoCommands(String(p?.fingerprint ?? "")),
      "config.init": (p) => this.initRepo(p ?? {}),
      "team.leave": () => this.team.leave(),
      "team.adopt": async (p) => {
        if (this.team.role() !== "editor") throw new RpcError(ErrorCodes.Unauthorized, "Viewers in team mode cannot continue teammates' work");
        const peer = this.team.peerAgent(req(p, "from"));
        if (!peer) throw new RpcError(ErrorCodes.NotFound, `No teammate's agent "${p.from}" (sync the team first)`);
        const r = await this.collab.adoptFromTeammate(peer, req(p, "to"), p.note);
        this.team.addClaim({ byAgent: r.to.id, agent: peer.id, task: peer.task });
        return r;
      },
      "team.dismissClaim": (p) => this.team.dismissClaim(req(p, "id")),
      "comments.resolve": (p) => this.comments.resolve(req(p, "id"), p.status),
      "agents.takeover": (p) => this.collab.takeover(req(p, "from"), req(p, "to"), { taskId: p.taskId, note: p.note }),
      "agents.prompt": (p) => {
        const id = req(p, "id");
        const agent = this.store.getAgent(id);
        if (!agent) throw new RpcError(ErrorCodes.NotFound, `No agent "${id}"`);
        // Pending messages ride along with the person's prompt, as data.
        const before = this.collab.pendingFor(id);
        const text = this.collab.composePrompt(id, req(p, "text"), false);
        try {
          this.agents.prompt(id, text);
        } catch (err) {
          // Not sent: put the messages back.
          for (const m of before) this.store.putMessage({ ...m, status: "pending", deliveredAt: undefined });
          throw err;
        }
        return { accepted: true as const };
      },
      "agents.cancel": (p) => {
        this.agents.cancel(req(p, "id"));
        return null;
      },
      "agents.reset": (p) => this.agents.reset(req(p, "id"), p.ref),
      "ownership.get": (p) => this.store.allOwnership().filter((o) => !p?.agentId || o.agentId === p.agentId),
      "ownership.refresh": (p) => this.refreshOwnership(p?.agentId),
      "ownership.forFile": (p) => this.ownership.markersFor(req(p, "path"), p.content),
      "conflicts.list": () => this.store.getConflicts(),
      "conflicts.check": () => this.checkConflicts(),
      "conflicts.tell": (p) => tellAboutConflict(this.store, this.agents, req(p, "id"), req(p, "agentId")),
      "approvals.list": (p) => this.store.listApprovals(p?.all),
      "approvals.resolve": (p) => this.agents.resolveApproval(req(p, "id"), p.optionId, p.reject),
      "review.prepare": (p) => this.reviews.prepare(p?.agents, p?.runTests ?? true),
      "review.get": (p) => {
        const r = this.store.getReview(req(p, "id"));
        if (!r) throw new RpcError(ErrorCodes.NotFound, `No review "${p.id}"`);
        return r;
      },
      "review.list": () => this.store.listReviews(),
      "review.diff": async (p) => ({ diff: await this.reviews.diff(req(p, "id"), p.path) }),
      "review.fileContent": async (p) => ({ content: await this.reviews.fileContent(req(p, "id"), req(p, "path"), p.side ?? "merged") }),
      "review.merge": async (p) => {
        const r = await this.reviews.merge(req(p, "id"), { resetAgents: p.resetAgents, force: p.force });
        // The base moved: flag decisions whose pinned code the merge changed.
        await this.collab.checkDecisionAnchors().catch((e: Error) => this.log(`decision anchor check failed: ${e.message}`));
        return r;
      },
      "review.discard": (p) => this.reviews.discard(req(p, "id")),
      "agents.setPolicy": (p) => this.agents.setPolicy(req(p, "id"), req(p, "policy")),
      "agents.setAppearance": (p) => this.agents.setAppearance(req(p, "id"), { color: p.color, icon: p.icon }),
      "policy.evaluate": (p) => this.agents.evaluate(req(p, "agentId"), req(p, "query")),
      "audit.list": (p) => this.store.listAudit(p?.agentId, p?.limit),
      "tasks.list": () => this.collab.listTasks(),
      "tasks.create": (p) => this.collab.createTask(p),
      "tasks.update": (p) => this.collab.updateTask({ ...p, id: req(p, "id") }),
      "tasks.remove": (p) => {
        this.collab.removeTask(req(p, "id"));
        return null;
      },
      "tasks.start": (p) => this.collab.startTask(req(p, "id")),
      "tasks.setStatus": (p) => this.collab.setStatus(req(p, "id"), req(p, "status")),
      "comments.tell": (p) => this.comments.tell(req(p, "id")),
      "agents.review": (p) => this.agentReviews.start(req(p, "reviewerId"), req(p, "targetId")),
      "queue.add": (p) => this.mergeQueue.add(req(p, "agentId"), p.taskId),
      "queue.remove": (p) => this.mergeQueue.remove(req(p, "id")),
      "queue.retry": (p) => this.mergeQueue.retry(req(p, "id")),
      "goals.split": (p) => this.goals.split(req(p, "goal"), req(p, "agentId")),
      "goals.accept": (p) => this.goals.accept(req(p, "id"), p.tasks, { autoStart: p.autoStart, planFirst: p.planFirst }),
      "goals.discard": (p) => this.goals.discard(req(p, "id")),
      "tasks.approvePlan": (p) => this.collab.approvePlan(req(p, "id"), p.plan),
      "tasks.revisePlan": (p) => this.collab.revisePlan(req(p, "id"), req(p, "feedback")),
      "messages.list": (p) => this.collab.listMessages(p?.agentId),
      "messages.send": (p) => this.collab.send("human", { ...p, to: req(p, "to") }),
      "messages.release": (p) => this.collab.release(req(p, "id")),
      "messages.reject": (p) => this.collab.reject(req(p, "id")),
      "decisions.list": () => this.collab.listDecisions(),
      "decisions.add": (p) => this.collab.addDecision("human", p),
      "decisions.resolve": (p) => {
        const d = this.collab.resolveDecision(req(p, "id"), req(p, "status"));
        this.scheduleConflictCheck(); // only accepted decisions raise conflicts
        return d;
      },
      "decisions.pin": async (p) => {
        const d = await this.collab.pinDecision(req(p, "id"), { path: req(p, "path"), symbol: p.symbol, line: p.line });
        this.scheduleConflictCheck();
        return d;
      },
      "decisions.unpin": (p) => {
        const d = this.collab.unpinDecision(req(p, "id"), { path: req(p, "path"), symbol: p.symbol });
        this.scheduleConflictCheck();
        return d;
      },
      "decisions.repin": (p) => this.collab.repinDecision(req(p, "id")),
      "core.shutdown": () => {
        setImmediate(() => this.emitShutdown());
        return null;
      },
      "core.diagnose": async (p) => {
        this.config = await loadConfig(this.repoRoot);
        const clientEnv = Array.isArray(p?.clientEnv) ? p.clientEnv.filter((k): k is string => typeof k === "string") : undefined;
        return { checks: await diagnose({ repoRoot: this.repoRoot, baseRef: this.store.baseRef, config: this.config, presets: listPresets(this.config), clientEnv }) };
      },
    };
  }

  /** The restricted method table for an agent's MCP server, bound to that agent. */
  agentHandlers(agentId: string): AgentHandlers {
    return {
      "agent.tasks": () => this.collab.agentTasks(),
      "agent.inbox": () => this.collab.agentInbox(agentId),
      "agent.send": (p) => this.collab.send(agentId, { ...p, to: req(p, "to") }),
      "agent.decisions": () => this.collab.listDecisions().filter((d) => d.status === "accepted"),
      "agent.proposeDecision": (p) => this.collab.addDecision(agentId, p),
      "agent.completeTask": (p) => this.collab.agentCompleteTask(agentId, req(p, "taskId"), p.summary ?? ""),
      "agent.hook": (p) => this.agents.onHook(agentId, p),
    };
  }

  private emitShutdown(): void {
    this.store.emit("shutdown");
  }

  get version(): string {
    return CORE_API_VERSION;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.baseWatch) clearInterval(this.baseWatch);
    this.team.stop();
    for (const r of [...this.refreshers.values(), ...this.fullRefreshers.values()]) r.cancel();
    this.scheduleConflictCheck.cancel();
    await this.agents.shutdown();
    this.store.close();
    this.transcripts.flush();
  }
}

function req<T extends object, K extends keyof T>(params: T | undefined, key: K): NonNullable<T[K]> {
  const v = params?.[key];
  if (v === undefined || v === null || v === "") throw new RpcError(ErrorCodes.InvalidParams, `Missing parameter: ${String(key)}`);
  return v as NonNullable<T[K]>;
}
