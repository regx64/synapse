import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { AddAgentParams, AgentIcon, AgentPayer, AgentPolicy, AgentState, TurnUsage, UsageCost, Approval, AuditEntry, Guidance, PermissionQuery, PolicyDecision, PresetInfo, ToolCallSummary, TurnPurpose, WorktreeInfo } from "@synapse/protocol";
import { AGENT_ICONS, CORE_API_VERSION, ErrorCodes, RpcError } from "@synapse/protocol";
import { AcpAgentProcess, type AcpMcpServerStdio, type AcpPermissionOutcome, type AcpPermissionRequest, type AcpPlanUpdate, type AcpSessionUpdate, type AcpToolCallUpdate } from "./acp.js";
import { ClaudeCliProcess, claudeCliArgs, lastAssistantText, newCliSessionId, rawInputOf, toolClass, toolKindOf, toolLocations, toolPath, toolTitle, writeClaudeCliFiles, type ClaudeCliFiles } from "./claude-cli.js";
import type { HookCall, TerminalLaunch } from "@synapse/protocol";
import type { StateStore } from "./store.js";
import type { WorktreeManager } from "./worktrees.js";
import { AGENT_COLORS, AGENT_ID_RE, debounce, isInside, nowIso, randomId, realpathLoose, shortHash, toPosix, truncateTail } from "./util.js";
import { git, revParse, snapshotWorktree } from "./git.js";
import { changedPart } from "./linediff.js";
import { commandFromRawInput, evaluatePermission, isRisky, matchesAny, mergePolicy, pathFromRawInput, urlFromRawInput, validatePolicy } from "./policy.js";
import { addSecret, redact } from "./redact.js";
import { AGENT_SETTINGS } from "./config.js";
import { installedNpxLaunch } from "./npx.js";
import { sandboxCommand, sandboxMissingReason, type SandboxMode } from "./sandbox.js";

const MAX_TOOL_CALLS = 30;
const MAX_GUIDANCE = 4000;
const MAX_MESSAGE_TAIL = 4000;
/** What is kept of one reply, for what Synapse reads from it (a goal's tasks, a review, a plan). */
const MAX_REPLY = 200_000;

/** Checkpoints kept per agent (one per turn). */
export const CHECKPOINTS_KEPT = 30;

export interface AgentManagerDeps {
  store: StateStore;
  worktrees: WorktreeManager;
  presets: () => PresetInfo[];
  /**
   * Called when an agent's files may have changed: `paths` (relative to its
   * worktree), or any of them. An empty list: something did, and file watching
   * reports what.
   */
  onFilesChanged: (agentId: string, paths?: string[]) => void;
  log: (msg: string) => void;
  /** The workspace default policy (DEFAULT_POLICY plus synapse.config.json). */
  defaultPolicy: () => AgentPolicy;
  /** Called when a prompt turn ends. */
  onTurnEnd?: (agentId: string, stopReason: string, error?: string) => void;
  /** The Synapse MCP server to give an agent's session, if any. */
  mcpServerFor?: (agentId: string) => AcpMcpServerStdio | undefined;
  /**
   * Whether an edit may go ahead given what other agents are changing (see
   * claims.ts): allowed, refused (the agent is told why), or asked of the person.
   */
  checkEdit?: (agentId: string, worktree: string, filePath: string | undefined, content: AcpDiffContent[] | undefined, raw: unknown) => Promise<EditVerdict>;
  /** What to tell an agent that has just read a file (claims.ts readNotice), if anything. */
  readNotice?: (agentId: string, filePath: string) => Promise<string | undefined>;
  /** The repository's agent CLI settings files the person trusted (path → blob id), if any (config.ts). */
  trustedAgentSettings?: () => Record<string, string> | undefined;
  /** How the Claude CLI's hook script reaches the core as this agent, if it can. */
  hookConnection?: (agentId: string) => { socket: string; agentToken: string; hookScript: string; nodePath: string } | undefined;
  /** The OS sandbox setting (config.ts `sandbox`, `sandboxWritable`). */
  sandbox?: () => { mode: SandboxMode; writable?: string[] };
}

/** An agent's running process: an ACP agent, or the Claude CLI in stream-json mode. */
type AgentProc = AcpAgentProcess | ClaudeCliProcess;

/** Credentials agents read from their environment, most specific first: what each one bills. */
const CREDENTIALS: { variable: string; kind: AgentPayer["kind"]; label: string }[] = [
  { variable: "CLAUDE_CODE_USE_BEDROCK", kind: "cloud", label: "Amazon Bedrock" },
  { variable: "CLAUDE_CODE_USE_VERTEX", kind: "cloud", label: "Google Vertex AI" },
  { variable: "GOOGLE_GENAI_USE_VERTEXAI", kind: "cloud", label: "Google Vertex AI" },
  { variable: "ANTHROPIC_API_KEY", kind: "api-key", label: "Anthropic API key" },
  { variable: "CODEX_API_KEY", kind: "api-key", label: "OpenAI API key" },
  { variable: "OPENAI_API_KEY", kind: "api-key", label: "OpenAI API key" },
  { variable: "GEMINI_API_KEY", kind: "api-key", label: "Gemini API key" },
  { variable: "GOOGLE_API_KEY", kind: "api-key", label: "Google API key" },
];
/** Which credentials each preset's agent reads (others it ignores). */
const PRESET_CREDENTIALS: Record<string, string[]> = {
  claude: ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "ANTHROPIC_API_KEY"],
  "claude-cli": ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "ANTHROPIC_API_KEY"],
  codex: ["CODEX_API_KEY", "OPENAI_API_KEY"],
  gemini: ["GOOGLE_GENAI_USE_VERTEXAI", "GEMINI_API_KEY", "GOOGLE_API_KEY"],
};

/**
 * Whose account an agent's turns are billed to, from the credentials it will
 * find in its environment: names and where they come from, never values.
 * Without one, the agent uses its own sign-in (or, for the mock, nothing).
 */
export function payerOf(preset: string | undefined, agentEnv: Record<string, string>, coreEnv: NodeJS.ProcessEnv = process.env): AgentPayer | undefined {
  if (preset === "mock") return undefined;
  const wanted = PRESET_CREDENTIALS[preset ?? ""];
  for (const c of CREDENTIALS) {
    if (wanted && !wanted.includes(c.variable)) continue;
    const from = agentEnv[c.variable] ? "agent" : coreEnv[c.variable] ? "environment" : undefined;
    if (from) return { kind: c.kind, label: c.label, variable: c.variable, from };
  }
  return { kind: "sign-in", label: "the agent's own sign-in" };
}

/** The cost of a turn: how much the session's cumulative cost grew. */
function costDelta(before: UsageCost | undefined, after: UsageCost | undefined): UsageCost | undefined {
  if (!after) return undefined;
  if (before && before.currency !== after.currency) return undefined;
  const amount = Math.max(0, after.amount - (before?.amount ?? 0));
  return { amount: Math.round(amount * 1e6) / 1e6, currency: after.currency };
}

/** What agents and their APIs say when an account's usage, quota or rate limit is reached. */
const USAGE_LIMIT = /(usage|rate|quota|token|request)[ _-]?limit|quota (exceeded|exhausted)|exceeded (your|the) (current )?(quota|limit)|resource[ _]?exhausted|too many requests|\b429\b|insufficient[ _]quota|credit balance is too low|out of credits|limit (reached|exceeded)/i;

/** The line that says so, if a turn's error or the end of its message says the account ran out. */
export function usageLimitIn(...texts: (string | undefined)[]): string | undefined {
  for (const t of texts) {
    if (!t) continue;
    const line = t.split("\n").map((l) => l.trim()).filter(Boolean).reverse().find((l) => USAGE_LIMIT.test(l));
    if (line) return line.length > 200 ? `${line.slice(0, 197)}…` : line;
  }
  return undefined;
}

/** Reads close together are told in one interruption. */
const READ_NOTICE_DELAY_MS = 1000;

/** An ACP tool call's content, as far as edits go. */
export type AcpDiffContent = { type?: string; path?: string; oldText?: string | null; newText?: string };
export type EditVerdict = { action: "allow" } | { action: "refuse"; message: string } | { action: "ask"; note: string };
const EDIT_KINDS = new Set(["edit", "delete", "move"]);

/**
 * Agent lifecycle (add, start, stop, restart, remove) and the ACP client
 * handlers: file access confined to the agent's worktree, permission requests
 * routed to the person as approvals, and session updates mapped to state.
 */
export class AgentManager {
  private readonly procs = new Map<string, AgentProc>();
  private sandboxWarned = false;
  /** Terminal-mode turns Synapse typed in itself (the prompt hook that follows is not a new turn). */
  private readonly typedPrompts = new Set<string>();
  /** Terminal-mode agents whose terminal is an editor's, which types Synapse's prompts in. */
  private readonly terminalTypes = new Set<string>();
  /** Agents whose turn end is handled by a takeover, not by the task graph. */
  private readonly takingOver = new Set<string>();
  private readonly turnWaiters = new Map<string, (() => void)[]>();
  private readonly pendingPermissions = new Map<string, { agentId: string; resolve: (o: AcpPermissionOutcome) => void; options: Approval["options"] }>();
  private readonly watchers = new Map<string, fs.FSWatcher>();
  /** Tool calls that went through a permission request, and raw inputs seen, for the audit log. */
  private readonly askedToolCalls = new Set<string>();
  private readonly toolInputs = new Map<string, unknown>();
  /**
   * Edits a permission request already decided (editKey → when, and what was
   * decided), so fs/write_text_file does not decide it again: `overlap`,
   * whether it may touch another agent's work; `asked`, the person allowed it.
   */
  private readonly decidedEdits = new Map<string, { at: number; overlap: boolean; asked: boolean }>();
  /** Agents the person told "always allow" for an edit: their writes are not asked about until they start again or their policy is set. */
  private readonly editsAllowed = new Set<string>();
  /** Agents that ran a tool since their last message text (the next text starts a new paragraph). */
  private readonly afterTool = new Set<string>();
  /** The last message whole: the state has only its tail (`lastMessage`), as it goes to every view. */
  private readonly replies = new Map<string, string>();
  /** The end of each agent's stderr during its current turn. */
  private readonly stderrTail = new Map<string, string>();
  /** The session's cost when each agent's current turn began. */
  private readonly costAtTurnStart = new Map<string, UsageCost | undefined>();
  /** Notices waiting to be told to an agent, and the timer that tells them. */
  private readonly readNotices = new Map<string, { texts: string[]; timer: NodeJS.Timeout }>();

