import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { SynapseCore, serve } from "../src/index.js";
import { claudeCliArgs, lastAssistantText, toolClass, toolKindOf, toolTitle, writeClaudeCliFiles } from "../src/claude-cli.js";
import { listPresets } from "../src/presets.js";
import { SHOP, makeRepo, waitFor } from "../src/testing.js";

/**
 * A stand-in for the Claude CLI in chat mode: stream-json in and out, and
 * the hooks from --settings run as the real CLI runs them (a shell command,
 * the hook's JSON on stdin, its answer on stdout). A prompt that is JSON
 * asks it to use a tool: {"write": {"path", "content"}} or {"bash": "cmd"}.
 */
const FAKE_CLAUDE = String.raw`
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";
const argv = process.argv.slice(2);
const get = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(argv) + "\n");
const settings = JSON.parse(fs.readFileSync(get("--settings"), "utf8"));
const sid = get("--resume") ?? get("--session-id");
const out = (m) => process.stdout.write(JSON.stringify(m) + "\n");
const hook = (event, payload) => new Promise((resolve) => {
  const c = spawn(settings.hooks[event][0].hooks[0].command, { shell: true });
  let o = "";
  c.stdout.on("data", (d) => (o += d));
  c.on("exit", () => { try { resolve(JSON.parse(o || "{}")); } catch { resolve({}); } });
  c.stdin.end(JSON.stringify({ session_id: sid, hook_event_name: event, cwd: process.cwd(), ...payload }));
});
await hook("SessionStart", { source: get("--resume") ? "resume" : "startup" });
let n = 0, cost = 0;
for await (const line of readline.createInterface({ input: process.stdin })) {
  const m = JSON.parse(line);
  if (m.type !== "user") continue;
  out({ type: "system", subtype: "init", session_id: sid });
  let spec = {};
  try { spec = JSON.parse(m.message.content[0].text); } catch {}
  const tool = spec.write ? { name: "Write", input: { file_path: spec.write.path, content: spec.write.content } } : spec.bash ? { name: "Bash", input: { command: spec.bash } } : undefined;
  if (tool) {
    const id = "tu" + ++n;
    out({ type: "assistant", message: { content: [{ type: "tool_use", id, name: tool.name, input: tool.input }] } });
    const d = await hook("PreToolUse", { tool_name: tool.name, tool_input: tool.input, tool_use_id: id });
    const ok = d.hookSpecificOutput?.permissionDecision === "allow";
    if (ok && tool.name === "Write") {
      const abs = path.resolve(process.cwd(), tool.input.file_path);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, tool.input.content);
    }
    out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: !ok }] } });
    if (ok) await hook("PostToolUse", { tool_name: tool.name, tool_input: tool.input, tool_use_id: id, tool_response: {} });
    out({ type: "assistant", message: { content: [{ type: "text", text: ok ? "done with " + tool.name : "denied: " + (d.hookSpecificOutput?.permissionDecisionReason ?? "?") }] } });
  } else out({ type: "assistant", message: { content: [{ type: "text", text: "hello" }] } });
  cost += 0.01;
  out({ type: "result", subtype: "success", is_error: false, result: "ok", session_id: sid, total_cost_usd: cost, usage: { input_tokens: 10, output_tokens: 5 } });
}
`;

function fakeClaude(): { script: string; log: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "synapse-fake-claude-"));
  const script = path.join(dir, "claude.mjs");
  fs.writeFileSync(script, FAKE_CLAUDE);
  return { script, log: path.join(dir, "argv.log") };
}

/** A core served on a socket (the hook script connects to it), cleaned up after. */
async function openServed(): Promise<{ core: SynapseCore; close: () => Promise<void> }> {
  const core = await SynapseCore.open({ workspace: makeRepo(SHOP), ephemeral: true });
  const socket = process.platform === "win32" ? `\\\\.\\pipe\\synapse-cc-${process.pid}-${Date.now()}` : path.join(os.tmpdir(), `synapse-cc-${process.pid}-${Date.now()}.sock`);
  const server = await serve(core, { socket });
  return {
    core,
    close: async () => {
      await core.close();
      await server.close();
    },
  };
}

const state = (core: SynapseCore, id: string) => core.store.getAgent(id)!;

