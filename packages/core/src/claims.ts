import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentOwnership, AgentState, Conflict, FileChange } from "@synapse/protocol";
import { detectConflictsChecked } from "./conflicts.js";
import { runGit, showFile } from "./git.js";
import { diffLines, oldRanges, similarity, toOld, touching, type Hunk } from "./linediff.js";
import { diffSymbols, MAX_PARSE_BYTES, type FileDetail, type OwnershipService } from "./ownership.js";
import type { StateStore } from "./store.js";
import { languageFor, parseSource } from "./symbols.js";

/**
 * Edits that would collide are stopped before they happen. An agent's edit
 * is refused when git could not merge it with what another agent has
 * already changed in its own worktree. Cheap first: only an edit whose
 * lines overlap or touch the other agent's changed lines (in the base
 * version of the file) can collide; those are then merged for real with
 * git's own three-way merge, and refused only when the edit adds a
 * conflict (experiment E1 in docs/experiments.md). An agent holds the lines
 * it changed until its work is merged, reset or discarded; nothing else
 * needs releasing.
 *
 * Code that merges cleanly can still break: an edit is also refused when it
 * adds a call that does not fit a signature another agent changed (or a call
 * to a function another agent removed), or changes the signature of a
 * function another agent's new code calls. The same rule as the
 * signature-change conflict (conflicts.ts), checked before the edit is made.
 */

export type ClaimMode = "refuse" | "ask" | "off";

export interface Overlap {
  holder: string;
  path: string;
  /** The holder's changed lines the edit touches, in the base version (1-based, inclusive). */
  lines: [number, number];
  /** The holder's task, when it has one. */
  taskId?: string;
  /** Not lines but a function: a signature one agent changed and the other's code calls. */
  calls?: {
    symbol: string;
    /** Whose change to the signature: the editing agent's or the holder's. */
    signatureOwner: string;
    oldSignature?: string;
    newSignature?: string;
    removed: boolean;
    /** Where the calls that do not fit are, "path:line". */
    sites: string[];
  };
}

/** An edit, as far as it can be worked out from what the agent sends. */
export interface ProposedEdit {
  path: string;
  /** The file before the edit (null: new file). */
  before: string | null;
  after: string;
}

export class ClaimService {
  /** Agents told once about an overlap with a holder's lines: agent → keys "holder|path|from-to". */
  private readonly told = new Map<string, Set<string>>();
  /** Who waits for whose lines, to tell them when the lines are free, and to find deadlocks. */
  private readonly waits = new Map<string, Overlap>();
  /** The task each waiting agent was on when it was stopped: it stays on it while it waits. */
  private readonly waitTasks = new Map<string, string>();
  private readonly baseCache = new Map<string, string | null>();
  private readonly ambiguityCache = new Map<string, boolean>();

  constructor(
    private readonly store: StateStore,
    private readonly ownership: OwnershipService,
    private readonly repoRoot: string,
    private readonly mode: () => ClaimMode,
  ) {}

  /**
   * Checks an edit against what other agents have changed. Returns the first
   * overlap, or undefined when the edit is free (or claims are off).
   */
  async check(agentId: string, edit: ProposedEdit): Promise<Overlap | undefined> {
    if (this.mode() === "off") return undefined;
    const me = this.store.getAgent(agentId);
    if (!me) return undefined;
    const rel = toPosix(edit.path);
    return (await this.checkLines(me, rel, edit)) ?? (await this.checkCalls(me, rel, edit));
  }