  constructor(private readonly deps: AgentManagerDeps) {}

  private get store(): StateStore {
    return this.deps.store;
  }

  private require(id: string) {
    const a = this.store.getAgent(id);
    if (!a) throw new RpcError(ErrorCodes.NotFound, `No agent with id "${id}"`);
    return a;
  }

  async add(params: AddAgentParams): Promise<AgentState> {
    const presets = this.deps.presets();
    const preset = params.preset ? presets.find((p) => p.id === params.preset) : undefined;
    if (params.preset && !preset) throw new RpcError(ErrorCodes.InvalidParams, `Unknown preset "${params.preset}". Known: ${presets.map((p) => p.id).join(", ")}`);
    const command = params.command ?? preset?.command;
    if (!command) throw new RpcError(ErrorCodes.InvalidParams, "Give a preset or a command");

    const existing = new Set(this.store.listAgents().map((a) => a.id));
    let id = params.id ?? preset?.id ?? "agent";
    if (!params.id) {
      const base = id;
      for (let n = 2; existing.has(id); n++) id = `${base}-${n}`;
    }
    if (!AGENT_ID_RE.test(id)) throw new RpcError(ErrorCodes.InvalidParams, `Invalid agent id "${id}": use lowercase letters, digits and dashes`);
    if (existing.has(id)) throw new RpcError(ErrorCodes.Conflict, `Agent "${id}" already exists`);

    const usedColors = new Set(this.store.listAgents().map((a) => a.color));
    const color =
      params.color ??
      (preset && !usedColors.has(preset.color) ? preset.color : AGENT_COLORS.find((c) => !usedColors.has(c)) ?? AGENT_COLORS[existing.size % AGENT_COLORS.length]!);

    if (params.color !== undefined && !/^#[0-9a-fA-F]{6}$/.test(params.color)) throw new RpcError(ErrorCodes.InvalidParams, `Color must be #rrggbb, not "${params.color}"`);
    if (params.icon !== undefined && !(AGENT_ICONS as readonly string[]).includes(params.icon)) throw new RpcError(ErrorCodes.InvalidParams, `Unknown icon "${params.icon}" (one of ${AGENT_ICONS.join(", ")})`);
    if (params.policy) this.checkedPolicy(mergePolicy(this.deps.defaultPolicy(), params.policy));
    for (const v of Object.values(params.env ?? {})) addSecret(v);
    const worktree = await this.deps.worktrees.create(id, this.store.baseRef);
    const now = nowIso();
    const agent = this.store.addAgent(
      {
        id,
        name: params.name ?? (preset ? (id === preset.id ? preset.name : `${preset.name} ${id.slice(preset.id.length + 1)}`) : id),
        color: color.toLowerCase(),
        ...(params.icon && params.icon !== "dot" ? { icon: params.icon } : {}),
        preset: preset?.id,
        command,
        args: params.args ?? preset?.args ?? [],
        status: "stopped",
        worktree,
        policy: this.checkedPolicy(mergePolicy(this.deps.defaultPolicy(), params.policy)),
        toolCalls: [],
        createdAt: now,
        updatedAt: now,
      },
      params.env,
    );
    this.deps.log(`agent ${id} added (worktree ${worktree.path})`);
    if (params.start) return this.start(id);
    return agent;
  }

  async remove(id: string, keepWorktree = false): Promise<void> {
    this.require(id);
    await this.stop(id);
    if (!keepWorktree) await this.deps.worktrees.remove(id, { deleteBranch: true });
    // Its checkpoints go too.
    const refs = (await git(this.store.repoRoot, ["for-each-ref", "--format=%(refname)", `refs/synapse/checkpoints/${id}/`]).catch(() => "")).split("\n").filter(Boolean);
    for (const ref of refs) await git(this.store.repoRoot, ["update-ref", "-d", ref]).catch(() => {});
    // The agent CLI's own home (Codex keeps the API key login and its state there).
    fs.rmSync(agentHome(this.store.repoRoot, id), { recursive: true, force: true });
    this.replies.delete(id);
    this.store.removeAgent(id);
  }

  /**
   * The agent CLI's settings files in a worktree that are not the versions the
   * person trusted (a repository's own, or ones an agent wrote there itself).
   */
  private async untrustedAgentSettings(preset: string | undefined, worktree: string): Promise<string[]> {
    const files = (preset && AGENT_SETTINGS[preset]) || [];
    const present = files.filter((f) => fs.existsSync(path.join(worktree, f)));
    if (!present.length) return [];
    const trusted = this.deps.trustedAgentSettings?.() ?? {};
    const out: string[] = [];
    for (const f of present) {
      // Blob ids, as git computes them (line endings normalized like the commit's).
      const oid = await git(worktree, ["hash-object", "--", f]).catch(() => "");
      if (!oid || trusted[f] !== oid) out.push(f);
    }
    return out;
  }

  /**
   * The agent's command, confined to its worktree by the OS sandbox when
   * there is one (sandbox.ts). "on" without a sandbox: the agent does not start.
   */
  private confined(id: string, command: string, args: string[]): { command: string; args: string[] } {
    const cfg = this.deps.sandbox?.() ?? { mode: "auto" as SandboxMode };
    if (cfg.mode === "off") return { command, args };
    const agent = this.require(id);
    const wrapped = sandboxCommand(command, args, { repoRoot: this.store.repoRoot, worktree: agent.worktree.path, agentHome: agentHome(this.store.repoRoot, id), writable: cfg.writable });
    if (wrapped) return wrapped;
    if (cfg.mode === "on") {
      const message = `${agent.name} was not started: "sandbox" is "on" and ${sandboxMissingReason()}`;
      this.store.updateAgent(id, { status: "error", error: message });
      throw new RpcError(ErrorCodes.Conflict, message);
    }
    if (!this.sandboxWarned) {
      this.sandboxWarned = true;
      const message = `Agents run without an OS sandbox: their own tools can write outside their worktrees. ${sandboxMissingReason()}`;
      this.deps.log(`warning: ${message}`);
      this.store.emitEvent("core.log", { level: "warning", message });
    }
    return { command, args };
  }

  async start(id: string): Promise<AgentState> {
    const agent = this.require(id);
    if (this.procs.get(id)?.running) return this.store.listAgents().find((a) => a.id === id)!;
    this.editsAllowed.delete(id);
    if (agent.mode === "terminal") throw new RpcError(ErrorCodes.Conflict, `${agent.name} runs in a terminal. Close the terminal to bring it back to the chat panel.`);
    if (!fs.existsSync(agent.worktree.path)) {
      // The worktree was removed outside Synapse; recreate it.
      const wt = await this.deps.worktrees.create(id, agent.worktree.baseRef);
      this.store.updateAgent(id, { worktree: wt });
    }
    const env: Record<string, string> = { ...this.store.getAgentEnv(id), SYNAPSE_AGENT_ID: id };
    const required = this.deps.presets().find((p) => p.id === agent.preset)?.requiresEnv;
    if (required && !required.anyOf.some((k) => env[k] || process.env[k])) {
      const message = `${agent.name} needs one of ${required.anyOf.join(", ")}. ${required.reason}`;
      this.store.updateAgent(id, { status: "error", error: message });
      throw new RpcError(ErrorCodes.InvalidParams, message);
    }
    // The agent CLI's own settings in the worktree (hooks, MCP servers, permission rules):
    // only the versions the person trusted. Claude can run without them; Codex and Gemini cannot.
    const untrusted = await this.untrustedAgentSettings(agent.preset, agent.worktree.path);
    let sessionMeta: Record<string, unknown> | undefined;
    if (untrusted.length) {
      const what = untrusted.join(", ");
      if (agent.preset === "claude" || this.isClaudeCli(agent)) {
        if (agent.preset === "claude") sessionMeta = { claudeCode: { options: { settingSources: ["user"] } } };
        const message = `${agent.name} runs without this repository's ${what} (hooks, MCP servers, permission rules) and its CLAUDE.md, until you trust them ("Synapse: Trust This Repository's Commands", or \`synapse trust\`).`;
        this.deps.log(`warning: ${message}`);
        this.store.emitEvent("core.log", { level: "warning", message });
      } else {
        const message = `${agent.name} was not started: its worktree has ${what}, which ${agent.preset === "codex" ? "Codex" : "Gemini CLI"} would apply (MCP servers, hooks, approval settings) and Synapse cannot turn off. Trust them first ("Synapse: Trust This Repository's Commands", or \`synapse trust\`), or remove them from the repository.`;
        this.store.updateAgent(id, { status: "error", error: message });
        throw new RpcError(ErrorCodes.Conflict, message);
      }
    }
    Object.assign(env, presetRuntimeEnv(agent.preset, this.store.repoRoot, id));
    let proc: AgentProc;
    if (this.isClaudeCli(agent)) {
      const files = this.claudeCliFiles(id);
      // A conversation the CLI has confirmed is continued; otherwise a new one.
      const sessionId = agent.cliSessionId ?? newCliSessionId();
      const args = claudeCliArgs({ files, session: agent.cliSessionId ? { resume: sessionId } : { create: sessionId }, userSettingsOnly: untrusted.length > 0, mode: "chat" });
      this.store.updateAgent(id, { status: "starting", error: undefined, payer: payerOf(agent.preset, env) });
      const cost = agent.usage?.cost;
      const run = this.confined(id, agent.command, [...agent.args, ...args]);
      const cli = new ClaudeCliProcess(
        { command: run.command, args: run.args, cwd: agent.worktree.path, env, label: agent.name, sessionId, costBefore: cost?.currency === "USD" ? cost.amount : undefined },
        { sessionUpdate: (p) => this.onSessionUpdate(id, p.update) },
      );
      cli.on("session", (sid: string) => {
        if (this.store.getAgent(id) && this.store.getAgent(id)!.cliSessionId !== sid) this.store.updateAgent(id, { cliSessionId: sid });
      });
      proc = cli;
    } else {
      // Looked up before the sandbox wraps the command: after that it is no longer `npx …`.
      const direct = installedNpxLaunch(agent.command, agent.args, { ...process.env, ...env });
      const run = this.confined(id, direct?.command ?? agent.command, direct?.args ?? agent.args);
      this.store.updateAgent(id, { status: "starting", error: undefined, payer: payerOf(agent.preset, env) });
      proc = new AcpAgentProcess(
        {
          command: run.command,
          args: run.args,
          program: !!direct,
          cwd: agent.worktree.path,
          env: { ...env, ...direct?.env },
          clientVersion: CORE_API_VERSION,
          label: agent.name,
          sessionMeta,
        },
        {
          readTextFile: (p) => this.readTextFile(id, p),
          writeTextFile: (p) => this.writeTextFile(id, p),
          requestPermission: (p) => this.requestPermission(id, p),
          sessionUpdate: (p) => this.onSessionUpdate(id, p.update),
        },
      );
    }
    this.procs.set(id, proc);
    proc.on("stderr", (text: string) => {
      this.store.emitEvent("agent.output", { agentId: id, kind: "stderr", text: redact(text) });
      // Kept for the turn's end: some agents only say they ran out of quota on stderr.
      this.stderrTail.set(id, ((this.stderrTail.get(id) ?? "") + text).slice(-2000));
    });
    proc.on("exit", (code: number | null, signal: string | null) => {
      if (this.procs.get(id) !== proc) return;
      this.procs.delete(id);
      this.cancelPermissions(id);
      this.unwatch(id);
      const a = this.store.getAgent(id);
      if (!a) return this.releaseWaiters(id);
      const clean = code === 0 || signal === "SIGTERM";
      const error = clean ? undefined : `Agent exited (${signal ?? `code ${code}`})`;
      const inTurn = this.inTurn(id);
      this.store.updateAgent(id, { status: clean ? "stopped" : "error", sessionId: undefined, error });
      this.abandonTurn(id, inTurn, clean ? "cancelled" : "error", error);
    });
    try {
      const mcp = this.deps.mcpServerFor?.(id);
      const { sessionId, init } = await proc.start(mcp ? [mcp] : []);
      this.watch(id, agent.worktree.path);
      return this.store.updateAgent(id, {
        status: "idle",
        sessionId,
        agentInfo: init.agentInfo ? { name: init.agentInfo.name, version: init.agentInfo.version } : undefined,
      })!;
    } catch (err) {
      this.procs.delete(id);
      await proc.stop().catch(() => {});
      this.store.updateAgent(id, { status: "error", error: (err as Error).message });
      throw new RpcError(ErrorCodes.InternalError, (err as Error).message);
    }
  }

  async stop(id: string): Promise<AgentState> {
    const agent = this.require(id);
    if (agent.mode === "terminal") {
      // The editor owns the terminal: it is asked to close it.
      this.store.emitEvent("agent.terminalInput", { agentId: id, text: "", close: true });
      return this.closeTerminal(id);
    }
    const proc = this.procs.get(id);
    const inTurn = this.inTurn(id);
    this.procs.delete(id);
    this.cancelPermissions(id);
    this.unwatch(id);
    if (proc) await proc.stop();
    const next = this.store.updateAgent(id, { status: "stopped", sessionId: undefined })!;
    this.abandonTurn(id, inTurn, "cancelled");
    return this.store.getAgent(id) ?? next;
  }

  private inTurn(id: string): boolean {
    const s = this.store.getAgent(id)?.status;
    return s === "working" || s === "awaiting-approval";
  }

  /**
   * The end of a turn the agent never finished, because it was stopped or
   * exited: whoever waits for the turn is let go, notices for it are dropped,
   * and its task is updated as for any other turn end (a stopped turn's task
   * goes back to to-do, a crashed one fails), so the agent can take new work.
   */
  private abandonTurn(id: string, wasInTurn: boolean, stopReason: "cancelled" | "error", error?: string): void {
    const notice = this.readNotices.get(id);
    if (notice) {
      clearTimeout(notice.timer);
      this.readNotices.delete(id);
    }
    this.releaseWaiters(id);
    if (!wasInTurn) return;
    this.store.updateAgent(id, { guidance: undefined });
    this.store.emitEvent("agent.output", { agentId: id, kind: "turn", phase: "end", stopReason, error, text: `turn ended: ${stopReason}${error ? ` (${error})` : ""}` });
    if (!this.takingOver.has(id)) this.deps.onTurnEnd?.(id, stopReason, error);
  }

  async restart(id: string): Promise<AgentState> {
    await this.stop(id);
    return this.start(id);
  }

  /** What the agent said in its current or last turn, whole (`lastMessage` is only its tail). */
  reply(id: string): string {
    return this.replies.get(id) ?? this.store.getAgent(id)?.lastMessage ?? "";
  }

  /** @param purpose why Synapse sends this prompt (absent: the person's own) */
  prompt(id: string, text: string, purpose?: TurnPurpose, by?: Guidance["by"]): void {
    const agent = this.require(id);
    if (agent.mode === "terminal") return this.promptTerminal(id, text, purpose, by);
    const proc = this.procs.get(id);
    if (!proc?.running) throw new RpcError(ErrorCodes.Conflict, `Agent "${id}" is not running. Start it first.`);
    if (agent.status === "working" || agent.status === "awaiting-approval") {
      throw new RpcError(ErrorCodes.Conflict, `Agent "${id}" is busy with another turn`);
    }
    // Guidance left over (the agent stopped before it could be given) rides along.
    const pending = agent.guidance ?? [];
    const full = pending.length ? `${text}\n\n${guidanceBlock(pending)}` : text;
    this.afterTool.delete(id);
    this.replies.delete(id);
    this.stderrTail.delete(id);
    this.costAtTurnStart.set(id, agent.usage?.cost);
    this.store.updateAgent(id, { status: "working", turn: { prompt: full, startedAt: nowIso(), purpose }, guidance: undefined, lastMessage: "", plan: undefined, error: undefined, usageLimit: undefined });
    this.store.emitEvent("agent.output", { agentId: id, kind: "turn", phase: "prompt", text: `> ${full}`, ...(by ? { by } : {}) });
    this.runTurn(id, proc, full);
  }

  /** Turns taking their checkpoint, and those cancelled meanwhile. */
  private readonly startingTurns = new Set<string>();
  private readonly cancelledBeforeStart = new Set<string>();

  private runTurn(id: string, proc: AgentProc, text: string): void {
    // A checkpoint first, so the person can rewind the agent to before this turn.
    this.startingTurns.add(id);
    this.checkpoint(id)
      .catch((err: Error) => this.deps.log(`checkpoint for ${id} failed: ${err.message}`))
      .then(() => {
        this.startingTurns.delete(id);
        if (this.cancelledBeforeStart.delete(id)) return "cancelled";
        return proc.prompt(text);
      })
      .then(
        (stopReason) => this.endTurn(id, proc, stopReason),
        (err: Error) => this.endTurn(id, proc, "error", err.message),
      );
  }

  /**
   * Snapshots the agent's worktree (untracked files included) and keeps it
   * under refs/synapse/checkpoints/<agent>/ (the newest CHECKPOINTS_KEPT).
   */
  private async checkpoint(id: string): Promise<void> {
    const a = this.store.getAgent(id);
    if (!a) return;
    const sha = await snapshotWorktree(a.worktree.path, `synapse checkpoint before a turn of ${id}`);
    const repo = this.store.repoRoot;
    const prefix = `refs/synapse/checkpoints/${id}/`;
    await git(repo, ["update-ref", `${prefix}${Date.now().toString().padStart(15, "0")}`, sha]);
    const refs = (await git(repo, ["for-each-ref", "--format=%(refname)", prefix])).split("\n").filter(Boolean).sort();
    for (const old of refs.slice(0, Math.max(0, refs.length - CHECKPOINTS_KEPT))) await git(repo, ["update-ref", "-d", old]);
    this.store.emitEvent("agent.output", { agentId: id, kind: "turn", phase: "checkpoint", checkpoint: sha, text: `checkpoint ${sha.slice(0, 10)}` });
  }

  /** Puts the agent's worktree back to a checkpoint. Only between turns. */
  async rewind(id: string, checkpoint: string, label: string): Promise<AgentState> {
    const a = this.require(id);
    if (a.status === "working" || a.status === "awaiting-approval") throw new RpcError(ErrorCodes.Conflict, `${a.name} is in a turn; stop it first`);
    if (!/^[0-9a-f]{40}$/.test(checkpoint)) throw new RpcError(ErrorCodes.InvalidParams, "Not a checkpoint");
    await this.deps.worktrees.resetTo(id, checkpoint);
    this.store.emitEvent("agent.output", { agentId: id, kind: "turn", phase: "rewind", text: label });
    this.deps.onFilesChanged(id);
    return this.store.getAgent(id)!;
  }

  /**
   * Guidance from the person for a working agent. "now" interrupts the turn;
   * "next" waits for it to end. Either way a follow-up turn continues the same
   * work (and task) with the guidance. An idle agent just gets a prompt.
   */
  steer(id: string, text: string, mode: Guidance["mode"] = "next", by?: Guidance["by"]): AgentState {
    const agent = this.require(id);
    const t = String(text ?? "").trim();
    if (!t) throw new RpcError(ErrorCodes.InvalidParams, "Guidance needs some text");
    if (t.length > MAX_GUIDANCE) throw new RpcError(ErrorCodes.InvalidParams, `Guidance is limited to ${MAX_GUIDANCE} characters`);
    if (mode !== "now" && mode !== "next") throw new RpcError(ErrorCodes.InvalidParams, `Unknown mode "${mode}"`);
    if (!this.isRunning(id)) throw new RpcError(ErrorCodes.Conflict, `Agent "${id}" is not running. Start it first.`);
    if (this.takingOver.has(id)) throw new RpcError(ErrorCodes.Conflict, `${agent.name}'s work is being handed over`);
    if (agent.status !== "working" && agent.status !== "awaiting-approval") {
      this.prompt(id, t, undefined, by);
      return this.store.getAgent(id)!;
    }
    const next = this.store.updateAgent(id, { guidance: [...(agent.guidance ?? []), { text: t, mode, at: nowIso(), ...(by ? { by } : {}) }] })!;
    this.store.emitEvent("agent.output", { agentId: id, kind: "turn", phase: "guidance", mode, guidance: t, ...(by ? { by } : {}), text: `guidance (${mode === "now" ? "interrupting" : "after this turn"}): ${t}` });
    if (mode === "now") this.cancel(id, true);
    return next;
  }

  /** Resolves when the agent's current turn has ended (at once if it is not in one). */
  waitForTurnEnd(id: string, timeoutMs: number): Promise<boolean> {
    const a = this.store.getAgent(id);
    if (!a || (a.status !== "working" && a.status !== "awaiting-approval")) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), timeoutMs);
      const list = this.turnWaiters.get(id) ?? [];
      list.push(() => (clearTimeout(timer), resolve(true)));
      this.turnWaiters.set(id, list);
    });
  }

  private releaseWaiters(id: string): void {
    const list = this.turnWaiters.get(id);
    this.turnWaiters.delete(id);
    for (const w of list ?? []) w();
  }

  /** While set, the agent's turn end belongs to a takeover: no follow-up guidance, no task update. */
  holdForTakeover(id: string, hold: boolean): void {
    if (hold) this.takingOver.add(id);
    else this.takingOver.delete(id);
  }

  /** Puts `commit` (work from another agent) into this agent's worktree, measured against `base`. */
  async adoptWork(id: string, commit: string, base: Pick<WorktreeInfo, "baseCommit" | "baseRef">): Promise<AgentState> {
    const agent = this.require(id);
    await this.deps.worktrees.resetTo(id, commit);
    const next = this.store.updateAgent(id, { worktree: { ...agent.worktree, baseCommit: base.baseCommit, baseRef: base.baseRef } })!;
    this.deps.onFilesChanged(id);
    return next;
  }

  /** Discards the agent's work: its worktree goes back to its base commit. */
  async releaseWork(id: string): Promise<AgentState> {
    const agent = this.require(id);
    await this.deps.worktrees.resetTo(id, agent.worktree.baseCommit);
    this.deps.onFilesChanged(id);
    return this.store.getAgent(id)!;
  }

  private endTurn(id: string, proc: AgentProc, stopReason: string, error?: string): void {
    const agent = this.store.getAgent(id);
    if (!agent || this.procs.get(id) !== proc) return;
    // Out of usage: the person can hand the work to another agent (alerts.ts).
    const limit = stopReason === "cancelled" ? undefined : usageLimitIn(error, this.stderrTail.get(id), (agent.lastMessage ?? "").slice(-600));
    this.stderrTail.delete(id);
    // What the turn used: the growth of the session's cost, and the tokens its response reported.
    const u = proc.lastUsage;
    const tokens = u && Number.isFinite(u.totalTokens) ? { total: u.totalTokens ?? 0, input: u.inputTokens ?? 0, output: u.outputTokens ?? 0 } : undefined;
    const turnUsage: TurnUsage | undefined = (() => {
      const cost = costDelta(this.costAtTurnStart.get(id), agent.usage?.cost);
      return cost || tokens ? { cost, tokens } : undefined;
    })();
    const usage = tokens
      ? { ...agent.usage, tokens: { total: (agent.usage?.tokens?.total ?? 0) + tokens.total, input: (agent.usage?.tokens?.input ?? 0) + tokens.input, output: (agent.usage?.tokens?.output ?? 0) + tokens.output } }
      : agent.usage;
    this.store.updateAgent(id, {
      status: proc.running ? "idle" : "stopped",
      usage,
      turn: agent.turn ? { ...agent.turn, endedAt: nowIso(), stopReason, usage: turnUsage } : undefined,
      error,
      usageLimit: limit ? { at: nowIso(), detail: limit, savedAt: this.store.getOwnership(id)?.updatedAt } : undefined,
    });
    this.store.emitEvent("agent.output", { agentId: id, kind: "turn", phase: "end", stopReason, error, text: `turn ended: ${stopReason}${error ? ` (${error})` : ""}` });
    this.deps.onFilesChanged(id);
    this.releaseWaiters(id);
    if (this.takingOver.has(id)) return;
    // Guidance from the person: the same work continues in a follow-up turn.
    const guidance = this.store.getAgent(id)?.guidance ?? [];
    if (guidance.length && proc.running && stopReason !== "refusal") {
      const turn = agent.turn;
      // An interrupted turn is given its request again: an agent can lose a turn it never answered (Gemini CLI does).
      const text = guidanceBlock(guidance, stopReason === "cancelled", stopReason === "cancelled" ? turn?.prompt : undefined);
      this.store.updateAgent(id, {
        status: "working",
        guidance: undefined,
        error: undefined,
        turn: { prompt: turn?.prompt ?? text, startedAt: turn?.startedAt ?? nowIso(), steered: (turn?.steered ?? 0) + 1, purpose: turn?.purpose },
      });
      this.costAtTurnStart.set(id, this.store.getAgent(id)?.usage?.cost);
      const bySynapse = guidance.every((g) => g.by === "synapse");
      this.store.emitEvent("agent.output", { agentId: id, kind: "turn", phase: "followup", text: `> ${text}`, ...(bySynapse ? { by: "synapse" as const } : {}) });
      this.runTurn(id, proc, text);
      return;
    }
    this.deps.onTurnEnd?.(id, stopReason, error);
  }

  /** Stops the current turn. Guidance waiting for it is dropped, unless it is what interrupted the turn. */
  cancel(id: string, keepGuidance = false): void {
    const agent = this.require(id);
    if (!keepGuidance && agent.guidance?.length) this.store.updateAgent(id, { guidance: undefined });
    // A turn still taking its checkpoint has not reached the agent: stop it there.
    if (this.startingTurns.has(id)) this.cancelledBeforeStart.add(id);
    // In a terminal, Escape interrupts the CLI's turn.
    if (agent.mode === "terminal" && this.inTurn(id)) this.store.emitEvent("agent.terminalInput", { agentId: id, text: "\u001b", raw: true });
    this.procs.get(id)?.cancel();
    this.cancelPermissions(id);
  }

  /** Discards the agent's worktree changes and moves it to `ref` (default: current base). */
  async reset(id: string, ref?: string): Promise<AgentState> {
    const agent = this.require(id);
    if (agent.status === "working" || agent.status === "awaiting-approval") throw new RpcError(ErrorCodes.Conflict, `Agent "${id}" is busy`);
    const target = await revParse(this.store.repoRoot, ref ?? this.store.baseRef);
    await this.deps.worktrees.resetTo(id, target);
    const updated = this.store.updateAgent(id, { worktree: { ...agent.worktree, baseCommit: target, baseRef: ref ?? this.store.baseRef } })!;
    this.deps.onFilesChanged(id);
    return updated;
  }

  /**
   * Moves an idle agent's worktree onto the current base, keeping its work
   * (for example after another agent's work was merged). False when its work
   * does not merge onto the new base; it is then left as it was.
   */
  async moveOntoBase(id: string): Promise<boolean> {
    const agent = this.require(id);
    if (agent.status === "working" || agent.status === "awaiting-approval") throw new RpcError(ErrorCodes.Conflict, `Agent "${id}" is busy`);
    const target = await revParse(this.store.repoRoot, this.store.baseRef);
    if (target === agent.worktree.baseCommit) return true;
    if (!(await this.deps.worktrees.moveOnto(id, agent.worktree.baseCommit, target))) return false;
    this.store.updateAgent(id, { worktree: { ...agent.worktree, baseCommit: target } });
    this.deps.onFilesChanged(id);
    return true;
  }

  resolveApproval(approvalId: string, optionId?: string, reject?: boolean): Approval {
    const approval = this.store.getApproval(approvalId);
    if (!approval) throw new RpcError(ErrorCodes.NotFound, `No approval "${approvalId}"`);
    if (approval.status !== "pending") throw new RpcError(ErrorCodes.Conflict, `Approval "${approvalId}" is already ${approval.status}`);
    const pending = this.pendingPermissions.get(approvalId);
    let chosen = optionId;
    if (!chosen) {
      const want = reject ? "reject" : "allow";
      chosen = (approval.options.find((o) => o.kind === `${want}_once`) ?? approval.options.find((o) => o.kind.startsWith(want)))?.optionId;
    }
    if (chosen && !approval.options.some((o) => o.optionId === chosen)) throw new RpcError(ErrorCodes.InvalidParams, `Unknown option "${chosen}"`);
    this.pendingPermissions.delete(approvalId);
    pending?.resolve(chosen ? { outcome: "selected", optionId: chosen } : { outcome: "cancelled" });
    const resolved = this.store.resolveApproval(approvalId, chosen ? "resolved" : "cancelled", { optionId: chosen, by: "human", at: nowIso() })!;
    const kind = approval.options.find((o) => o.optionId === chosen)?.kind ?? "";
    this.audit(approval.agentId, {
      toolKind: approval.toolKind,
      title: approval.title,
      command: commandFromRawInput(approval.detail),
      outcome: kind.startsWith("allow") ? "allowed" : "denied",
      by: "human",
    });
    this.refreshApprovalStatus(approval.agentId);
    if (!kind.startsWith("allow")) this.tellDeclined(approval.agentId, approval.title);
    return resolved;
  }

  /**
   * A "no" from the person to an edit Synapse asked about (it overlaps or
   * breaks another agent's work) reaches the agent only as a rejected tool
   * call; it is told why, after its turn, and that it is not the end of its task.
   */
  private tellDeclined(agentId: string, title: string): void {
    const overlap = /^Overlaps (.+?)'s lines \S+ of (.+?): /.exec(title);
    const breaks = /^Breaks with (.+?)'s (?:change to|calls to) `(.+?)`/.exec(title);
    if (!overlap && !breaks) return;
    const text = overlap
      ? `The person said no to your edit of ${overlap[2]}: ${overlap[1]} is changing those lines. Leave them for now and carry on with the rest of your task; Synapse tells you when they are free, and you then finish your task.`
      : `The person said no to that edit: it does not fit ${breaks![1]}'s work on \`${breaks![2]}\`. Leave it for now and carry on with the rest of your task; Synapse tells you when that work is merged, and you then finish your task.`;
    try {
      this.steer(agentId, text, "next", "synapse");
    } catch (err) {
      this.deps.log(`could not tell ${agentId} why the person said no: ${(err as Error).message}`);
    }
  }

  /** The agent's color and mark, as the person picks them; null puts the default back. */
  setAppearance(id: string, p: { color?: string | null; icon?: AgentIcon | null }): AgentState {
    const agent = this.require(id);
    const patch: Partial<AgentState> = {};
    if (p.color !== undefined) {
      if (p.color === null) {
        const used = new Set(this.store.listAgents().filter((a) => a.id !== id).map((a) => a.color));
        patch.color = AGENT_COLORS.find((c) => !used.has(c)) ?? AGENT_COLORS[0]!;
      } else if (/^#[0-9a-fA-F]{6}$/.test(p.color)) patch.color = p.color.toLowerCase();
      else throw new RpcError(ErrorCodes.InvalidParams, `Color must be #rrggbb, not "${p.color}"`);
    }
    if (p.icon !== undefined) {
      if (p.icon !== null && !(AGENT_ICONS as readonly string[]).includes(p.icon)) throw new RpcError(ErrorCodes.InvalidParams, `Unknown icon "${p.icon}" (one of ${AGENT_ICONS.join(", ")})`);
      patch.icon = p.icon === null || p.icon === "dot" ? undefined : p.icon;
    }
    return this.store.updateAgent(agent.id, patch)!;
  }

  setPolicy(id: string, patch: Partial<AgentPolicy>): AgentState {
    const agent = this.require(id);
    const policy = this.checkedPolicy(mergePolicy(agent.policy, patch));
    this.editsAllowed.delete(id);
    return this.store.updateAgent(id, { policy })!;
  }

  /** What the agent's policy decides for a request. Paths may be absolute (inside the worktree) or repo-relative. */
  evaluate(id: string, q: PermissionQuery): PolicyDecision {
    const agent = this.require(id);
    let rel = q.path;
    if (rel) {
      // Relative paths too: "../../../src/x.ts" from a worktree is the person's own checkout.
      const wt = realpathLoose(agent.worktree.path);
      const expanded = rel === "~" || rel.startsWith("~/") || rel.startsWith("~\\") ? path.join(os.homedir(), rel.slice(1)) : rel;
      const real = realpathLoose(path.isAbsolute(expanded) ? expanded : path.join(agent.worktree.path, expanded));
      if (!isInside(wt, real)) return { decision: "deny", rule: "outside the agent's worktree" };
      rel = toPosix(path.relative(wt, real));
    }
    return evaluatePermission(agent.policy, { ...q, path: rel }, realpathLoose(agent.worktree.path));
  }

  private checkedPolicy(p: AgentPolicy): AgentPolicy {
    try {
      validatePolicy(p);
    } catch (err) {
      throw new RpcError(ErrorCodes.InvalidParams, (err as Error).message);
    }
    return p;
  }

  private audit(agentId: string, e: Omit<AuditEntry, "id" | "at" | "agentId" | "risky">): void {
    const entry: AuditEntry = {
      id: randomId("au"),
      at: nowIso(),
      agentId,
      ...e,
      title: redact(e.title),
      command: e.command ? redact(e.command) : undefined,
      risky: isRisky(e.command) || (!!e.path && /(^|\/)\.env|\.pem$|id_rsa/.test(e.path)),
    };
    this.store.addAudit(entry);
    if (entry.outcome === "ran-unasked" && entry.risky) {
      this.store.emitEvent("core.log", { level: "warning", message: `${agentId} ran a risky command without asking: ${entry.command ?? entry.title}` });
    }
  }

  async shutdown(): Promise<void> {
    for (const a of this.store.listAgents()) if (a.mode === "terminal") this.closeTerminal(a.id);
    await Promise.all([...this.procs.keys()].map((id) => this.stop(id).catch(() => {})));
  }

  isRunning(id: string): boolean {
    if (this.procs.get(id)?.running) return true;
    const a = this.store.getAgent(id);
    return a?.mode === "terminal" && a.status !== "stopped" && a.status !== "error";
  }

  // -------------------------------------------------------------------------
  // The Claude CLI (claude-cli.ts): chat mode under Synapse, or terminal mode

  private isClaudeCli(agent: Pick<AgentState, "preset">): boolean {
    return this.deps.presets().find((p) => p.id === agent.preset)?.transport === "claude-cli";
  }

  /** Writes the CLI's hook settings and MCP config into the agent's own home. */
  private claudeCliFiles(id: string): ClaudeCliFiles {
    const conn = this.deps.hookConnection?.(id);
    if (!conn) throw new RpcError(ErrorCodes.InternalError, "Synapse's Claude CLI hook script is not available in this build");
    return writeClaudeCliFiles(path.join(agentHome(this.store.repoRoot, id), "claude"), { ...conn, mcp: this.deps.mcpServerFor?.(id) });
  }

  /**
   * Moves a Claude CLI agent to an editor terminal: its chat-mode CLI stops,
   * and the editor starts the CLI with this, resuming the same conversation.
   * The CLI uses its own sign-in there; the agent's stored credentials are
   * not passed (agent-terms.md).
   */
  async openTerminal(id: string, typesPrompts = false): Promise<TerminalLaunch> {
    const agent = this.require(id);
    if (!this.isClaudeCli(agent)) throw new RpcError(ErrorCodes.InvalidParams, `${agent.name} is not a Claude CLI agent; only those can run in a terminal`);
    if (this.inTurn(id)) throw new RpcError(ErrorCodes.Conflict, `${agent.name} is in a turn; wait for it to end or stop it first`);
    if (this.procs.get(id)) await this.stop(id);
    if (!fs.existsSync(agent.worktree.path)) {
      const wt = await this.deps.worktrees.create(id, agent.worktree.baseRef);
      this.store.updateAgent(id, { worktree: wt });
    }
    const a = this.require(id);
    const untrusted = await this.untrustedAgentSettings(a.preset, a.worktree.path);
    const files = this.claudeCliFiles(id);
    const sessionId = a.cliSessionId ?? newCliSessionId();
    const args = claudeCliArgs({ files, session: a.cliSessionId ? { resume: sessionId } : { create: sessionId }, userSettingsOnly: untrusted.length > 0, mode: "terminal" });
    this.store.updateAgent(id, {
      mode: "terminal",
      status: "idle",
      error: undefined,
      sessionId: undefined,
      payer: { kind: "sign-in", label: "the Claude CLI's own sign-in" },
    });
    this.watch(id, a.worktree.path);
    if (typesPrompts) this.terminalTypes.add(id);
    else this.terminalTypes.delete(id);
    if (untrusted.length) {
      const message = `${a.name} runs without this repository's ${untrusted.join(", ")} and its CLAUDE.md, until you trust them ("Synapse: Trust This Repository's Commands", or \`synapse trust\`).`;
      this.store.emitEvent("core.log", { level: "warning", message });
    }
    const run = this.confined(id, a.command, [...a.args, ...args]);
    return { name: `Synapse: ${a.name}`, command: run.command, args: run.args, cwd: a.worktree.path, env: { SYNAPSE_AGENT_ID: id } };
  }

  /** The terminal closed, or the person moves the agent back: chat mode, stopped. */
  closeTerminal(id: string): AgentState {
    const agent = this.require(id);
    if (agent.mode !== "terminal") return agent;
    const inTurn = this.inTurn(id);
    this.cancelPermissions(id);
    this.unwatch(id);
    this.typedPrompts.delete(id);
    this.terminalTypes.delete(id);
    const next = this.store.updateAgent(id, { mode: undefined, status: "stopped", payer: undefined })!;
    this.abandonTurn(id, inTurn, "cancelled");
    return this.store.getAgent(id) ?? next;
  }

  /** A prompt for an agent in a terminal: the editor types it there. Busy: it waits as guidance. */
  private promptTerminal(id: string, text: string, purpose?: TurnPurpose, by?: Guidance["by"]): void {
    const agent = this.require(id);
    if (agent.status === "stopped" || agent.status === "error") throw new RpcError(ErrorCodes.Conflict, `${agent.name}'s terminal is not open`);
    if (this.inTurn(id)) throw new RpcError(ErrorCodes.Conflict, `Agent "${id}" is busy with another turn`);
    if (!this.terminalTypes.has(id)) {
      // Nobody can type it in (a terminal of its own, from `synapse agent terminal`): it waits for the next turn.
      this.store.updateAgent(id, { guidance: [...(agent.guidance ?? []), { text, mode: "next", at: nowIso(), ...(by ? { by } : {}) }] });
      this.store.emitEvent("agent.output", { agentId: id, kind: "turn", phase: "guidance", mode: "next", guidance: text, ...(by ? { by } : {}), text: `waiting for the next turn in the terminal: ${text}` });
      return;
    }
    const pending = agent.guidance ?? [];
    const full = pending.length ? `${text}\n\n${guidanceBlock(pending)}` : text;
    this.beginTerminalTurn(id, full, purpose, by, true);
    this.typedPrompts.add(id);
    this.store.emitEvent("agent.terminalInput", { agentId: id, text: full });
  }

  /** @param guidanceGiven the prompt already carries the waiting guidance (else it waits for the turn's end) */
  private beginTerminalTurn(id: string, prompt: string, purpose?: TurnPurpose, by?: Guidance["by"], guidanceGiven = false): void {
    const agent = this.require(id);
    this.afterTool.delete(id);
    this.replies.delete(id);
    this.costAtTurnStart.set(id, agent.usage?.cost);
    this.store.updateAgent(id, { status: "working", turn: { prompt, startedAt: nowIso(), purpose }, ...(guidanceGiven ? { guidance: undefined } : {}), lastMessage: "", plan: undefined, error: undefined, usageLimit: undefined });
    this.store.emitEvent("agent.output", { agentId: id, kind: "turn", phase: "prompt", text: `> ${prompt}`, ...(by ? { by } : {}) });
    void this.checkpoint(id).catch((err: Error) => this.deps.log(`checkpoint for ${id} failed: ${err.message}`));
  }

  /** Guidance waiting for this agent, given now: it is cleared and the turn counts as steered. */
  private takeGuidance(id: string, interrupted: boolean): string | undefined {
    const agent = this.store.getAgent(id);
    const guidance = agent?.guidance ?? [];
    if (!agent || !guidance.length) return undefined;
    const text = guidanceBlock(guidance, interrupted);
    const turn = agent.turn;
    this.store.updateAgent(id, { guidance: undefined, ...(turn ? { turn: { ...turn, steered: (turn.steered ?? 0) + 1 } } : {}) });
    const bySynapse = guidance.every((g) => g.by === "synapse");
    this.store.emitEvent("agent.output", { agentId: id, kind: "turn", phase: "followup", text: `> ${text}`, ...(bySynapse ? { by: "synapse" as const } : {}) });
    return text;
  }

  /**
   * One Claude CLI hook (claude-hook.ts → agent.hook). Returns the hook's
   * output: for PreToolUse, allow or deny (never left to the CLI); for Stop
   * in a terminal, "block" when guidance is waiting, so the CLI continues
   * with it.
   */
  async onHook(id: string, call: HookCall): Promise<Record<string, unknown>> {
    const agent = this.store.getAgent(id);
    if (!agent || !this.isClaudeCli(agent)) return {};
    const payload = (call?.payload ?? {}) as Record<string, any>;
    const terminal = agent.mode === "terminal";
    switch (call?.event) {
      case "SessionStart": {
        if (typeof payload.session_id === "string" && payload.session_id !== agent.cliSessionId) this.store.updateAgent(id, { cliSessionId: payload.session_id });
        return {};
      }
      case "UserPromptSubmit": {
        if (!terminal) return {};
        if (this.typedPrompts.delete(id) && this.inTurn(id)) return {};
        if (!this.inTurn(id)) this.beginTerminalTurn(id, String(payload.prompt ?? ""));
        return {};
      }
      case "PreToolUse":
        return this.preToolUse(id, payload, terminal);
      case "PostToolUse": {
        const name = String(payload.tool_name ?? "");
        const toolCallId = String(payload.tool_use_id ?? "");
        if (terminal && toolCallId) {
          const failed = !!(payload.tool_response && typeof payload.tool_response === "object" && (payload.tool_response.is_error || payload.tool_response.error));
          this.onSessionUpdate(id, { sessionUpdate: "tool_call_update", toolCallId, status: failed ? "failed" : "completed" });
        }
        if (["edit", "execute"].includes(toolKindOf(name))) this.toolChangedFiles(id);
        return {};
      }
      case "Stop": {
        if (!terminal) return {};
        const guidance = this.takeGuidance(id, false);
        if (guidance) return { decision: "block", reason: guidance };
        // What the CLI said, for the board and the usage-limit check: only from its own transcript folder.
        const tp = typeof payload.transcript_path === "string" ? payload.transcript_path : "";
        if (tp && isInside(path.join(os.homedir(), ".claude"), realpathLoose(tp))) {
          const said = lastAssistantText(tp);
          if (said) {
            this.replies.set(id, truncateTail(said, MAX_REPLY));
            this.store.updateAgent(id, { lastMessage: truncateTail(said, MAX_MESSAGE_TAIL) });
            this.store.emitEvent("agent.output", { agentId: id, kind: "message", text: said });
          }
        }
        if (this.inTurn(id)) this.endTerminalTurn(id);
        return {};
      }
      default:
        return {};
    }
  }

  private async preToolUse(id: string, payload: Record<string, any>, terminal: boolean): Promise<Record<string, unknown>> {
    const name = String(payload.tool_name ?? "");
    const input = (payload.tool_input && typeof payload.tool_input === "object" ? payload.tool_input : {}) as Record<string, unknown>;
    const toolCallId = String(payload.tool_use_id ?? randomId("tu"));
    const decide = (allow: boolean, reason?: string) => ({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: allow ? "allow" : "deny", ...(reason ? { permissionDecisionReason: reason } : {}) },
    });
    if (terminal) {
      this.onSessionUpdate(id, { sessionUpdate: "tool_call", toolCallId, title: toolTitle(name, input), kind: toolKindOf(name), status: "in_progress", rawInput: rawInputOf(name, input), locations: toolLocations(input) });
      // Guidance "now": the CLI cannot be interrupted from here, so the next tool use carries it.
      if (this.store.getAgent(id)?.guidance?.some((g) => g.mode === "now")) {
        const text = this.takeGuidance(id, true);
        if (text) return decide(false, text);
      }
    }
    const cls = toolClass(name);
    if (cls === "inert") return decide(true);
    if (cls === "read") {
      const p = toolPath(input);
      if (!p) return decide(true);
      try {
        const abs = this.resolveAgentPath(id, p, "read");
        if (name === "Read") this.noticeRead(id, abs);
      } catch (err) {
        return decide(false, (err as Error).message);
      }
      return decide(true);
    }
    const req: AcpPermissionRequest = {
      sessionId: this.store.getAgent(id)?.cliSessionId ?? "",
      toolCall: { toolCallId, title: toolTitle(name, input), kind: toolKindOf(name), rawInput: rawInputOf(name, input), locations: toolLocations(input) },
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "reject", name: "Reject", kind: "reject_once" },
      ],
    };
    const { outcome, reason } = await this.requestPermission(id, req);
    if (outcome.outcome === "selected" && outcome.optionId === "allow") return decide(true);
    return decide(false, reason ?? (outcome.outcome === "cancelled" ? "Synapse stopped this tool use." : "The person said no to this tool use."));
  }

  /** A terminal turn ended (Stop hook): the same bookkeeping as a chat turn's end. */
  private endTerminalTurn(id: string): void {
    const agent = this.require(id);
    const turnUsage: TurnUsage | undefined = (() => {
      const cost = costDelta(this.costAtTurnStart.get(id), agent.usage?.cost);
      return cost ? { cost } : undefined;
    })();
    const limit = usageLimitIn((this.store.getAgent(id)?.lastMessage ?? "").slice(-600));
    this.store.updateAgent(id, {
      status: "idle",
      turn: agent.turn ? { ...agent.turn, endedAt: nowIso(), stopReason: "end_turn", usage: turnUsage } : undefined,
      usageLimit: limit ? { at: nowIso(), detail: limit, savedAt: this.store.getOwnership(id)?.updatedAt } : undefined,
    });
    this.store.emitEvent("agent.output", { agentId: id, kind: "turn", phase: "end", stopReason: "end_turn", text: "turn ended: end_turn" });
    this.deps.onFilesChanged(id);
    this.releaseWaiters(id);
    if (this.takingOver.has(id)) return;
    this.deps.onTurnEnd?.(id, "end_turn");
  }

  // -------------------------------------------------------------------------
  // ACP client handlers

  private resolveAgentPath(agentId: string, p: string, mode: "read" | "write"): string {
    const agent = this.require(agentId);
    const abs = path.isAbsolute(p) ? p : path.join(agent.worktree.path, p);
    const wt = realpathLoose(agent.worktree.path);
    const realAbs = realpathLoose(abs);
    const inside = isInside(wt, realAbs);
    const shown = inside ? toPosix(path.relative(wt, realAbs)) : p;
    const deny = (why: string, rule: string) => {
      this.audit(agentId, { toolKind: mode === "read" ? "read" : "edit", title: `${mode} ${shown}`, path: shown, outcome: "denied", by: "policy", rule });
      throw new RpcError(ErrorCodes.InvalidParams, `Access denied: ${why}`);
    };
    if (!inside) deny(`${p} is outside this agent's worktree (${agent.worktree.path})`, "outside the agent's worktree");
    // A symbolic link whose target does not exist yet looks like a missing file
    // inside the worktree, but writing through it creates its target, wherever that is.
    const dangling = danglingLink(abs);
    if (dangling) deny(`${toPosix(path.relative(agent.worktree.path, dangling)) || p} is a symbolic link to a file that does not exist`, "dangling symbolic link");
    const rel = shown;
    if (rel.split("/")[0] === ".git") deny(".git is managed by Synapse", ".git");
    const prot = matchesAny(agent.policy.protected, rel);
    if (prot) deny(`${rel} is protected by policy (${prot})`, `protected: ${prot}`);
    if (mode === "write" && !matchesAny(agent.policy.writable, rel)) deny(`${rel} is not writable by policy`, "outside writable");
    return abs;
  }

  private async readTextFile(agentId: string, p: { path: string; line?: number; limit?: number }): Promise<{ content: string }> {
    const abs = this.resolveAgentPath(agentId, p.path, "read");
    this.noticeRead(agentId, abs);
    let content = await fsp.readFile(abs, "utf8");
    if (p.line !== undefined || p.limit !== undefined) {
      const lines = content.split("\n");
      const start = Math.max(0, (p.line ?? 1) - 1);
      content = lines.slice(start, p.limit !== undefined ? start + p.limit : undefined).join("\n");
    }
    return { content };
  }

  /**
   * Tells an agent in a turn, once and right away, about signature changes
   * that touch a file it just read (deps.readNotice), so its next edit fits
   * them instead of being refused. Reads within READ_NOTICE_DELAY_MS are told
   * together, in one interruption.
   */
  private noticeRead(agentId: string, filePath: string): void {
    if (!this.deps.readNotice) return;
    this.deps
      .readNotice(agentId, filePath)
      .then((text) => {
        if (!text) return;
        const pending = this.readNotices.get(agentId);
        if (pending) {
          pending.texts.push(text);
          return;
        }
        // Only within the turn that read the file: a turn that ended has nothing to interrupt.
        const turnAt = this.store.getAgent(agentId)?.turn?.startedAt;
        const timer = setTimeout(() => {
          const texts = this.readNotices.get(agentId)?.texts ?? [];
          this.readNotices.delete(agentId);
          const a = this.store.getAgent(agentId);
          if (!texts.length || !a || (a.status !== "working" && a.status !== "awaiting-approval") || a.turn?.startedAt !== turnAt) return;
          try {
            this.steer(agentId, texts.join("\n\n").slice(0, MAX_GUIDANCE - 100), "now", "synapse");
          } catch (err) {
            this.deps.log(`could not tell ${agentId} about signature changes: ${(err as Error).message}`);
          }
        }, READ_NOTICE_DELAY_MS);
        timer.unref?.();
        this.readNotices.set(agentId, { texts: [text], timer });
      })
      .catch((err: Error) => this.deps.log(`read notice for ${agentId} failed: ${err.message}`));
  }

  private async writeTextFile(agentId: string, p: { path: string; content: string }): Promise<null> {
    const abs = this.resolveAgentPath(agentId, p.path, "write");
    // What a permission request already decided is not decided twice.
    const key = this.editKey(agentId, abs);
    const found = this.decidedEdits.get(key);
    const decided = found && Date.now() - found.at <= 120_000 ? found : undefined;
    if (!decided?.overlap) await this.stopOverlap(agentId, abs, p);
    if (!decided?.asked && !this.editsAllowed.has(agentId) && this.evaluate(agentId, { toolKind: "edit", path: abs }).decision !== "allow") {
      await this.askToWrite(agentId, abs, p.content);
      // The person can take a while: the policy and the others' work count as they are now.
      this.resolveAgentPath(agentId, p.path, "write");
      await this.stopOverlap(agentId, abs, p);
    }
    this.decidedEdits.delete(key);
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    await fsp.writeFile(abs, p.content, "utf8");
    this.toolChangedFiles(agentId);
    return null;
  }

  private editKey(agentId: string, p: string): string {
    return `${agentId}|${path.resolve(this.require(agentId).worktree.path, p)}`;
  }

  /** Refuses a write that would collide with another agent's work. */
  private async stopOverlap(agentId: string, abs: string, p: { path: string; content: string }): Promise<void> {
    if (!this.deps.checkEdit) return;
    const verdict = await this.deps.checkEdit(agentId, this.require(agentId).worktree.path, abs, undefined, { file_path: abs, content: p.content });
    if (verdict.action === "allow") return;
    const message = verdict.action === "refuse" ? verdict.message : `${verdict.note}. Synapse did not write the file; ask the person.`;
    this.audit(agentId, { toolKind: "edit", title: `write ${p.path}`, path: abs, outcome: "denied", by: "policy", rule: "claim" });
    throw new RpcError(ErrorCodes.Conflict, message);
  }

  /** Asks the person about a file the agent writes without having asked itself; throws unless they allow it. */
  private async askToWrite(agentId: string, abs: string, content: string): Promise<void> {
    const rel = toPosix(path.relative(realpathLoose(this.require(agentId).worktree.path), realpathLoose(abs)));
    const before = await fsp.readFile(abs, "utf8").catch(() => undefined);
    const title = `${before === undefined ? "Write" : "Edit"} ${rel}`;
    this.audit(agentId, { toolKind: "edit", title, path: abs, outcome: "asked", by: "policy", rule: "edits: ask" });
    const outcome = await this.askPerson(agentId, {
      title,
      toolKind: "edit",
      detail: before === undefined ? { file_path: rel, content } : { file_path: rel, ...changedPart(before, content) },
      locations: [abs],
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "reject", name: "Reject", kind: "reject_once" },
      ],
    });
    if (outcome.outcome === "selected" && outcome.optionId === "allow") return;
    const why = outcome.outcome === "selected" ? `The person said no to this edit of ${rel}` : `The turn was stopped before the person answered about ${rel}`;
    throw new RpcError(ErrorCodes.Conflict, `${why}. Synapse did not write the file.`);
  }

  /** Puts an approval in front of the person and waits for the answer (cancelled when the turn or the agent stops). */
  private askPerson(agentId: string, a: Pick<Approval, "title" | "toolKind" | "detail" | "locations" | "options">): Promise<AcpPermissionOutcome> {
    const approval: Approval = { id: randomId("ap"), agentId, ...a, status: "pending", createdAt: nowIso() };
    return new Promise((resolve) => {
      this.pendingPermissions.set(approval.id, { agentId, resolve, options: approval.options });
      this.store.addApproval(approval);
      this.refreshApprovalStatus(agentId);
    });
  }

  private async requestPermission(agentId: string, req: AcpPermissionRequest): Promise<{ outcome: AcpPermissionOutcome; reason?: string }> {
    const tc = req.toolCall ?? { toolCallId: "?" };
    this.askedToolCalls.add(`${agentId}:${tc.toolCallId}`);
    const raw = tc.rawInput ?? this.toolInputs.get(`${agentId}:${tc.toolCallId}`);
    const command = commandFromRawInput(raw);
    const toolKind = tc.kind ?? this.store.getAgent(agentId)?.toolCalls.find((c) => c.id === tc.toolCallId)?.kind;
    const diffs = (req.toolCall?.content ?? []).filter((c) => c.type === "diff");
    // Every path the request names is checked, not only the first: a request
    // can carry several (locations, diffs, raw input), and the strictest wins.
    const wt = this.store.getAgent(agentId)?.worktree.path ?? "";
    const named = [pathFromRawInput(raw), ...(tc.locations ?? []).map((l) => l?.path), ...diffs.map((c) => c.path)].filter((x): x is string => typeof x === "string" && x.length > 0);
    const paths = [...new Map(named.map((x) => [path.resolve(wt, x), x])).values()];
    const filePath = paths[0];
    const isEdit = EDIT_KINDS.has(toolKind ?? "") || diffs.length > 0;
    const query = { toolKind, title: tc.title, command, url: urlFromRawInput(raw) };
    let verdict = strictest(paths.length ? paths.map((p) => this.evaluate(agentId, { ...query, path: p })) : [this.evaluate(agentId, query)]);
    // An edit that names no file cannot be checked against writable or protected paths.
    if (isEdit && !paths.length && verdict.decision === "allow") verdict = { decision: "ask", rule: "edit names no file" };
    const options = (req.options ?? []).map((o) => ({ optionId: o.optionId, name: o.name, kind: o.kind }));
    const auditBase = { toolKind, title: tc.title ?? toolKind ?? "permission", command, path: filePath };
    let title = tc.title ?? tc.kind ?? "Permission requested";

    // An edit that would collide with another agent's work, whatever the policy says.
    const agent = this.store.getAgent(agentId);
    if (agent && this.deps.checkEdit && verdict.decision !== "deny" && isEdit) {
      // Each file on its own (with its own diff), so a second file's overlap is not missed.
      const verdicts: EditVerdict[] = [];
      const rawPath = pathFromRawInput(raw);
      for (const p of paths.length ? paths : [undefined]) {
        const same = (x: string) => p !== undefined && path.resolve(wt, x) === path.resolve(wt, p);
        // A diff without a path belongs to the first file, as before.
        const own = p === undefined ? diffs : diffs.filter((c) => (c.path ? same(c.path) : p === filePath));
        const ownRaw = p === undefined || (rawPath && same(rawPath)) ? raw : undefined;
        verdicts.push(await this.deps.checkEdit(agentId, agent.worktree.path, p, own.length ? own : undefined, ownRaw).catch(() => ({ action: "allow" as const })));
      }
      const edit: EditVerdict = verdicts.find((v) => v.action === "refuse") ?? verdicts.find((v) => v.action === "ask") ?? { action: "allow" };
      if (edit.action === "refuse") {
        this.audit(agentId, { ...auditBase, outcome: "denied", by: "policy", rule: "claim" });
        const reject = options.find((o) => o.kind === "reject_once") ?? options.find((o) => o.kind.startsWith("reject"));
        // The agent is told why: the refusal alone carries no reason.
        setTimeout(() => {
          try {
            this.steer(agentId, edit.message, "now", "synapse");
          } catch (err) {
            this.deps.log(`could not tell ${agentId} why its edit was stopped: ${(err as Error).message}`);
          }
        }, 0);
        return { outcome: reject ? { outcome: "selected", optionId: reject.optionId } : { outcome: "cancelled" }, reason: edit.message };
      }
      if (edit.action === "ask") {
        verdict = { decision: "ask", rule: "claim" };
        title = `${edit.note}: ${title}`;
      }
    }
    if (verdict.decision === "allow" && isEdit) for (const p of paths) this.decidedEdits.set(this.editKey(agentId, p), { at: Date.now(), overlap: true, asked: false });

    if (verdict.decision !== "ask") {
      const want = verdict.decision === "allow" ? "allow" : "reject";
      const option = options.find((o) => o.kind === `${want}_once`) ?? options.find((o) => o.kind.startsWith(want));
      if (option || verdict.decision === "deny") {
        this.audit(agentId, { ...auditBase, outcome: verdict.decision === "allow" ? "allowed" : "denied", by: "policy", rule: verdict.rule });
        return Promise.resolve({ outcome: option ? { outcome: "selected", optionId: option.optionId } : { outcome: "cancelled" }, reason: verdict.decision === "deny" ? `Denied by this agent's policy (${verdict.rule})` : undefined });
      }
    }
    this.audit(agentId, { ...auditBase, outcome: "asked", by: "policy", rule: verdict.rule });
    const outcome = await this.askPerson(agentId, { title, toolKind: tc.kind, detail: raw, locations: tc.locations?.map((l) => l.path), options });
    const answer = outcome.outcome === "selected" ? options.find((o) => o.optionId === outcome.optionId)?.kind : undefined;
    if (isEdit && answer?.startsWith("allow")) {
      // The overlap counts as decided only if that is what the person was asked about.
      for (const p of paths) this.decidedEdits.set(this.editKey(agentId, p), { at: Date.now(), overlap: verdict.rule === "claim", asked: true });
      if (answer === "allow_always") this.editsAllowed.add(agentId);
    }
    return { outcome };
  }

  private cancelPermissions(agentId: string): void {
    for (const [id, p] of this.pendingPermissions) {
      if (p.agentId !== agentId) continue;
      this.pendingPermissions.delete(id);
      p.resolve({ outcome: "cancelled" });
      this.store.resolveApproval(id, "cancelled", { by: "system", at: nowIso() });
    }
  }

  private refreshApprovalStatus(agentId: string): void {
    const agent = this.store.getAgent(agentId);
    if (!agent) return;
    const hasPending = [...this.pendingPermissions.values()].some((p) => p.agentId === agentId);
    if (hasPending && agent.status === "working") this.store.updateAgent(agentId, { status: "awaiting-approval" });
    else if (!hasPending && agent.status === "awaiting-approval") this.store.updateAgent(agentId, { status: "working" });
  }

  private onSessionUpdate(agentId: string, update: AcpSessionUpdate): void {
    const agent = this.store.getAgent(agentId);
    if (!agent || !update) return;
    switch (update.sessionUpdate) {
      case "agent_message_chunk":
      case "agent_thought_chunk": {
        const content = (update as { content?: { type?: string; text?: string } }).content;
        const text = content?.type === "text" ? (content.text ?? "") : "";
        if (!text) return;
        const kind = update.sessionUpdate === "agent_message_chunk" ? "message" : "thought";
        this.store.emitEvent("agent.output", { agentId, kind, text });
        if (kind === "message") {
          // Real agents stream one text across tool calls: keep each stretch its own paragraph.
          const before = this.reply(agentId);
          const sep = this.afterTool.delete(agentId) && before && !before.endsWith("\n") ? "\n\n" : "";
          const reply = truncateTail(before + sep + text, MAX_REPLY);
          this.replies.set(agentId, reply);
          this.patchQuietly(agentId, { lastMessage: truncateTail(reply, MAX_MESSAGE_TAIL) });
        }
        return;
      }
      case "tool_call":
      case "tool_call_update": {
        const u = update as AcpToolCallUpdate;
        this.afterTool.add(agentId);
        const calls = [...agent.toolCalls];
        const idx = calls.findIndex((c) => c.id === u.toolCallId);
        const prev: ToolCallSummary | undefined = idx >= 0 ? calls[idx] : undefined;
        const next: ToolCallSummary = {
          id: u.toolCallId,
          title: u.title ?? prev?.title ?? "tool call",
          kind: u.kind ?? prev?.kind,
          status: u.status ?? prev?.status ?? "pending",
          locations: u.locations?.map((l) => l.path) ?? prev?.locations,
        };
        if (idx >= 0) calls[idx] = next;
        else calls.push(next);
        // The agent's own read tool: what it reads may touch another agent's signature change.
        if (next.kind === "read" && !prev && next.status !== "failed") for (const loc of next.locations ?? []) this.noticeRead(agentId, loc);
        const key = `${agentId}:${u.toolCallId}`;
        if (u.rawInput !== undefined) this.toolInputs.set(key, u.rawInput);
        if (next.status === "completed" && next.kind === "execute" && (!prev || prev.status !== "completed")) {
          if (!this.askedToolCalls.has(key)) {
            const command = commandFromRawInput(this.toolInputs.get(key));
            this.audit(agentId, { toolKind: "execute", title: next.title, command, outcome: "ran-unasked", by: "agent" });
          }
          this.askedToolCalls.delete(key);
          this.toolInputs.delete(key);
        }
        if (this.toolInputs.size > 500) this.toolInputs.delete(this.toolInputs.keys().next().value!);
        this.store.updateAgent(agentId, { toolCalls: calls.slice(-MAX_TOOL_CALLS) });
        if (!prev || prev.status !== next.status) {
          this.store.emitEvent("agent.output", { agentId, kind: "tool", tool: next, text: `${next.status}: ${next.title}` });
        }
        if (next.status === "completed" && (next.kind === "edit" || next.kind === "delete" || next.kind === "move" || next.kind === "execute")) {
          this.toolChangedFiles(agentId);
        }
        return;
      }
      case "usage_update": {
        // The session's context and cumulative cost, as the agent reports them.
        const u = update as { used?: number; size?: number; cost?: { amount?: number; currency?: string } | null };
        const cost = u.cost && Number.isFinite(u.cost.amount) && u.cost.currency ? { amount: Number(u.cost.amount), currency: String(u.cost.currency) } : agent.usage?.cost;
        const context = Number.isFinite(u.used) && Number.isFinite(u.size) ? { used: Number(u.used), size: Number(u.size) } : agent.usage?.context;
        this.patchQuietly(agentId, { usage: { ...agent.usage, cost, context } });
        return;
      }
      case "plan": {
        const u = update as AcpPlanUpdate;
        this.store.updateAgent(agentId, { plan: (u.entries ?? []).map((e) => ({ content: e.content, status: e.status, priority: e.priority })) });
        this.store.emitEvent("agent.output", { agentId, kind: "plan", text: (u.entries ?? []).map((e) => `[${e.status}] ${e.content}`).join("\n") });
        return;
      }
      default:
        return;
    }
  }

  /** Message chunks arrive at high rates: update state without one event per chunk. */
  private readonly quietFlush = new Map<string, ReturnType<typeof debounce>>();
  private patchQuietly(agentId: string, patch: Partial<AgentState>): void {
    const a = this.store.getAgent(agentId);
    if (!a) return;
    Object.assign(a, patch);
    let flush = this.quietFlush.get(agentId);
    if (!flush) {
      flush = debounce(() => this.store.updateAgent(agentId, {}), 500);
      this.quietFlush.set(agentId, flush);
    }
    flush();
  }

  // -------------------------------------------------------------------------
  // File watching: agents may edit files directly (their own tools) rather
  // than through fs/write_text_file.

  private watch(agentId: string, dir: string): void {
    this.unwatch(agentId);
    try {
      const w = fs.watch(dir, { recursive: true }, (_ev, filename) => {
        const f = filename ? toPosix(filename.toString()) : "";
        if (f === ".git" || f.startsWith(".git/") || f.includes("node_modules/")) return;
        // Without a name, the system lost track of what changed.
        this.deps.onFilesChanged(agentId, f ? [f] : undefined);
      });
      w.on("error", () => this.unwatch(agentId));
      this.watchers.set(agentId, w);
    } catch (err) {
      this.deps.log(`file watching unavailable for ${agentId}: ${(err as Error).message}`);
    }
  }

  /** One of the agent's tools changed files. While its worktree is watched, which ones comes from there. */
  private toolChangedFiles(agentId: string): void {
    this.deps.onFilesChanged(agentId, this.watchers.has(agentId) ? [] : undefined);
  }

  private unwatch(agentId: string): void {
    this.watchers.get(agentId)?.close();
    this.watchers.delete(agentId);
  }
}