test("the Claude CLI preset: CLI transport, API keys in the chat panel, trusted settings like Claude's", () => {
  const p = listPresets({}).find((x) => x.id === "claude-cli")!;
  assert.equal(p.transport, "claude-cli");
  assert.equal(p.command, "claude");
  assert.deepEqual(p.requiresEnv?.anyOf, ["ANTHROPIC_API_KEY", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"]);
  assert.doesNotMatch(p.name, /Claude Code/, "not named after Anthropic's product");
});

test("CLI arguments: stream-json only in the chat panel; resume or create the session; untrusted repository settings left out", () => {
  const files = { settings: "/h/s.json", mcpConfig: "/h/m.json" };
  const chat = claudeCliArgs({ files, session: { create: "abc" }, userSettingsOnly: false, mode: "chat" });
  assert.deepEqual(chat.slice(0, 6), ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"]);
  assert.ok(chat.includes("--session-id") && chat.includes("abc"));
  assert.ok(!chat.includes("--strict-mcp-config"));
  const term = claudeCliArgs({ files, session: { resume: "abc" }, userSettingsOnly: true, mode: "terminal" });
  assert.ok(!term.includes("-p"));
  assert.deepEqual(term.slice(term.indexOf("--resume"), term.indexOf("--resume") + 2), ["--resume", "abc"]);
  assert.ok(term.includes("--strict-mcp-config"));
  assert.deepEqual(term.slice(term.indexOf("--setting-sources"), term.indexOf("--setting-sources") + 2), ["--setting-sources", "user"]);
});

test("hook files: every event, a long PreToolUse timeout, the connection readable by the owner only", () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "synapse-hooks-")), "claude");
  const files = writeClaudeCliFiles(dir, { hookScript: "/x/claude-hook.mjs", nodePath: "/usr/bin/node", socket: "/tmp/s.sock", agentToken: "tok", mcp: { name: "synapse", command: "/usr/bin/node", args: ["/x/mcp.mjs"], env: [{ name: "A", value: "b" }] } });
  const s = JSON.parse(fs.readFileSync(files.settings, "utf8"));
  for (const e of ["PreToolUse", "PostToolUse", "UserPromptSubmit", "Stop", "SessionStart"]) assert.match(s.hooks[e][0].hooks[0].command, new RegExp(`claude-hook\\.mjs.* ${e}$`));
  assert.equal(s.hooks.PreToolUse[0].matcher, "*");
  assert.ok(s.hooks.PreToolUse[0].hooks[0].timeout >= 3600);
  const conn = path.join(dir, "hook-connection.json");
  assert.deepEqual(JSON.parse(fs.readFileSync(conn, "utf8")), { socket: "/tmp/s.sock", agentToken: "tok" });
  if (process.platform !== "win32") assert.equal(fs.statSync(conn).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(fs.readFileSync(files.mcpConfig!, "utf8")).mcpServers.synapse, { type: "stdio", command: "/usr/bin/node", args: ["/x/mcp.mjs"], env: { A: "b" } });
});

test("tool mapping", () => {
  assert.equal(toolKindOf("Bash"), "execute");
  assert.equal(toolKindOf("MultiEdit"), "edit");
  assert.equal(toolKindOf("Grep"), "search");
  assert.equal(toolClass("Read"), "read");
  assert.equal(toolClass("TodoWrite"), "inert");
  assert.equal(toolClass("WebFetch"), "ask");
  assert.equal(toolClass("mcp__github__create_issue"), "ask");
  assert.equal(toolTitle("Bash", { command: "npm   test" }), "Run npm test");
  assert.equal(toolTitle("Edit", { file_path: "src/a.ts" }), "Edit src/a.ts");
});

test("the CLI's last answer is read from its transcript", () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "synapse-tr-")), "t.jsonl");
  const lines = [
    { type: "user", message: { content: "hi" } },
    { type: "assistant", message: { content: [{ type: "text", text: "first" }] } },
    { type: "assistant", message: { content: [{ type: "tool_use", id: "x", name: "Bash", input: {} }] } },
    { type: "assistant", message: { content: [{ type: "text", text: "last answer" }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "x" }] } },
  ];
  fs.writeFileSync(f, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  assert.equal(lastAssistantText(f), "last answer");
  assert.equal(lastAssistantText(path.join(path.dirname(f), "missing.jsonl")), undefined);
});

test("chat mode refuses to start without an API key", async () => {
  const saved = { ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, CLAUDE_CODE_USE_BEDROCK: process.env.CLAUDE_CODE_USE_BEDROCK, CLAUDE_CODE_USE_VERTEX: process.env.CLAUDE_CODE_USE_VERTEX };
  for (const k of Object.keys(saved)) delete process.env[k];
  const { core, close } = await openServed();
  try {
    const fake = fakeClaude();
    await core.agents.add({ preset: "claude-cli", id: "cc", command: process.execPath, args: [fake.script] });
    await assert.rejects(core.agents.start("cc"), /needs one of ANTHROPIC_API_KEY/);
    assert.ok(!fs.existsSync(fake.log), "the CLI was not started");
  } finally {
    await close();
    for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v;
  }
});

