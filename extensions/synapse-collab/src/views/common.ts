import * as path from "node:path";
import * as vscode from "vscode";
import type { CoreConnection } from "../connection.js";
import { handleViewMessage, type ViewMessage } from "../ui/actions.js";
import { pageHtml, webviewRoots } from "../ui/html.js";
import type { Selection } from "../ui/selection.js";
import { handleTranslation } from "../translate/messages.js";
import type { Translator } from "../translate/translator.js";

export interface ViewDeps {
  conn: CoreConnection;
  selection: Selection;
  context: vscode.ExtensionContext;
  translator: Translator;
}

/** What every Synapse webview receives: core state plus the person's selection. */
export function statePayload(deps: ViewDeps): Record<string, unknown> {
  const { conn, selection, context } = deps;
  return {
    type: "state",
    // Until the core answers, the state from last time (marked as such), so the views draw at once.
    state: conn.state ?? conn.lastState ?? null,
    connected: conn.connected,
    stale: !conn.state && !!conn.lastState,
    starting: conn.starting,
    selected: selection.current,
    repoName: path.basename(conn.repoRoot),
    checklistDismissed: context.workspaceState.get<boolean>("synapse.checklistDismissed", false),
    translation: deps.translator.state(),
  };
}

/**
 * Sets up a webview as a Synapse view: its page, state pushed on every core
 * change and selection change, and its messages handled.
 */
export function attach(webview: vscode.Webview, deps: ViewDeps, view: string, title: string, disposables: vscode.Disposable[], onMessage?: (m: ViewMessage | { type: string; [k: string]: unknown }) => boolean | Promise<boolean>): () => void {
  webview.options = { enableScripts: true, localResourceRoots: webviewRoots(deps.context.extensionUri) };
  webview.html = pageHtml(webview, deps.context.extensionUri, view, title);
  const post = () => void webview.postMessage(statePayload(deps));
  disposables.push(
    deps.conn.onState(post),
    deps.selection.onChange(post),
    vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration("synapse.translation") && post()),
    deps.translator.onReady(() => void webview.postMessage({ type: "translationReset" })),
    webview.onDidReceiveMessage(async (m: ViewMessage) => {
      if (m.type === "ready") post();
      if (await handleTranslation(m as unknown as { type: string }, webview, deps.translator)) return;
      if (onMessage && (await onMessage(m))) return;
      await handleViewMessage(m, deps.conn, deps.selection, deps.context);
      if (m.type === "dismissChecklist") post();
    }),
  );
  return post;
}
