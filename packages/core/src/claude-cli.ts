import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";
import type { AcpClientHandlers, AcpMcpServerStdio, AcpToolCallLocation, InitializeResult } from "./acp.js";
import { killTree } from "./acp.js";

/**
 * The person's own Claude CLI (`claude`), followed through its hooks.
 *
 * Two modes, one conversation (the CLI's session id, resumed with --resume):
 * - chat: Synapse runs `claude -p` with stream-json on stdin and stdout and
 *   shows the turn in its chat panel. API key only (agent-terms.md).
 * - terminal: the CLI runs in an editor terminal and the person talks to it
 *   there, signed in however the CLI is.
 *
 * In both, hooks Synapse adds with --settings send each tool use to the core
 * (claude-hook.ts → agent.hook): PreToolUse goes through the agent's policy
 * and approvals, PostToolUse refreshes ownership, and in the terminal
 * UserPromptSubmit and Stop mark the turns.
 */

/** Hook events Synapse listens to. */
export const HOOK_EVENTS = ["PreToolUse", "PostToolUse", "UserPromptSubmit", "Stop", "SessionStart"] as const;

/**
 * How long a PreToolUse hook may wait for the person (seconds). The hook
 * script gives up a minute earlier and denies, so the CLI never times the
 * hook out (a timed-out hook would let the tool run).
 */
export const PRE_TOOL_TIMEOUT_SEC = 3600;

export interface ClaudeCliFiles {
  /** --settings: Synapse's hooks. */
  settings: string;
  /** --mcp-config: the Synapse MCP server. */
  mcpConfig?: string;
}

/**
 * Writes the files the CLI is started with into `dir` (the agent's own home,
 * outside the repository, mode 0700): the hook settings, the hook script's
 * connection (socket and agent token, mode 0600), and the MCP config.
 */
export function writeClaudeCliFiles(dir: string, p: { hookScript: string; nodePath: string; socket: string; agentToken: string; mcp?: AcpMcpServerStdio }): ClaudeCliFiles {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") fs.chmodSync(dir, 0o700);
  const connection = path.join(dir, "hook-connection.json");
  fs.writeFileSync(connection, JSON.stringify({ socket: p.socket, agentToken: p.agentToken }), { mode: 0o600 });
  const base = `${quote(p.nodePath)} ${quote(p.hookScript)} ${quote(connection)}`;
  const hooks: Record<string, unknown[]> = {};
  for (const event of HOOK_EVENTS) {
    const entry = { type: "command", command: `${base} ${event}`, timeout: event === "PreToolUse" ? PRE_TOOL_TIMEOUT_SEC : 30 };
    hooks[event] = [event === "PreToolUse" || event === "PostToolUse" ? { matcher: "*", hooks: [entry] } : { hooks: [entry] }];
  }
  const settings = path.join(dir, "claude-settings.json");
  fs.writeFileSync(settings, JSON.stringify({ hooks }, null, 2), { mode: 0o600 });
  let mcpConfig: string | undefined;
  if (p.mcp) {
    mcpConfig = path.join(dir, "claude-mcp.json");
    const env = Object.fromEntries(p.mcp.env.map((e) => [e.name, e.value]));
    fs.writeFileSync(mcpConfig, JSON.stringify({ mcpServers: { [p.mcp.name]: { type: "stdio", command: p.mcp.command, args: p.mcp.args, env } } }, null, 2), { mode: 0o600 });
  }
  return { settings, mcpConfig };
}