  private async checkLines(me: AgentState, rel: string, edit: ProposedEdit): Promise<Overlap | undefined> {
    const agentId = me.id;
    const mine = this.ownership.detailsFor(agentId);
    // A new file like one this agent deleted: the file is being moved (as git's rename detection sees it).
    const from = edit.before === null ? movedHere(mine, edit.after) : undefined;
    const paths = from ? [rel, from] : [rel];
    for (const p of paths) {
      const others = this.store.listAgents().filter((a) => a.id !== agentId && this.ownership.detailsFor(a.id).has(p));
      if (!others.length) continue;
      const myDetail = mine.get(p);
      // Moved here by both: compare with the version they both started from.
      const base = await this.baseText(me, p);
      if (base === undefined) continue;
      for (const other of others) {
        const theirs = this.ownership.detailsFor(other.id);
        const d = theirs.get(p)!;
        let b = base;
        if (p === rel && myDetail?.movedFrom && myDetail.movedFrom === d.movedFrom) {
          b = (await this.baseText(me, myDetail.movedFrom)) ?? null;
          if ((theirs.get(d.movedFrom)?.oldText ?? null) !== b) continue;
        } else if ((d.oldText ?? null) !== (base ?? null)) continue; // Only comparable when both started from the same version.
        const side: Side =
          p === from
            ? { before: base, text: null, movedTo: rel, movedText: edit.after }
            : { before: edit.before, text: edit.after, movedFrom: myDetail?.movedFrom };
        const hit = await fileCollides(b, side, sideOf(theirs, p));
        if (hit) return { holder: other.id, path: p, lines: hit, taskId: other.currentTaskId };
      }
    }
    return undefined;
  }

