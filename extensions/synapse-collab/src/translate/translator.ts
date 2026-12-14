import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";
import * as vscode from "vscode";
import { l } from "../ui/l10n.js";
import { cacheKey, translateText, type Cache, type Engine } from "./pipeline.js";
import { hasForeignLetters, inLanguage, instruction, languageName } from "./text.js";

/** The built-in translator: a small instruction model (Apache-2.0), run on the person's machine. */
export const LOCAL_MODEL = { id: "onnx-community/Qwen2.5-1.5B-Instruct", dtype: "q4", file: "onnx/model_q4.onnx", sizeGb: 1.8 };
const GEMINI_SECRET = "synapse.translation.geminiKey";
const CACHE_LIMIT = 3000;

type Settings = { agentsInEnglish: boolean; showTranslated: boolean; engine: "local" | "gemini"; geminiModel: string };

/**
 * Synapse talks to agents in English (fewer tokens, and the language agents
 * work best in) and shows the person their own language. The person's text
 * is translated to English before it reaches an agent; agents' text is
 * translated for display. Translations are cached, so each text is
 * translated once.
 */
export class Translator implements vscode.Disposable {
  private readonly cache = new Map<string, string>();
  private readonly cacheFile: string;
  private saveTimer: NodeJS.Timeout | undefined;
  private readonly inFlight = new Map<string, Promise<string>>();
  private local: LocalEngine | undefined;
  private consent: Promise<boolean> | undefined;
  private readonly readyEmitter = new vscode.EventEmitter<void>();
  /** A translator became usable (the model downloaded, or a key set): views translate again what they showed as it was. */
  readonly onReady = this.readyEmitter.event;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.cacheFile = path.join(context.globalStorageUri.fsPath, "translations.json");
    try {
      for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(this.cacheFile, "utf8")) as Record<string, string>)) this.cache.set(k, v);
    } catch {
      // no cache yet
    }
  }

  /** The person's language when Synapse translates for them (undefined: English, or a language it does not handle). */
  get personLanguage(): { code: string; name: string } | undefined {
    const code = vscode.env.language;
    const name = languageName(code);
    return name ? { code, name } : undefined;
  }

  private settings(): Settings {
    const c = vscode.workspace.getConfiguration("synapse.translation");
    return {
      agentsInEnglish: c.get<boolean>("agentsInEnglish", true),
      showTranslated: c.get<boolean>("showTranslated", true),
      engine: c.get<"local" | "gemini">("engine", "local"),
      geminiModel: c.get<string>("geminiModel", "gemini-flash-lite-latest"),
    };
  }

  /** Whether the person's text bound for agents is translated, and agents' text shown translated. */
  state(): { toAgents: boolean; toPerson: boolean } {
    const lang = this.personLanguage;
    const s = this.settings();
    return { toAgents: !!lang && s.agentsInEnglish, toPerson: !!lang && s.showTranslated };
  }

  /**
   * The person's text, in English, for an agent. Returns undefined when
   * nothing needs translating (already English, or translation off).
   */
  async toEnglish(fields: Record<string, string>): Promise<Record<string, string> | undefined> {
    const lang = this.personLanguage;
    if (!this.state().toAgents || !lang) return undefined;
    if (!Object.values(fields).some(hasForeignLetters)) return undefined;
    const engine = await this.engine();
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(fields)) out[k] = hasForeignLetters(v) ? await this.translate(v, lang.name, "English", "en", engine) : v;
    return out;
  }

  /** Remembers what the person wrote for the English sent, so the conversation shows their own words. */
  remember(english: string, original: string): void {
    const lang = this.personLanguage;
    if (!lang || !english || english === original) return;
    this.put(cacheKey(lang.code, english), original);
  }

  /** Agents' texts in the person's language: those already translated, at once; the rest as they are done. */
  cached(texts: string[]): Record<string, string> {
    const lang = this.personLanguage;
    const out: Record<string, string> = {};
    if (!lang || !this.state().toPerson) return out;
    for (const t of texts) {
      const v = this.cache.get(cacheKey(lang.code, t));
      if (v !== undefined) out[t] = v;
    }
    return out;
  }

  /** Translates agents' texts for display. Texts already in the person's language are left out. */
  async toPerson(texts: string[], onEach: (text: string, translated: string) => void): Promise<void> {
    const lang = this.personLanguage;
    if (!lang || !this.state().toPerson) return;
    const todo = [...new Set(texts)].filter((t) => t.trim() && /\p{L}/u.test(t) && !inLanguage(t, lang.code) && !this.cache.has(cacheKey(lang.code, t)));
    if (!todo.length) return;
    const engine = await this.engine({ quiet: true });
    if (!engine) return;
    for (const t of todo) {
      try {
        onEach(t, await this.translate(t, "English", lang.name, lang.code, engine));
      } catch {
        // shown untranslated
      }
    }
  }

  async setGeminiKey(): Promise<void> {
    const key = await vscode.window.showInputBox({
      title: l("Gemini API key for translation"),
      prompt: l("Synapse sends the text it translates to Google's Gemini API with this key. Get a free key at aistudio.google.com."),
      password: true,
      ignoreFocusOut: true,
    });
    if (key === undefined) return;
    if (key.trim()) await this.context.secrets.store(GEMINI_SECRET, key.trim());
    else await this.context.secrets.delete(GEMINI_SECRET);
    if (key.trim()) this.readyEmitter.fire();
  }

  dispose(): void {
    this.readyEmitter.dispose();
    this.local?.dispose();
    this.flush();
  }

  private async translate(text: string, from: string, to: string, toCode: string, engine: Engine | undefined): Promise<string> {
    if (!engine) throw new Error(l("No translator is set up"));
    const key = cacheKey(toCode, text);
    const known = this.cache.get(key);
    if (known !== undefined) return known;
    let p = this.inFlight.get(key);
    if (!p) {
      const cache: Cache = { get: (k) => this.cache.get(k), set: (k, v) => this.put(k, v) };
      p = translateText(text, { from, to, toCode }, engine, cache).finally(() => this.inFlight.delete(key));
      this.inFlight.set(key, p);
    }
    return p;
  }

  /** The engine to use; asks before the first download of the built-in model. */
  private async engine(opts: { quiet?: boolean } = {}): Promise<Engine | undefined> {
    const s = this.settings();
    if (s.engine === "gemini") {
      const key = await this.context.secrets.get(GEMINI_SECRET);
      if (!key) {
        if (!opts.quiet) {
          const pick = await vscode.window.showWarningMessage(l("Synapse translation uses Gemini, but no Gemini API key is set."), l("Set key"));
          if (pick) await this.setGeminiKey();
        }
        const again = await this.context.secrets.get(GEMINI_SECRET);
        if (!again) return undefined;
        return new GeminiEngine(again, s.geminiModel);
      }
      return new GeminiEngine(key, s.geminiModel);
    }
    const models = path.join(this.context.globalStorageUri.fsPath, "models");
    const have = fs.existsSync(path.join(models, LOCAL_MODEL.id, LOCAL_MODEL.file));
    if (!have) {
      if (opts.quiet) return undefined;
      this.consent ??= (async () => {
        const download = l("Download ({0} GB)", LOCAL_MODEL.sizeGb);
        const gemini = l("Use Gemini instead");
        const pick = await vscode.window.showInformationMessage(
          l("Synapse sends agents English and shows you their replies in your language. The built-in translator runs on this computer; it needs a one-time download of a {0} GB model from Hugging Face.", LOCAL_MODEL.sizeGb),
          { modal: true },
          download,
          gemini,
        );
        if (pick === gemini) {
          await vscode.workspace.getConfiguration("synapse.translation").update("engine", "gemini", vscode.ConfigurationTarget.Global);
          await this.setGeminiKey();
          return false;
        }
        return pick === download;
      })().finally(() => (this.consent = undefined));
      // Declined, or chose Gemini (then the setting says so and that engine is used).
      if (!(await this.consent)) return this.settings().engine === "gemini" ? this.engine(opts) : undefined;
    }
    this.local ??= new LocalEngine(this.context.extensionUri.fsPath, models);
    if (!have) {
      await this.local.load();
      this.readyEmitter.fire();
    }
    return this.local;
  }

  private put(key: string, value: string): void {
    this.cache.delete(key);
    this.cache.set(key, value);
    while (this.cache.size > CACHE_LIMIT) this.cache.delete(this.cache.keys().next().value!);
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flush(), 2000);
  }

  private flush(): void {
    clearTimeout(this.saveTimer);
    try {
      fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true });
      fs.writeFileSync(this.cacheFile, JSON.stringify(Object.fromEntries(this.cache)));
    } catch {
      // best effort
    }
  }
}

