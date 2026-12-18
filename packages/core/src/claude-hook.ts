#!/usr/bin/env node
import * as fs from "node:fs";
import * as net from "node:net";
import { JsonRpcPeer } from "@synapse/protocol";

/**
 * The hook command Synapse gives the Claude CLI (claude-cli.ts):
 * `node claude-hook.mjs <connection.json> <event>`, with the hook's JSON on
 * stdin. It passes the hook to the core as this agent (agent.hook, with the
 * agent's token) and prints the core's answer as the hook's output.
 *
 * When the core cannot be reached, a tool use is denied (PreToolUse): the
 * agent's policy cannot be checked. Other events are let through.
 */

const DEADLINE_MS = (3600 - 60) * 1000;

function out(obj: unknown): never {
  process.stdout.write(JSON.stringify(obj));
  process.exit(0);
}

function deny(event: string, reason: string): never {
  if (event !== "PreToolUse") process.exit(0);
  out({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } });
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function main(): Promise<void> {
  const [connectionFile, event = ""] = process.argv.slice(2);
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse((await readStdin()) || "{}");
  } catch {
    // Kept empty: the core decides with what it has.
  }
  let conn: { socket?: string; agentToken?: string };
  try {
    conn = JSON.parse(fs.readFileSync(connectionFile ?? "", "utf8"));
  } catch {
    return deny(event, "Synapse could not read its hook settings, so it cannot check this tool use.");
  }
  if (!conn.socket || !conn.agentToken) return deny(event, "Synapse's hook settings are incomplete.");

  const socket = net.connect(conn.socket);
  const connected = await new Promise<boolean>((resolve) => {
    socket.once("connect", () => resolve(true));
    socket.once("error", () => resolve(false));
  });
  if (!connected) return deny(event, "Synapse is not running, so this tool use cannot be checked against the agent's policy. Start Synapse, or close this agent's terminal.");
  const peer = new JsonRpcPeer(socket, socket, { name: "claude-hook" });
  const timer = setTimeout(() => deny(event, "No answer from the person in time."), DEADLINE_MS);
  try {
    await peer.request("agent.hello", { agentToken: conn.agentToken }, { timeoutMs: 15_000 });
    const result = await peer.request<Record<string, unknown>>("agent.hook", { event, payload }, { timeoutMs: DEADLINE_MS });
    clearTimeout(timer);
    out(result ?? {});
  } catch (err) {
    clearTimeout(timer);
    deny(event, `Synapse could not check this tool use: ${(err as Error).message}`);
  }
}

void main();
