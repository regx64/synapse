import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentState } from "@synapse/protocol";
import { runGit, showFile } from "./git.js";
import { diffLines, oldRanges, toOld, touching, type Hunk } from "./linediff.js";
import type { OwnershipService } from "./ownership.js";
import type { StateStore } from "./store.js";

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
 */

export type ClaimMode = "refuse" | "ask" | "off";

export interface Overlap {
  holder: string;
  path: string;
  /** The holder's changed lines the edit touches, in the base version (1-based, inclusive). */
  lines: [number, number];
  /** The holder's task, when it has one. */
  taskId?: string;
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
  private readonly baseCache = new Map<string, string | null>();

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
    const others = this.store.listAgents().filter((a) => a.id !== agentId && this.ownership.detailsFor(a.id).has(rel));
    if (!others.length) return undefined;
    const base = await this.baseText(me, rel);
    if (base === undefined) return undefined;
    const editHunks = diffLines(edit.before ?? "", edit.after);
    if (!editHunks?.length) return undefined;
    // The edit's lines, in the base version: through what this agent already changed.
    const mine = this.ownership.detailsFor(agentId).get(rel);
    const beforeFromBase = mine && mine.newText !== null ? diffLines(base ?? "", edit.before ?? "") : diffLines(base ?? "", edit.before ?? base ?? "");
    if (!beforeFromBase) return undefined;
    const editRanges = oldRanges(editHunks).map(([s, e]) => mapToBase(s, e, beforeFromBase));
    for (const other of others) {
      const d = this.ownership.detailsFor(other.id).get(rel)!;
      // Only comparable when both started from the same version of the file.
      if ((d.oldText ?? null) !== (base ?? null)) continue;
      const theirs = diffLines(d.oldText ?? "", d.newText ?? "");
      if (!theirs?.length) continue;
      const hit = touching(editRanges, oldRanges(theirs));
      if (!hit) continue;
      // Touching lines often merge all the same (the same change on both sides, a line added next to a changed one).
      if (await addsConflict(base, d.newText, edit.before, edit.after)) return { holder: other.id, path: rel, lines: hit, taskId: other.currentTaskId };
    }
    return undefined;
  }

  /**
   * What to do about an overlap: refuse the first time (the agent is told
   * why and can work elsewhere); when the agent comes back to the same
   * lines, the person decides. With mode "ask", the person always decides.
   */
  decide(agentId: string, o: Overlap): "refuse" | "ask" {
    if (this.mode() === "ask") return "ask";
    const key = `${o.holder}|${o.path}|${o.lines[0]}-${o.lines[1]}`;
    const seen = this.told.get(agentId) ?? new Set<string>();
    if (seen.has(key)) return "ask";
    seen.add(key);
    this.told.set(agentId, seen);
    this.waits.set(agentId, o);
    return "refuse";
  }

  /** The explanation an agent gets when its edit is refused (English: agents work in English). */
  explain(o: Overlap): string {
    const holder = this.store.getAgent(o.holder);
    const name = holder?.name ?? o.holder;
    const task = o.taskId ? this.store.getTask(o.taskId) : undefined;
    const free = this.freeFiles(o.holder);
    return [
      `Synapse stopped your edit to ${o.path}: ${name} is changing lines ${o.lines[0]}–${o.lines[1]} of that file${task ? ` (task ${task.id} "${task.title}")` : ""}, and the two changes would not merge.`,
      "Leave those lines alone for now: work on other parts of your task first. Synapse tells you when the lines are free.",
      free.length ? `${name} is not changing: ${free.slice(0, 8).join(", ")}${free.length > 8 ? ", …" : ""}.` : "",
      "If your task cannot be done without those lines, say so and stop; the person decides.",
    ]
      .filter(Boolean)
      .join("\n");
  }

  /** Waits for lines that are free again, to tell the waiting agents (called after ownership changes). */
  released(): { agentId: string; overlap: Overlap }[] {
    const out: { agentId: string; overlap: Overlap }[] = [];
    for (const [agentId, o] of this.waits) {
      const d = this.ownership.detailsFor(o.holder).get(o.path);
      const holder = this.store.getAgent(o.holder);
      const theirs = d && holder ? diffLines(d.oldText ?? "", d.newText ?? "") : [];
      if (!theirs || !touching([o.lines], oldRanges(theirs))) {
        this.waits.delete(agentId);
        this.told.get(agentId)?.forEach((k) => k.startsWith(`${o.holder}|${o.path}|`) && this.told.get(agentId)!.delete(k));
        out.push({ agentId, overlap: o });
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
    this.waits.delete(agentId);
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
  const diff = content?.find((c) => c.type === "diff" && typeof c.newText === "string");
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const target = diff?.path ?? filePath ?? (typeof r.file_path === "string" ? r.file_path : typeof r.path === "string" ? r.path : undefined);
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
  const replace = (oldText: string, newText: string): string | undefined => {
    if (before === null) return oldText ? undefined : newText;
    if (oldText === before) return newText;
    if (oldText && before.includes(oldText)) return before.replace(oldText, newText);
    return undefined;
  };
  let after: string | undefined;
  if (diff) after = diff.oldText == null || diff.oldText === "" ? (before === null || before === "" ? diff.newText! : replace(diff.oldText ?? "", diff.newText!)) : replace(diff.oldText, diff.newText!);
  else if (typeof r.new_string === "string") after = replace(typeof r.old_string === "string" ? r.old_string : "", r.new_string);
  else if (typeof r.content === "string") after = r.content;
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