/** Google's Gemini API, with the person's own key (synapse.translation.engine = gemini). */
class GeminiEngine implements Engine {
  readonly id = "gemini";
  constructor(
    private readonly key: string,
    private readonly model: string,
  ) {}

  async translate(text: string, from: string, to: string): Promise<string> {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": this.key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: instruction(from, to) }] },
        contents: [{ role: "user", parts: [{ text }] }],
        generationConfig: { temperature: 0 },
      }),
    });
    if (!res.ok) throw new Error(`Gemini: HTTP ${res.status}`);
    const data = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    const out = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
    if (!out.trim()) throw new Error("Gemini: empty translation");
    return out;
  }
}

/** The built-in model, in its own process (dist/translate/worker.mjs). */
class LocalEngine implements Engine, vscode.Disposable {
  readonly id = "local";
  private proc: ChildProcessWithoutNullStreams | undefined;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (t: string) => void; reject: (e: Error) => void }>();

  constructor(
    private readonly extensionPath: string,
    private readonly models: string,
  ) {}

  /** Starts the model, downloading it with progress shown when it is not there yet. */
  async load(): Promise<void> {
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: l("Synapse: downloading the translator"), cancellable: false }, async (progress) => {
      const files = new Map<string, { loaded: number; total: number }>();
      let shown = 0;
      this.onProgress = (p) => {
        files.set(p.file, p);
        let loaded = 0;
        let total = 0;
        for (const f of files.values()) (loaded += f.loaded), (total += f.total);
        const pct = total ? Math.floor((loaded / total) * 100) : 0;
        if (pct > shown) progress.report({ increment: pct - shown, message: `${(loaded / 1e9).toFixed(2)} / ${(total / 1e9).toFixed(2)} GB` }), (shown = pct);
      };
      await this.request({ load: true });
      this.onProgress = undefined;
    });
  }

  translate(text: string, from: string, to: string): Promise<string> {
    return this.request({ text, from, to });
  }

  dispose(): void {
    this.proc?.kill();
    this.proc = undefined;
  }

  private onProgress: ((p: { file: string; loaded: number; total: number }) => void) | undefined;

  private request(m: Record<string, unknown>): Promise<string> {
    const proc = this.start();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      proc.stdin.write(JSON.stringify({ id, ...m }) + "\n");
    });
  }

  private start(): ChildProcessWithoutNullStreams {
    if (this.proc) return this.proc;
    const script = path.join(this.extensionPath, "dist", "translate", "worker.mjs");
    const proc = spawn(process.execPath, [script, this.models, LOCAL_MODEL.id, LOCAL_MODEL.dtype], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, stdio: ["pipe", "pipe", "pipe"] });
    readline.createInterface({ input: proc.stdout }).on("line", (line) => {
      let m: { id?: number; text?: string; error?: string; progress?: { file: string; loaded: number; total: number } };
      try {
        m = JSON.parse(line) as typeof m;
      } catch {
        return;
      }
      if (m.progress) return this.onProgress?.(m.progress);
      const p = m.id !== undefined ? this.pending.get(m.id) : undefined;
      if (!p) return;
      this.pending.delete(m.id!);
      if (m.error !== undefined) p.reject(new Error(m.error));
      else p.resolve(m.text ?? "");
    });
    proc.on("exit", () => {
      this.proc = undefined;
      for (const p of this.pending.values()) p.reject(new Error(l("The translator stopped")));
      this.pending.clear();
    });
    proc.stderr.resume();
    this.proc = proc;
    return proc;
  }
}