/** Characters of an interrupted turn's request given again with the guidance. */
const ASKED_AGAIN_LIMIT = 4000;

/**
 * The follow-up prompt that gives an agent guidance: the person's, or
 * Synapse's own (an edit it stopped), each said to come from who sent it.
 * After an interruption, the interrupted turn's request is repeated.
 */
function guidanceBlock(guidance: Guidance[], interrupted = false, askedBefore?: string): string {
  const fromSynapse = guidance.every((g) => g.by === "synapse");
  const head = fromSynapse
    ? interrupted
      ? "Synapse interrupted your turn (this message is from Synapse, not the person). Continue your own task with it in mind; don't start over, build on what you have already done."
      : "A message from Synapse (not the person) about the work you are doing. Continue your own task with it in mind; don't start over, build on what you have already done."
    : interrupted
      ? "The person interrupted your turn to add guidance. Continue the same work with it in mind; don't start over, build on what you have already done."
      : "Guidance from the person for the work you are doing. Continue the same work with it in mind; don't start over, build on what you have already done.";
  const asked = askedBefore?.trim();
  return [
    head,
    "",
    ...guidance.map((g) => `- ${g.by === "synapse" && !fromSynapse ? "(from Synapse) " : ""}${g.text}`),
    ...(interrupted && asked ? ["", "What you were asked in the interrupted turn, for reference:", "", asked.length > ASKED_AGAIN_LIMIT ? `${asked.slice(0, ASKED_AGAIN_LIMIT)}…` : asked] : []),
  ].join("\n");
}