test("chat mode: the CLI's tool uses go through the hooks to the agent's policy, and the conversation resumes", async () => {
  const { core, close } = await openServed();
  try {
    const fake = fakeClaude();
    await core.agents.add({ preset: "claude-cli", id: "cc", command: process.execPath, args: [fake.script], env: { ANTHROPIC_API_KEY: "sk-test" } });
    process.env.FAKE_LOG = fake.log;
    await core.agents.start("cc");
    const wt = state(core, "cc").worktree.path;
    assert.equal(state(core, "cc").payer?.variable, "ANTHROPIC_API_KEY");

    // Inside the worktree: the policy allows it, the CLI writes the file.
    core.agents.prompt("cc", JSON.stringify({ write: { path: "src/new.ts", content: "export const n = 1;\n" } }));
    await waitFor(() => (state(core, "cc").status === "idle" && state(core, "cc").turn?.endedAt ? true : undefined), "first turn");
    assert.equal(fs.readFileSync(path.join(wt, "src/new.ts"), "utf8"), "export const n = 1;\n");
    assert.match(state(core, "cc").lastMessage ?? "", /done with Write/);
    assert.equal(state(core, "cc").toolCalls.at(-1)?.status, "completed");
    assert.equal(state(core, "cc").toolCalls.at(-1)?.kind, "edit");
    const sid = state(core, "cc").cliSessionId;
    assert.ok(sid, "the CLI's session is kept");

    // Outside the worktree: denied before the CLI runs it.
    core.agents.prompt("cc", JSON.stringify({ write: { path: "../escape.txt", content: "x" } }));
    await waitFor(() => (/denied/.test(state(core, "cc").lastMessage ?? "") && state(core, "cc").status === "idle" ? true : undefined), "second turn");
    assert.ok(!fs.existsSync(path.join(wt, "..", "escape.txt")));
    assert.match(state(core, "cc").lastMessage ?? "", /outside the agent's worktree/);

    // A command no rule covers: an approval card; the person says yes.
    core.agents.prompt("cc", JSON.stringify({ bash: "make deploy-preview" }));
    const approval = await waitFor(() => core.store.listApprovals().find((a) => a.agentId === "cc" && a.status === "pending"), "approval");
    assert.equal(state(core, "cc").status, "awaiting-approval");
    assert.equal(approval.toolKind, "execute");
    core.agents.resolveApproval(approval.id, undefined, false);
    await waitFor(() => (/done with Bash/.test(state(core, "cc").lastMessage ?? "") && state(core, "cc").status === "idle" ? true : undefined), "approved turn");
    assert.ok((state(core, "cc").usage?.cost?.amount ?? 0) > 0, "cost is kept");

    // A restart continues the same conversation.
    await core.agents.restart("cc");
    const starts = await waitFor(() => {
      const l = fs.readFileSync(fake.log, "utf8").trim().split("\n");
      return l.length === 2 ? l.map((x) => JSON.parse(x) as string[]) : undefined;
    }, "second start");
    assert.ok(starts[0]!.includes("--session-id"));
    assert.deepEqual(starts[1]!.slice(starts[1]!.indexOf("--resume"), starts[1]!.indexOf("--resume") + 2), ["--resume", sid]);
  } finally {
    delete process.env.FAKE_LOG;
    await close();
  }
});

test("terminal mode: the CLI's own sign-in, turns and approvals from its hooks, guidance at Stop, back to chat", async () => {
  const { core, close } = await openServed();
  try {
    const fake = fakeClaude();
    await core.agents.add({ preset: "claude-cli", id: "cc", command: process.execPath, args: [fake.script], env: { ANTHROPIC_API_KEY: "sk-secret" } });
    const launch = await core.handlers()["agents.openTerminal"]({ id: "cc", typesPrompts: true });
    // The CLI's own arguments: on macOS the launch runs it inside `sandbox-exec -p <profile>`.
    assert.ok(launch.args.includes(fake.script), "the CLI is launched");
    const cliArgs = launch.args.slice(launch.args.indexOf(fake.script));
    assert.ok(!cliArgs.includes("-p"), "interactive");
    assert.ok(cliArgs.includes("--session-id"));
    assert.deepEqual(launch.env, { SYNAPSE_AGENT_ID: "cc" }, "no stored credentials are passed");
    assert.equal(launch.cwd, state(core, "cc").worktree.path);
    assert.equal(state(core, "cc").mode, "terminal");
    assert.equal(state(core, "cc").payer?.kind, "sign-in");
    await assert.rejects(core.agents.start("cc"), /runs in a terminal/);

    const hook = (event: string, payload: Record<string, unknown>) => core.agentHandlers("cc")["agent.hook"]({ event, payload });
    await hook("SessionStart", { session_id: "11111111-2222-3333-4444-555555555555" });
    assert.equal(state(core, "cc").cliSessionId, "11111111-2222-3333-4444-555555555555");

    // The person types in the terminal.
    await hook("UserPromptSubmit", { prompt: "add a cap" });
    assert.equal(state(core, "cc").status, "working");
    assert.equal(state(core, "cc").turn?.prompt, "add a cap");

    const deny = await hook("PreToolUse", { tool_name: "Read", tool_input: { file_path: "/etc/passwd" }, tool_use_id: "r1" });
    assert.equal((deny.hookSpecificOutput as any).permissionDecision, "deny");
    const allow = await hook("PreToolUse", { tool_name: "Edit", tool_input: { file_path: "src/pricing.ts", old_string: "a", new_string: "b" }, tool_use_id: "e1" });
    assert.equal((allow.hookSpecificOutput as any).permissionDecision, "allow");

    // A command no rule covers waits for the person.
    const pending = hook("PreToolUse", { tool_name: "Bash", tool_input: { command: "make deploy-preview" }, tool_use_id: "b1" });
    const ap = await waitFor(() => core.store.listApprovals().find((a) => a.agentId === "cc" && a.status === "pending"), "approval");
    assert.equal(state(core, "cc").status, "awaiting-approval");
    core.agents.resolveApproval(ap.id, undefined, true);
    assert.equal(((await pending).hookSpecificOutput as any).permissionDecision, "deny");
    await hook("PostToolUse", { tool_name: "Edit", tool_input: { file_path: "src/pricing.ts" }, tool_use_id: "e1", tool_response: {} });
    assert.equal(state(core, "cc").toolCalls.find((c) => c.id === "e1")?.status, "completed");

    // Guidance while it works reaches it at the end of its turn: Stop is blocked with it.
    core.agents.steer("cc", "Use integer cents");
    const stop1 = await hook("Stop", {});
    assert.equal(stop1.decision, "block");
    assert.match(String(stop1.reason), /Use integer cents/);
    assert.equal(state(core, "cc").status, "working");
    const stop2 = await hook("Stop", { stop_hook_active: true });
    assert.deepEqual(stop2, {});
    assert.equal(state(core, "cc").status, "idle");
    assert.equal(state(core, "cc").turn?.stopReason, "end_turn");

    // Synapse's own prompt (a task) is typed into the terminal.
    const typed: string[] = [];
    core.store.on("event", (ev: { type: string; data: { agentId: string; text: string } }) => {
      if (ev.type === "agent.terminalInput") typed.push(ev.data.text);
    });
    core.agents.prompt("cc", "Write the tests");
    assert.deepEqual(typed, ["Write the tests"]);
    assert.equal(state(core, "cc").status, "working");
    await hook("UserPromptSubmit", { prompt: "Write the tests" });
    assert.equal(state(core, "cc").turn?.prompt, "Write the tests", "not counted twice");
    await hook("Stop", {});

    const back = await core.handlers()["agents.closeTerminal"]({ id: "cc" });
    assert.equal(back.mode, undefined);
    assert.equal(back.status, "stopped");
  } finally {
    await close();
  }
});

test("terminal mode without an editor to type prompts: Synapse's prompt waits for the next turn", async () => {
  const { core, close } = await openServed();
  try {
    await core.agents.add({ preset: "claude-cli", id: "cc", command: process.execPath, args: ["x"] });
    await core.handlers()["agents.openTerminal"]({ id: "cc" });
    core.agents.prompt("cc", "Write the tests");
    assert.equal(state(core, "cc").status, "idle", "not stuck as working");
    assert.deepEqual(state(core, "cc").guidance?.map((g) => g.text), ["Write the tests"]);
    const hook = (event: string, payload: Record<string, unknown>) => core.agentHandlers("cc")["agent.hook"]({ event, payload });
    await hook("UserPromptSubmit", { prompt: "go on" });
    const stop = await hook("Stop", {});
    assert.equal(stop.decision, "block");
    assert.match(String(stop.reason), /Write the tests/);
  } finally {
    await close();
  }
});
