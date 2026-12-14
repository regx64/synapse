import type * as vscode from "vscode";
import type { Translator } from "./translator.js";

type Msg = { type: string; [k: string]: unknown };

/**
 * A webview's translation requests (media/ui/kit.js). Returns true when the
 * message was one of them. Messages that carry the person's `originals`
 * (they confirmed an English translation) are remembered, so the
 * conversation shows their own words, and then handled as usual.
 */
export async function handleTranslation(m: Msg, webview: vscode.Webview, translator: Translator): Promise<boolean> {
  if (m.type === "translate") {
    const fields = (m.fields ?? {}) as Record<string, string>;
    try {
      const out = await translator.toEnglish(fields);
      void webview.postMessage({ type: "translation", reqId: m.reqId, fields: out ?? fields });
    } catch (err) {
      void webview.postMessage({ type: "translation", reqId: m.reqId, error: (err as Error).message });
    }
    return true;
  }
  if (m.type === "translateView") {
    const texts = ((m.texts ?? []) as unknown[]).filter((t): t is string => typeof t === "string").slice(0, 200);
    const items = translator.cached(texts);
    // What is known shows at once; the rest as each is translated.
    if (Object.keys(items).length) void webview.postMessage({ type: "translated", items });
    const rest = texts.filter((t) => items[t] === undefined);
    const done = new Set<string>();
    await translator.toPerson(rest, (text, translated) => {
      done.add(text);
      void webview.postMessage({ type: "translated", items: { [text]: translated } });
    });
    // What was not translated (already in the person's language, or no translator yet) shows as it is.
    const unchanged: Record<string, string> = {};
    for (const t of rest) if (!done.has(t)) unchanged[t] = t;
    if (Object.keys(unchanged).length) void webview.postMessage({ type: "translated", items: unchanged });
    return true;
  }
  const originals = m.originals as Record<string, string> | undefined;
  if (originals && typeof originals === "object") {
    for (const [k, original] of Object.entries(originals)) if (typeof m[k] === "string" && typeof original === "string") translator.remember(m[k] as string, original);
  }
  return false;
}