/** The strictest of several policy decisions: deny, then ask, then allow. */
function strictest(list: PolicyDecision[]): PolicyDecision {
  return list.find((d) => d.decision === "deny") ?? list.find((d) => d.decision === "ask") ?? list[0]!;
}

/** The first part of `p` that is a symbolic link to nothing, if any. Parts after a missing one are not looked at. */
function danglingLink(p: string): string | undefined {
  const parts = path.resolve(p).split(path.sep);
  for (let i = 1; i <= parts.length; i++) {
    const at = parts.slice(0, i).join(path.sep) || path.sep;
    let st: fs.Stats;
    try {
      st = fs.lstatSync(at);
    } catch {
      return undefined;
    }
    if (!st.isSymbolicLink()) continue;
    try {
      fs.statSync(at);
    } catch {
      return at;
    }
  }
  return undefined;
}

/** A private folder for one agent's CLI state, outside the repository: `~/.synapse/agents/<repo+agent hash>`. */
export function agentHome(repoRoot: string, agentId: string): string {
  return path.join(os.homedir(), ".synapse", "agents", shortHash(`${repoRoot}\0${agentId}`, 16));
}

/**
 * Environment a preset's agent always gets, over the agent's own.
 *
 * Codex: an API key only. NO_BROWSER leaves the API key as the adapter's one
 * sign-in method and DEFAULT_AUTH_REQUEST selects it, so the adapter signs in
 * with CODEX_API_KEY / OPENAI_API_KEY. Codex writes that login to auth.json in
 * its home, so the home is a folder of the agent's own (CODEX_HOME): the
 * person's ~/.codex, and a ChatGPT sign-in in it, are neither used nor
 * overwritten.
 */
export function presetRuntimeEnv(preset: string | undefined, repoRoot: string, agentId: string): Record<string, string> {
  if (preset !== "codex") return {};
  const home = path.join(agentHome(repoRoot, agentId), "codex");
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") fs.chmodSync(path.dirname(home), 0o700);
  return { CODEX_HOME: home, NO_BROWSER: "1", DEFAULT_AUTH_REQUEST: JSON.stringify({ methodId: "api-key" }) };
}