  /**
   * Whether the edit adds a signature-change conflict: the conflicts found
   * with the edit made, against those found without it.
   */
  private async checkCalls(me: AgentState, rel: string, edit: ProposedEdit): Promise<Overlap | undefined> {
    if (!languageFor(rel)) return undefined;
    const others = this.store.listAgents().filter((a) => a.id !== me.id && (this.store.getOwnership(a.id)?.files.length ?? 0) > 0);
    if (!others.length) return undefined;
    const base = await this.baseText(me, rel);
    if (base === undefined) return undefined;
    // As ownership does: files this large are tracked whole, not parsed.
    if ((base?.length ?? 0) > MAX_PARSE_BYTES || edit.after.length > MAX_PARSE_BYTES) return undefined;
    if (!this.callsMayMatter(me, rel, base, edit.after)) return undefined;
    const [oldParsed, newParsed] = await Promise.all([base === null ? null : parseSource(rel, base).catch(() => null), parseSource(rel, edit.after).catch(() => null)]);
    if (!newParsed || (base !== null && !oldParsed)) return undefined;
    const symbols = diffSymbols(oldParsed, newParsed);
    const status: FileChange["status"] = base === null ? "added" : "modified";
    const mine = this.ownership.detailsFor(me.id);
    const myOwn: AgentOwnership = this.store.getOwnership(me.id) ?? { agentId: me.id, files: [], snapshot: "", updatedAt: "" };
    const withEdit: AgentOwnership = { ...myOwn, files: [...myOwn.files.filter((f) => f.path !== rel), { path: rel, status, parsed: true, symbols, linesAdded: 0, linesRemoved: 0 }] };
    const detailsWithEdit = new Map(mine);
    const detail: FileDetail = {
      path: rel,
      status,
      oldText: base,
      newText: edit.after,
      oldParsed,
      newParsed,
      changedSymbols: new Set(symbols.filter((x) => x.change !== "removed").map((x) => x.name)),
    };
    detailsWithEdit.set(rel, detail);
    const othersOwn = others.map((a) => this.store.getOwnership(a.id)!);
    const found = async (own: AgentOwnership, details: Map<string, FileDetail>): Promise<Conflict[]> =>
      (
        await detectConflictsChecked(
          {
            agents: [me, ...others],
            ownership: [own, ...othersOwn],
            details: (id) => (id === me.id ? details : this.ownership.detailsFor(id)),
            textConflicts: new Map(),
          },
          this.repoRoot,
          me.worktree.baseCommit,
          this.ambiguityCache,
        )
      ).filter((c) => c.kind === "signature-change" && c.agents.includes(me.id));
    const before = new Set((await found(myOwn, mine)).map((c) => c.id));
    const added = (await found(withEdit, detailsWithEdit)).find((c) => !before.has(c.id));
    if (!added) return undefined;
    const holder = added.agents.find((id) => id !== me.id)!;
    const sites = (added.callSites ?? []).map((c) => `${c.path}:${c.line + 1}`);
    const firstSite = added.callSites?.find((c) => c.path === rel) ?? added.callSites?.[0];
    const line = firstSite ? firstSite.line + 1 : 1;
    return {
      holder,
      path: added.path ?? rel,
      lines: [line, line],
      taskId: this.store.getAgent(holder)?.currentTaskId,
      calls: {
        symbol: added.symbol ?? "?",
        signatureOwner: added.signature?.owner ?? holder,
        oldSignature: added.signature?.old,
        newSignature: added.signature?.new,
        removed: /removed `/.test(added.message),
        sites,
      },
    };
  }

  /** Signature changes each agent has been told about when it read a file: agent → keys. */
  private readonly readTold = new Map<string, Set<string>>();

  /**
   * Told before an edit is refused: when an agent reads a file that defines
   * or calls a function another agent is changing the signature of (or
   * removing), the new signature, so its new calls fit from the start.
   * Each change is told to each agent once. Undefined when there is nothing
   * new to tell (or claims are off). English: agents work in English.
   */
  async readNotice(agentId: string, filePath: string): Promise<string | undefined> {
    if (this.mode() === "off") return undefined;
    const me = this.store.getAgent(agentId);
    if (!me) return undefined;
    const abs = path.isAbsolute(filePath) ? filePath : path.join(me.worktree.path, filePath);
    const rel = toPosix(path.relative(me.worktree.path, abs));
    if (rel.startsWith("..") || !languageFor(rel)) return undefined;
    const text = await fsp.readFile(abs, "utf8").catch(() => undefined);
    const seen = this.readTold.get(agentId) ?? new Set<string>();
    const lines: string[] = [];
    for (const other of this.store.listAgents()) {
      if (other.id === agentId) continue;
      for (const f of this.store.getOwnership(other.id)?.files ?? []) {
        for (const s of f.symbols) {
          if ((s.kind !== "function" && s.kind !== "method") || !(s.signatureChanged || s.change === "removed")) continue;
          const short = (s.name.includes(".") ? s.name.slice(s.name.lastIndexOf(".") + 1) : s.name).replace(/~\d+$/, "");
          const esc = short.replace(/[$]/g, "\\$");
          const calls = text !== undefined && new RegExp(s.kind === "method" ? `\\.${esc}\\s*\\(` : `(^|[^\\w$.])${esc}\\s*\\(`, "m").test(text);
          if (f.path !== rel && !calls) continue;
          const key = `${other.id}|${f.path}|${s.name}|${s.change === "removed" ? "removed" : (s.newSignature ?? "")}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const what =
            s.change === "removed"
              ? `is removing \`${s.name}\` from ${f.path}; do not add new calls to it`
              : `is changing \`${s.name}\` in ${f.path} from \`${s.oldSignature ?? "?"}\` to \`${s.newSignature ?? "?"}\`; new calls you write should use the new signature`;
          lines.push(`- ${other.name} ${what}.`);
        }
      }
    }
    this.readTold.set(agentId, seen);
    if (!lines.length) return undefined;
    return [
      `Before you edit: ${rel} ${lines.length === 1 ? "touches a function" : "touches functions"} another agent is changing.`,
      ...lines,
      "Synapse stops calls that will not work once both changes are merged. Carry on with your task with this in mind.",
    ].join("\n");
  }

  /**
   * Whether a signature conflict can involve this edit at all, from the text
   * alone, so most edits are not parsed: the edited file must mention a
   * function another agent is changing or removing (or import its file), or
   * mention a function another agent's new code calls (or be the file a new
   * call imports by default). A conflict always needs one of these names in
   * the text, so this never drops one.
   */
  private callsMayMatter(me: AgentState, rel: string, before: string | null, after: string): boolean {
    const words = (t: string) => new Set(t.match(/[A-Za-z_$][\w$]*/g) ?? []);
    const inAfter = words(after);
    const inEither = before === null ? inAfter : new Set([...inAfter, ...words(before)]);
    const stemOf = (p: string) => {
      const parts = p.replace(/\\/g, "/").split(/[/.:]+/).filter(Boolean);
      const last = parts.pop() ?? "";
      const base = /^(ts|tsx|js|jsx|mjs|cjs|mts|cts|py|go|java|rs)$/.test(last) ? (parts.pop() ?? "") : last;
      return /^(index|__init__|mod)$/.test(base) ? (parts.pop() ?? base) : base;
    };
    const short = (n: string) => (n.includes(".") ? n.slice(n.lastIndexOf(".") + 1) : n).replace(/~\d+$/, "");
    const mine = stemOf(rel);
    for (const other of this.store.listAgents()) {
      if (other.id === me.id) continue;
      for (const f of this.store.getOwnership(other.id)?.files ?? []) {
        for (const s of f.symbols) {
          if ((s.kind !== "function" && s.kind !== "method") || !(s.signatureChanged || s.change === "removed")) continue;
          if (inAfter.has(short(s.name)) || inAfter.has(stemOf(f.path))) return true;
        }
      }
      for (const d of this.ownership.detailsFor(other.id).values()) {
        const parsed = d.newParsed;
        if (!parsed) continue;
        for (const call of parsed.calls) {
          const isNew = d.status === "added" || !(d.oldText ?? "").includes(call.text) || (call.inSymbol !== undefined && d.changedSymbols.has(call.inSymbol));
          if (isNew && inEither.has(call.callee)) return true;
        }
        for (const b of parsed.imports) if ((b.kind === "default" || b.kind === "namespace") && stemOf(b.source) === mine) return true;
      }
    }
    return false;
  }

  /**
   * What to do about an overlap: refuse the first time (the agent is told
   * why and can work elsewhere); when the agent comes back to the same
   * lines, the person decides. With mode "ask", the person always decides.
   */
  decide(agentId: string, o: Overlap): "refuse" | "ask" {
    if (this.mode() === "ask") return "ask";
    const key = o.calls ? `${o.holder}|${o.path}|fn:${o.calls.symbol}` : `${o.holder}|${o.path}|${o.lines[0]}-${o.lines[1]}`;
    const seen = this.told.get(agentId) ?? new Set<string>();
    if (seen.has(key)) return "ask";
    seen.add(key);
    this.told.set(agentId, seen);
    this.waits.set(agentId, o);
    const mine = this.store.getAgent(agentId)?.currentTaskId;
    if (mine) this.waitTasks.set(agentId, mine);
    else this.waitTasks.delete(agentId);
    // The refusal tells the new signature: no need to tell it again when the agent reads the file.
    if (o.calls && o.calls.signatureOwner === o.holder) {
      const read = this.readTold.get(agentId) ?? new Set<string>();
      read.add(`${o.holder}|${o.path}|${o.calls.symbol}|${o.calls.removed ? "removed" : (o.calls.newSignature ?? "")}`);
      this.readTold.set(agentId, read);
    }
    return "refuse";
  }

  /** Whether the agent is waiting for another agent's lines (or work) to be free. */
  isWaiting(agentId: string): boolean {
    return this.waits.has(agentId);
  }

  /** The task the agent was on when it was stopped, if any. */
  waitingTask(agentId: string): string | undefined {
    return this.waitTasks.get(agentId);
  }

  /**
   * The explanation an agent gets when its edit is refused (English: agents
   * work in English). It names the agent's own task, so the other agent's
   * task is not the only one in view (E2b: a refused agent took it up).
   */
  explain(o: Overlap, agentId?: string): string {
    const holder = this.store.getAgent(o.holder);
    const name = holder?.name ?? o.holder;
    const task = o.taskId ? this.store.getTask(o.taskId) : undefined;
    const mineId = agentId ? (this.waitTasks.get(agentId) ?? this.store.getAgent(agentId)?.currentTaskId) : undefined;
    const mine = mineId ? this.store.getTask(mineId) : undefined;
    const own = mine ? `Your own task has not changed: "${mine.title}".` : "Your own task has not changed.";
    const free = this.freeFiles(o.holder);
    if (o.calls) return this.explainCalls(o, name, task ? ` (for its own task "${task.title}")` : "", own);
    return [
      `Synapse stopped your edit to ${o.path}: ${name} is changing lines ${o.lines[0]}–${o.lines[1]} of that file${task ? ` for its own task "${task.title}"` : ""}, and the two changes would not merge.`,
      `${own} Leave those lines alone for now and do the parts of your task that are outside them.`,
      free.length ? `${name} is not changing: ${free.slice(0, 8).join(", ")}${free.length > 8 ? ", …" : ""}.` : "",
      "If nothing of your task is left to do outside them, end your turn and say you are waiting for them. Synapse tells you when they are free, and you then finish your task.",
    ]
      .filter(Boolean)
      .join("\n");
  }

  private explainCalls(o: Overlap, name: string, task: string, own: string): string {
    const c = o.calls!;
    const sig = (s?: string) => (s ? `\`${s}\`` : "?");
    const theirs = c.signatureOwner === o.holder;
    const what = c.removed ? `removes \`${c.symbol}\`` : `changes the signature of \`${c.symbol}\` from ${sig(c.oldSignature)} to ${sig(c.newSignature)}`;
    const where = c.sites.slice(0, 3).join(", ") + (c.sites.length > 3 ? ", …" : "");
    if (theirs) {
      return [
        `Synapse stopped your edit: ${name}${task} ${what} in ${o.path}, and your edit calls it in a way that will not work once both changes are merged (${where}).`,
        c.removed
          ? "Do not call it for now; work on other parts of your task first. Synapse tells you when that work is merged."
          : `Call it as the new signature ${sig(c.newSignature)} expects, or leave that call until ${name}'s work is merged; Synapse tells you when it is.`,
        `${own} If nothing of it is left to do until then, end your turn and say you are waiting; Synapse tells you when to go on, and you then finish your task.`,
      ].join("\n");
    }
    return [
      `Synapse stopped your edit to ${o.path}: it ${what}, and ${name}${task} has new code that calls it (${where}). The two changes would merge as text and still break.`,
      "Keep the old way of calling it working (for example, a new parameter with a default), or leave the signature alone for now. Synapse tells you when that work is merged.",
      `${own} If nothing of it is left to do until then, end your turn and say you are waiting; Synapse tells you when to go on, and you then finish your task.`,
    ].join("\n");
  }

  /** Waits for lines that are free again, to tell the waiting agents (called after ownership changes). */
  released(): { agentId: string; overlap: Overlap; taskId?: string }[] {
    const out: { agentId: string; overlap: Overlap; taskId?: string }[] = [];
    for (const [agentId, o] of this.waits) {
      if (o.calls) {
        // Free when the holder's work is merged, reset or discarded.
        if (!(this.store.getOwnership(o.holder)?.files.length ?? 0)) {
          this.waits.delete(agentId);
          this.told.get(agentId)?.forEach((k) => k.startsWith(`${o.holder}|`) && this.told.get(agentId)!.delete(k));
          out.push({ agentId, overlap: o, taskId: this.waitTasks.get(agentId) });
          this.waitTasks.delete(agentId);
        }
        continue;
      }
      const d = this.ownership.detailsFor(o.holder).get(o.path);
      const holder = this.store.getAgent(o.holder);
      const theirs = d && holder ? diffLines(d.oldText ?? "", d.newText ?? "") : [];
      if (!theirs || !touching([o.lines], oldRanges(theirs))) {
        this.waits.delete(agentId);
        this.told.get(agentId)?.forEach((k) => k.startsWith(`${o.holder}|${o.path}|`) && this.told.get(agentId)!.delete(k));
        out.push({ agentId, overlap: o, taskId: this.waitTasks.get(agentId) });
        this.waitTasks.delete(agentId);
      }
    }
    return out;
  }

  /** Agents waiting on each other in a cycle (each waits for lines the next one holds). */
  deadlock(): string[] | undefined {
    for (const start of this.waits.keys()) {
      const seen: string[] = [];
      let at: string | undefined = start;
      while (at && !seen.includes(at)) {
        seen.push(at);
        at = this.waits.get(at)?.holder;
      }
      if (at === start && seen.length > 1) return seen;
    }
    return undefined;
  }

  /** Forgets an agent (removed): it neither waits nor holds anything. */
  forget(agentId: string): void {
    this.readTold.delete(agentId);
    this.waits.delete(agentId);
    this.waitTasks.delete(agentId);
    this.told.delete(agentId);
  }

  /** Files the holder has not changed, among those the waiting agent's task names (or none). */
  private freeFiles(holder: string): string[] {
    const held = this.ownership.detailsFor(holder);
    return [...new Set(this.store.listAgents().flatMap((a) => [...this.ownership.detailsFor(a.id).keys()]))].filter((p) => !held.has(p));
  }

  /** The file at the agent's base commit (null: not there; undefined: unknown). */
  private async baseText(agent: AgentState, rel: string): Promise<string | null | undefined> {
    const d = this.ownership.detailsFor(agent.id).get(rel);
    if (d) return d.oldText;
    const key = `${agent.worktree.baseCommit}:${rel}`;
    if (!this.baseCache.has(key)) {
      try {
        this.baseCache.set(key, await showFile(this.repoRoot, agent.worktree.baseCommit, rel));
      } catch {
        return undefined;
      }
      if (this.baseCache.size > 500) this.baseCache.delete(this.baseCache.keys().next().value!);
    }
    return this.baseCache.get(key);
  }
}

/** A range of lines of the edited file's current version, in the base version. */
function mapToBase(s: number, e: number, beforeFromBase: Hunk[]): [number, number] {
  const a = toOld(Math.floor(s), beforeFromBase);
  const b = toOld(Math.ceil(e), beforeFromBase);
  // A point between lines stays a point.
  if (s === e && !Number.isInteger(s)) {
    const at = toOld(Math.floor(s), beforeFromBase)[1];
    return [at + 0.5, at + 0.5];
  }
  return [a[0], b[1]];
}

/**
 * The edit an agent asks permission for or makes: from ACP's diff content
 * (whole file, or a snippet to replace) or the tool's raw input
 * (old_string/new_string, or content). Undefined when it cannot be told.
 */
export async function proposedEdit(
  worktree: string,
  filePath: string | undefined,
  content: { type?: string; path?: string; oldText?: string | null; newText?: string }[] | undefined,
  raw: unknown,
): Promise<ProposedEdit | undefined> {
  const diffs = (content ?? []).filter((c) => c.type === "diff" && typeof c.newText === "string");
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const target = diffs[0]?.path ?? filePath ?? (typeof r.file_path === "string" ? r.file_path : typeof r.path === "string" ? r.path : undefined);
  if (!target) return undefined;
  const abs = path.isAbsolute(target) ? target : path.join(worktree, target);
  const rel = toPosix(path.relative(worktree, abs));
  if (rel.startsWith("..")) return undefined;
  let before: string | null = null;
  try {
    before = await fsp.readFile(abs, "utf8");
  } catch {
    before = null;
  }
  const text = (x: unknown): x is string => typeof x === "string";
  const everywhere = r.replace_all === true;
  // Several changes to one file (several diffs, a tool's `edits`) are made one after the other.
  type Step = { old: string; new: string; everywhere: boolean };
  let steps: Step[] = [];
  if (diffs.length) steps = diffs.filter((d) => !d.path || path.resolve(worktree, d.path) === path.resolve(abs)).map((d) => ({ old: d.oldText ?? "", new: d.newText!, everywhere }));
  else if (text(r.new_string)) steps = [{ old: text(r.old_string) ? r.old_string : "", new: r.new_string, everywhere }];
  else if (Array.isArray(r.edits)) {
    steps = (r.edits as Record<string, unknown>[]).filter((e) => text(e?.new_string)).map((e) => ({ old: text(e.old_string) ? e.old_string : "", new: e.new_string as string, everywhere: e.replace_all === true }));
  }
  // Agents give plain line ends, also for a file that has Windows ones (git's autocrlf).
  if (before?.includes("\r\n")) {
    const crlf = (t: string) => t.replace(/\r?\n/g, "\r\n");
    steps = steps.map((s) => ({ ...s, old: crlf(s.old), new: crlf(s.new) }));
  }
  const apply = (now: string | null, s: Step): string | undefined => {
    if (s.old === (now ?? "")) return s.new;
    if (!s.old || !now?.includes(s.old)) return undefined;
    // A function: in a string, `$&` and `$$` in the new code would be replaced too.
    return s.everywhere ? now.split(s.old).join(s.new) : now.replace(s.old, () => s.new);
  };
  let after: string | undefined;
  for (const s of steps) after = apply(after ?? before, s) ?? after;
  if (!steps.length && text(r.content)) after = r.content;
  if (after === undefined) return undefined;
  return { path: rel, before, after };
}

const toPosix = (p: string) => p.split(path.sep).join("/");

/**
 * Whether git's three-way merge of `theirs` with `after` has more conflicts
 * than its merge with `before` (the same file before the edit): the edit
 * adds a conflict. Text null is no file. Conflicts that were there before
 * (an overlap the person allowed) do not count again.
 */
/**
 * Whether an edit (the file `before` → `after`) collides with another
 * agent's version of the same file (`theirs`), both made from `base`. Cheap
 * first: only an edit whose lines overlap or touch theirs (in the base
 * version) can collide; then git's three-way merge decides, and only a
 * conflict the edit adds counts. A file too large to diff in memory goes
 * straight to git. Returns the other agent's lines it touches (base version,
 * 1-based), or undefined when the edit is free. The same function decides in
 * the app and in the replay (bench/conflict-replay).
 */
export async function editCollides(base: string | null, theirs: string | null, before: string | null, after: string): Promise<[number, number] | undefined> {
  const editHunks = diffLines(before ?? "", after);
  if (editHunks && !editHunks.length) return undefined;
  const theirHunks = diffLines(base ?? "", theirs ?? "");
  if (theirHunks && !theirHunks.length) return undefined;
  const beforeFromBase = diffLines(base ?? "", before ?? "");
  let hit: [number, number] | undefined;
  if (editHunks && theirHunks && beforeFromBase) {
    const editRanges = oldRanges(editHunks).map(([s, e]) => mapToBase(s, e, beforeFromBase));
    // Git can align ambiguous lines (blank lines, closing braces) a line or two
    // differently from this diff, so changes up to 3 lines apart go to git too;
    // git's merge, not this distance, decides (experiment E1).
    hit = touching(editRanges, oldRanges(theirHunks), 3);
    if (!hit) return undefined;
  }
  if (!(await addsConflict(base, theirs, before, after))) return undefined;
  // Too large to diff here: git found the conflict, the lines are not known.
  return hit ?? [1, Math.max(1, (base ?? "").split("\n").length)];
}

/** One agent's change to a file: its text now (null: deleted), or where it moved it. */
export interface Side {
  /** The file before this change (for an edit: before the edit; otherwise the base). */
  before?: string | null;
  text: string | null;
  /** Moved to this path, where its text is `movedText`. */
  movedTo?: string;
  movedText?: string | null;
  /** Moved here from this path. */
  movedFrom?: string;
}

/** The other agent's change to `rel`, from its ownership details, following a move. */
export function sideOf(details: Map<string, FileDetail>, rel: string): Side {
  const d = details.get(rel);
  if (!d) return { text: null };
  return { text: d.newText, movedTo: d.movedTo, movedText: d.movedTo ? (details.get(d.movedTo)?.newText ?? null) : undefined, movedFrom: d.movedFrom };
}

/** A file this agent deleted that `text` is at least half like: the file it is moving. */
export function movedHere(details: Map<string, FileDetail>, text: string): string | undefined {
  let best: { path: string; score: number } | undefined;
  for (const d of details.values()) {
    if (d.status !== "deleted" || d.movedTo || d.oldText === null) continue;
    const score = similarity(d.oldText, text);
    if (score >= 0.5 && (!best || score > best.score)) best = { path: d.path, score };
  }
  return best?.path;
}

/**
 * Whether my change to a file (`mine`) collides with another agent's change
 * to the same file (`theirs`), both made from `base`, following moves as
 * git's merge does: a change to a file the other agent moved goes to where
 * they moved it, and theirs comes along to where I moved it; a file one side
 * moved and the other deleted, or moved to two different places, is a
 * conflict. Returns the lines it touches (base version), as editCollides.
 */
export async function fileCollides(base: string | null, mine: Side, theirs: Side): Promise<[number, number] | undefined> {
  const whole = (): [number, number] => [1, Math.max(1, (base ?? "").split("\n").length)];
  const before = mine.before === undefined ? base : mine.before;
  const collides = async (their: string | null, after: string | null) =>
    after === null ? ((await addsConflict(base, their, before, null)) ? whole() : undefined) : editCollides(base, their, before, after);
  // Both moved the same file here: decided where it was.
  if (mine.movedFrom && mine.movedFrom === theirs.movedFrom) return undefined;
  if (theirs.movedTo) {
    if (mine.movedTo) return mine.movedTo === theirs.movedTo ? collides(theirs.movedText ?? null, mine.movedText ?? null) : whole();
    if (mine.text === null) return whole();
    return collides(theirs.movedText ?? null, mine.text);
  }
  if (mine.movedTo) return theirs.text === null ? whole() : collides(theirs.text, mine.movedText ?? null);
  return collides(theirs.text, mine.text);
}

export async function addsConflict(base: string | null, theirs: string | null, before: string | null, after: string | null): Promise<boolean> {
  const n = await conflicts(base, theirs, after);
  if (n === 0) return false;
  return n > (await conflicts(base, theirs, before));
}

/** Conflicts git's three-way merge finds between two versions of a file made from `base` (text null: no file). */
export async function conflicts(base: string | null, ours: string | null, theirs: string | null): Promise<number> {
  // Line endings as git stores them: a worktree checked out with CRLF (Windows) is not a change of every line.
  [base, ours, theirs] = [base, ours, theirs].map((t) => t?.replace(/\r\n/g, "\n") ?? null);
  if (ours === theirs || ours === base) return 0;
  if (theirs === base) return 0;
  // A file one side deleted and the other changed, or one git does not merge line by line.
  if (ours === null || theirs === null) return 1;
  if ([base, ours, theirs].some((t) => t?.includes("\0"))) return 1;
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "synapse-merge-"));
  try {
    const files = ["ours", "base", "theirs"].map((f) => path.join(dir, f));
    await Promise.all([fsp.writeFile(files[0], ours), fsp.writeFile(files[1], base ?? ""), fsp.writeFile(files[2], theirs)]);
    // Exit code: the number of conflicts (negative on error).
    const r = await runGit(dir, ["merge-file", "-q", "-p", ...files]);
    return r.code === null || r.code < 0 || r.code > 127 ? 1 : r.code;
  } catch {
    return 1;
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