/** Quotes a path for a hook command line (run by a shell). */
function quote(s: string): string {
  return process.platform === "win32" ? `"${s.replace(/"/g, '""')}"` : `'${s.replace(/'/g, `'\\''`)}'`;
}

export interface ClaudeCliArgsOptions {
  files: ClaudeCliFiles;
  /** The CLI session to continue, or to create with this id. */
  session: { resume: string } | { create: string };
  /** Without the repository's own settings (.claude/settings*.json, .mcp.json) and CLAUDE.md: they are not trusted. */
  userSettingsOnly: boolean;
  /** stream-json under Synapse (chat) or interactive (terminal). */
  mode: "chat" | "terminal";
}

/** The CLI's arguments for one start. */
export function claudeCliArgs(o: ClaudeCliArgsOptions): string[] {
  const args: string[] = [];
  if (o.mode === "chat") args.push("-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose");
  args.push("--settings", o.files.settings);
  if (o.files.mcpConfig) args.push("--mcp-config", o.files.mcpConfig);
  if (o.userSettingsOnly) args.push("--setting-sources", "user", "--strict-mcp-config");
  if ("resume" in o.session) args.push("--resume", o.session.resume);
  else args.push("--session-id", o.session.create);
  return args;
}

export const newCliSessionId = (): string => randomUUID();

/**
 * The text of the CLI's last answer, from its transcript (a JSON line per
 * message; the Stop hook names the file). Terminal mode has no other way to
 * see what the CLI said. Undefined when it cannot be read.
 */
export function lastAssistantText(transcriptPath: string, maxBytes = 512 * 1024): string | undefined {
  let text: string;
  try {
    const fd = fs.openSync(transcriptPath, "r");
    try {
      const size = fs.fstatSync(fd).size;
      const start = Math.max(0, size - maxBytes);
      const buf = Buffer.alloc(size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      text = buf.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return undefined;
  }
  const lines = text.split("\n").reverse();
  for (const line of lines) {
    let m: any;
    try {
      m = JSON.parse(line);
    } catch {
      continue;
    }
    if (m?.type !== "assistant") continue;
    const parts = (m.message?.content ?? []).filter((b: any) => b?.type === "text" && b.text).map((b: any) => b.text as string);
    if (parts.length) return parts.join("\n\n");
  }
  return undefined;
}

/** Tools that only read: they are checked against the worktree but never asked about. */
const READ_TOOLS = new Set(["Read", "Glob", "Grep", "LS", "NotebookRead"]);
/** Tools that neither read files nor act outside the conversation. */
const INERT_TOOLS = new Set(["TodoWrite", "Task", "Agent", "ExitPlanMode", "BashOutput", "KillShell", "KillBash", "ToolSearch", "Skill"]);

/** The ACP tool kind of a Claude CLI tool. */
export function toolKindOf(name: string): string {
  if (name === "Bash") return "execute";
  if (name === "Edit" || name === "MultiEdit" || name === "Write" || name === "NotebookEdit") return "edit";
  if (name === "Read" || name === "NotebookRead") return "read";
  if (name === "Glob" || name === "Grep" || name === "LS") return "search";
  if (name === "WebFetch" || name === "WebSearch") return "fetch";
  if (INERT_TOOLS.has(name)) return "think";
  return "other";
}

/** How Synapse treats a tool use before it runs. */
export function toolClass(name: string): "read" | "inert" | "ask" {
  if (READ_TOOLS.has(name)) return "read";
  if (INERT_TOOLS.has(name)) return "inert";
  return "ask";
}

/** The file or folder a tool use names, if any. */
export function toolPath(input: Record<string, unknown> | undefined): string | undefined {
  if (!input) return undefined;
  for (const k of ["file_path", "notebook_path", "path"]) if (typeof input[k] === "string" && input[k]) return input[k] as string;
  return undefined;
}

/** A short title for a tool use, as the chat panel shows it. */
export function toolTitle(name: string, input: Record<string, unknown> | undefined): string {
  const p = toolPath(input);
  if (name === "Bash" && typeof input?.command === "string") return `Run ${oneLine(input.command)}`;
  if (p) return `${name} ${p}`;
  if (typeof input?.pattern === "string") return `${name} ${oneLine(input.pattern)}`;
  if (typeof input?.url === "string") return `${name} ${input.url}`;
  if (typeof input?.query === "string") return `${name} ${oneLine(input.query)}`;
  if (typeof input?.description === "string") return `${name}: ${oneLine(input.description)}`;
  return name;
}

const oneLine = (s: string) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > 120 ? `${t.slice(0, 117)}…` : t;
};

export function toolLocations(input: Record<string, unknown> | undefined): AcpToolCallLocation[] | undefined {
  const p = toolPath(input);
  return p ? [{ path: p }] : undefined;
}

/** The tool input as ACP raw input: Bash's command, an edit's path and text, as Synapse's policy reads them. */
export function rawInputOf(name: string, input: Record<string, unknown> | undefined): Record<string, unknown> {
  const raw: Record<string, unknown> = { ...(input ?? {}) };
  const p = toolPath(input);
  if (p && raw.file_path === undefined) raw.file_path = p;
  if (name === "Write" && typeof input?.content === "string") raw.content = input.content;
  return raw;
}

export interface ClaudeCliProcessOptions {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  label: string;
  sessionId: string;
  /** The session's cost so far (USD), so a restarted CLI keeps adding to it. */
  costBefore?: number;
}

type Pending = { resolve: (stopReason: string) => void; reject: (err: Error) => void };

/**
 * `claude -p` in stream-json mode, with the same surface as AcpAgentProcess:
 * one long-lived process, one prompt at a time. Its output is turned into the
 * ACP session updates the agent manager already handles.
 */
export class ClaudeCliProcess extends EventEmitter {
  private child?: ChildProcess;
  private pending?: Pending;
  private cancelled = false;
  private cancelTimer?: NodeJS.Timeout;
  private costBase: number;
  sessionId?: string;
  initResult?: InitializeResult;
  lastUsage?: { totalTokens?: number; inputTokens?: number; outputTokens?: number };

  constructor(
    private readonly opts: ClaudeCliProcessOptions,
    private readonly handlers: Pick<AcpClientHandlers, "sessionUpdate">,
  ) {
    super();
    this.costBase = opts.costBefore ?? 0;
  }

  get running(): boolean {
    return !!this.child && this.child.exitCode === null && this.child.signalCode === null;
  }

  async start(): Promise<{ sessionId: string; init: InitializeResult }> {
    const child = spawn(this.opts.command, this.opts.args, {
      cwd: this.opts.cwd,
      env: { ...process.env, ...this.opts.env },
      stdio: ["pipe", "pipe", "pipe"],
      shell: process.platform === "win32",
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    this.child = child;
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", () => resolve());
      child.once("error", (err) =>
        reject(new Error(`${this.opts.label}: failed to start \`${this.opts.command}\` (${err.message}). Install the Claude CLI, or set the preset's command to where it is.`)),
      );
    });
    child.stderr!.setEncoding("utf8");
    child.stderr!.on("data", (d: string) => this.emit("stderr", d));
    child.stdin!.on("error", () => {});
    const lines = readline.createInterface({ input: child.stdout! });
    lines.on("line", (line) => this.onLine(line));
    child.on("exit", (code, signal) => {
      clearTimeout(this.cancelTimer);
      const p = this.pending;
      this.pending = undefined;
      if (p) {
        if (this.cancelled) p.resolve("cancelled");
        else p.reject(new Error(`${this.opts.label}: the CLI exited (${signal ?? `code ${code}`})`));
      }
      this.emit("exit", code, signal);
    });
    this.sessionId = this.opts.sessionId;
    this.initResult = { protocolVersion: 1, agentInfo: { name: "claude" } };
    return { sessionId: this.opts.sessionId, init: this.initResult };
  }

  prompt(text: string): Promise<string> {
    if (!this.running) return Promise.reject(new Error(`${this.opts.label}: not started`));
    if (this.pending) return Promise.reject(new Error(`${this.opts.label}: a turn is already running`));
    this.lastUsage = undefined;
    this.cancelled = false;
    return new Promise((resolve, reject) => {
      this.pending = { resolve, reject };
      this.write({ type: "user", message: { role: "user", content: [{ type: "text", text }] } });
    });
  }

  /** Interrupts the turn; if the CLI does not end it within a few seconds, stops the CLI. */
  cancel(): void {
    if (!this.pending || !this.running) return;
    this.cancelled = true;
    this.write({ type: "control_request", request_id: `synapse-${Date.now()}`, request: { subtype: "interrupt" } });
    clearTimeout(this.cancelTimer);
    this.cancelTimer = setTimeout(() => {
      if (this.pending && this.child) killTree(this.child, "SIGTERM");
    }, 5000);
  }

  async stop(): Promise<void> {
    const child = this.child;
    if (!child || !this.running) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => killTree(child, "SIGKILL"), 3000);
      child.once("exit", () => {
        clearTimeout(timer);
        killTree(child, "SIGKILL");
        resolve();
      });
      child.stdin?.end();
      killTree(child, "SIGTERM");
    });
  }

  /** The CLI confirmed its session: "session" tells the agent manager, which resumes it next time. */
  private setSession(id: string): void {
    this.sessionId = id;
    this.emit("session", id);
  }

  private write(msg: unknown): void {
    this.child?.stdin?.write(`${JSON.stringify(msg)}\n`);
  }

  private update(update: Parameters<AcpClientHandlers["sessionUpdate"]>[0]["update"]): void {
    this.handlers.sessionUpdate({ sessionId: this.sessionId ?? "", update });
  }

  private onLine(line: string): void {
    let msg: Record<string, any>;
    try {
      msg = JSON.parse(line);
    } catch {
      if (line.trim()) this.emit("stderr", `${line}\n`);
      return;
    }
    switch (msg.type) {
      case "system":
        if (msg.subtype === "init" && typeof msg.session_id === "string") this.setSession(msg.session_id);
        return;
      case "assistant": {
        for (const block of msg.message?.content ?? []) {
          if (block?.type === "text" && block.text) this.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: block.text } });
          else if (block?.type === "thinking" && block.thinking) this.update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: block.thinking } });
          else if (block?.type === "tool_use") {
            const input = (block.input ?? {}) as Record<string, unknown>;
            this.update({
              sessionUpdate: "tool_call",
              toolCallId: String(block.id),
              title: toolTitle(block.name, input),
              kind: toolKindOf(block.name),
              status: "in_progress",
              rawInput: rawInputOf(block.name, input),
              locations: toolLocations(input),
            });
          }
        }
        return;
      }
      case "user": {
        const content = msg.message?.content;
        if (!Array.isArray(content)) return;
        for (const block of content) {
          if (block?.type !== "tool_result") continue;
          this.update({ sessionUpdate: "tool_call_update", toolCallId: String(block.tool_use_id), status: block.is_error ? "failed" : "completed" });
        }
        return;
      }
      case "result": {
        clearTimeout(this.cancelTimer);
        if (typeof msg.session_id === "string") this.setSession(msg.session_id);
        const u = msg.usage ?? {};
        const input = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
        const output = u.output_tokens ?? 0;
        if (input || output) this.lastUsage = { inputTokens: input, outputTokens: output, totalTokens: input + output };
        if (typeof msg.total_cost_usd === "number") this.update({ sessionUpdate: "usage_update", cost: { amount: this.costBase + msg.total_cost_usd, currency: "USD" } });
        const p = this.pending;
        this.pending = undefined;
        if (!p) return;
        if (this.cancelled) return p.resolve("cancelled");
        if (msg.subtype === "success" && !msg.is_error) return p.resolve("end_turn");
        if (msg.subtype === "error_max_turns") return p.resolve("max_turn_requests");
        p.reject(new Error(typeof msg.result === "string" && msg.result ? msg.result : `the CLI ended the turn: ${msg.subtype ?? "error"}`));
        return;
      }
      default:
        return;
    }
  }
}
