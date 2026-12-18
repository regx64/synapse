import * as vscode from "vscode";
import type { AgentTerminalInputEvent } from "@synapse/protocol";
import type { CoreConnection } from "./connection.js";

/**
 * Claude CLI agents in editor terminals (terminal mode). The core says how to
 * start the CLI (agents.openTerminal); this opens the terminal, types the
 * prompts Synapse sends (tasks, guidance) into it, and tells the core when
 * the terminal closes, which brings the agent back to the chat panel.
 */
export class AgentTerminals implements vscode.Disposable {
  private readonly terminals = new Map<string, vscode.Terminal>();
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly conn: CoreConnection) {
    this.disposables.push(
      vscode.window.onDidCloseTerminal((t) => {
        for (const [id, term] of this.terminals) {
          if (term !== t) continue;
          this.terminals.delete(id);
          void this.conn.call("agents.closeTerminal", { id }).catch(() => {});
        }
      }),
      conn.onEvent((ev) => {
        if (ev.type !== "agent.terminalInput") return;
        const e = ev.data as AgentTerminalInputEvent;
        const term = this.terminals.get(e.agentId);
        if (!term) return;
        if (e.close) {
          this.terminals.delete(e.agentId);
          term.dispose();
        } else if (e.raw) term.sendText(e.text, false);
        else {
          // Pasted, so a prompt over several lines arrives whole, then submitted.
          term.sendText(`\u001b[200~${e.text}\u001b[201~`, false);
          setTimeout(() => term.sendText("\r", false), 150);
        }
      }),
    );
  }

  has(agentId: string): boolean {
    return this.terminals.has(agentId);
  }

  /** Opens (or shows) the agent's terminal. */
  async open(agentId: string): Promise<void> {
    const existing = this.terminals.get(agentId);
    if (existing) return existing.show();
    const launch = await this.conn.call("agents.openTerminal", { id: agentId, typesPrompts: true });
    const term = vscode.window.createTerminal({
      name: launch.name,
      shellPath: launch.command,
      shellArgs: launch.args,
      cwd: launch.cwd,
      env: launch.env,
      iconPath: new vscode.ThemeIcon("hubot"),
      isTransient: true,
    });
    this.terminals.set(agentId, term);
    term.show();
  }

  /** Closes the agent's terminal; the core moves it back to the chat panel. */
  async close(agentId: string): Promise<void> {
    const term = this.terminals.get(agentId);
    this.terminals.delete(agentId);
    term?.dispose();
    await this.conn.call("agents.closeTerminal", { id: agentId });
  }

  /** Agents the core still has in terminal mode without a terminal here (after a reload) go back to the chat panel. */
  reconcile(agents: { id: string; mode?: string }[]): void {
    for (const a of agents) if (a.mode === "terminal" && !this.terminals.has(a.id)) void this.conn.call("agents.closeTerminal", { id: a.id }).catch(() => {});
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
  }
}
