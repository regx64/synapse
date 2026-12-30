import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { AgentOwnership, FileChange, FileMarker, OwnedSymbol } from "@synapse/protocol";
import { diffFiles, git, readBlobs, snapshotWorktree } from "./git.js";
import type { StateStore } from "./store.js";
import { similarity } from "./linediff.js";
import { parseSource, type ParsedFile } from "./symbols.js";
import { KeyedSerializer, isInside, nowIso, realpathLoose, toPosix } from "./util.js";

/** Larger files are tracked as whole files: not parsed, and not given to the signature check. */
export const MAX_PARSE_BYTES = 1024 * 1024;
/** Characters findMoves compares at most in one analysis. */
const MOVE_COMPARE_BUDGET = 32 * 1024 * 1024;
/** Above this many changed paths, a refresh goes through the whole worktree. */
const MAX_TOUCHED = 200;
/** A teammate's snapshot: at most this much content is read, and this many files analyzed. */
const PEER_MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const PEER_MAX_FILES = 2000;

export interface FileDetail {
  path: string;
  /** Blob ids of the base and worktree versions (absent when added or deleted). */
  oldOid?: string;
  newOid?: string;
  status: FileChange["status"];
  oldText: string | null;
  newText: string | null;
  oldParsed: ParsedFile | null;
  newParsed: ParsedFile | null;
  /** Names of symbols this agent added or modified in this file. */
  changedSymbols: Set<string>;
  /** Deleted here and added at this path: the file was moved (findMoves). */
  movedTo?: string;
  /** Added here, moved from this path. */
  movedFrom?: string;
}

/**
 * Files moved: a deleted file and an added one with the same content, or at
 * least half alike (as git's rename detection), paired best match first.
 * Marks the details in place.
 */
export function findMoves(details: Map<string, FileDetail>): void {
  for (const d of details.values()) d.movedTo = d.movedFrom = undefined;
  const gone = [...details.values()].filter((d) => d.status === "deleted");
  const added = [...details.values()].filter((d) => d.status === "added");
  if (!gone.length || !added.length) return;
  const pairs: { from: FileDetail; to: FileDetail; score: number }[] = [];
  const lines = new Map<FileDetail, number>();
  const lineCount = (d: FileDetail, t: string) => {
    let n = lines.get(d);
    if (n === undefined) lines.set(d, (n = t.split("\n").length));
    return n;
  };
  // Comparing texts is the costly part, and a teammate's snapshot decides how
  // many there are: a budget of characters compared keeps it bounded.
  let budget = MOVE_COMPARE_BUDGET;
  for (const from of gone) {
    for (const to of added) {
      let score = 0;
      if (from.oldOid && from.oldOid === to.newOid) score = 2;
      else if (from.oldText !== null && to.newText !== null && gone.length * added.length <= 400) {
        const a = lineCount(from, from.oldText);
        const b = lineCount(to, to.newText);
        // Kept lines are at most the shorter file's: under half, never a move.
        const cost = from.oldText.length + to.newText.length;
        if (Math.min(a, b) * 2 >= Math.max(a, b) && cost <= budget) {
          budget -= cost;
          score = similarity(from.oldText, to.newText);
        }
      }
      // Same name in another folder first, as git does.
      if (score >= 0.5) pairs.push({ from, to, score: score + (path.posix.basename(from.path) === path.posix.basename(to.path) ? 0.01 : 0) });
    }
  }
  pairs.sort((a, b) => b.score - a.score);
  for (const { from, to } of pairs) {
    if (from.movedTo || to.movedFrom) continue;
    from.movedTo = to.path;
    to.movedFrom = from.path;
  }
}

/**
 * Tracks what each agent is changing, down to the symbol, by diffing a
 * snapshot of the agent's worktree against the commit it started from.
 */
export class OwnershipService {
  private readonly details = new Map<string, Map<string, FileDetail>>();
  private readonly serializer = new KeyedSerializer();

  constructor(
    private readonly store: StateStore,
    private readonly repoRoot: string,
    private readonly log: (msg: string) => void = () => {},
  ) {}

  detailsFor(agentId: string): Map<string, FileDetail> {
    return this.details.get(agentId) ?? new Map();
  }

  forget(agentId: string): void {
    this.details.delete(agentId);
    this.baseOf.delete(agentId);
    this.touched.delete(agentId);
  }

  /** Per agent, the paths that changed since its last refresh; undefined: any may have. */
  private readonly touched = new Map<string, Set<string> | undefined>();

  /**
   * Notes what the next refreshTouched has to look at: `paths`, relative to the
   * agent's worktree, or without them everything.
   */
  touch(agentId: string, paths?: string[]): void {
    const known = this.touched.has(agentId) ? this.touched.get(agentId) : new Set<string>();
    if (known && paths) for (const p of paths) known.add(p);
    // Many paths take longer one by one, and these files decide about others.
    const all = !paths || !known || known.size > MAX_TOUCHED || paths.some((p) => /(^|\/)\.git(ignore|attributes)$/.test(p));
    this.touched.set(agentId, all ? undefined : known);
  }

  /** Base commit the details were computed against (the agent's worktree can be reset onto a new base). */
  private readonly baseOf = new Map<string, string>();
  private readonly indexFiles = new Map<string, string>();

  /** A private, persistent index per worktree for snapshots, inside its git directory. */
  private async indexFileFor(worktree: string): Promise<string> {
    let f = this.indexFiles.get(worktree);
    if (!f) {
      f = path.join(await git(worktree, ["rev-parse", "--absolute-git-dir"]), "synapse-snapshot-index");
      this.indexFiles.set(worktree, f);
    }
    return f;
  }

  /** Brings the agent's ownership up to date with all of its worktree. */
  refresh(agentId: string): Promise<AgentOwnership | undefined> {
    this.touch(agentId);
    return this.refreshTouched(agentId);
  }

  /** The same, looking only at what was touched since the last refresh. Quicker in a large repository. */
  async refreshTouched(agentId: string): Promise<AgentOwnership | undefined> {
    await this.serializer.run(agentId, () => this.refreshNow(agentId));
    return this.store.getOwnership(agentId);
  }

  private async refreshNow(agentId: string): Promise<void> {
    const agent = this.store.getAgent(agentId);
    if (!agent) return;
    const wt = agent.worktree;
    try {
      await fs.access(wt.path);
    } catch {
      return;
    }
    const touched = this.touched.get(agentId);
    this.touched.delete(agentId);
    // The first look at a worktree in this process is at everything.
    const paths = touched?.size && this.details.has(agentId) ? [...touched] : undefined;
    const snapshot = await snapshotWorktree(wt.path, `Work of ${agent.name} (snapshot by Synapse)`, await this.indexFileFor(wt.path), paths).catch((err: unknown) => {
      this.touch(agentId);
      throw err;
    });
    // Snapshots are deterministic: the same commit means nothing changed since the last refresh.
    const previous = this.store.getOwnership(agentId);
    if (previous?.snapshot === snapshot && this.details.has(agentId) && this.baseOf.get(agentId) === wt.baseCommit) return;
    const prevDetails = this.baseOf.get(agentId) === wt.baseCommit ? this.details.get(agentId) : undefined;
    const [{ files, details }] = await Promise.all([
      analyzeSnapshot(wt.path, wt.baseCommit, snapshot, prevDetails && previous ? { details: prevDetails, files: previous.files } : undefined),
      // Keep the snapshot reachable so git gc does not collect it.
      git(this.repoRoot, ["update-ref", `refs/synapse/snapshots/${agentId}`, snapshot]),
    ]);

    this.details.set(agentId, details);
    this.baseOf.set(agentId, wt.baseCommit);
    // The agent may have been removed while we were computing.
    if (!this.store.getAgent(agentId)) return;
    this.store.setOwnership({ agentId, files, snapshot, updatedAt: nowIso() });
  }

  /**
   * Markers for a file the person has open: which agents are changing which
   * symbols in it. `filePath` may be absolute (main checkout or an agent
   * worktree) or repo-relative.
   */
  async markersFor(filePath: string, content?: string): Promise<FileMarker[]> {
    const { rel, viewerAgent } = this.resolveViewPath(filePath);
    if (!rel) return [];
    let text = content;
    if (text === undefined) {
      const abs = viewerAgent ? path.join(this.store.getAgent(viewerAgent)!.worktree.path, rel) : path.join(this.repoRoot, rel);
      text = await fs.readFile(abs, "utf8").catch(() => undefined);
    }
    const viewed = text !== undefined ? await parseSafe(rel, text) : null;
    const markers: FileMarker[] = [];
    for (const own of this.store.allOwnership()) {
      if (own.agentId === viewerAgent) continue;
      const agent = this.store.getAgent(own.agentId);
      if (!agent) continue;
      const file = own.files.find((f) => f.path === rel);
      if (!file) continue;
      const base = { agentId: agent.id, agentName: agent.name, color: agent.color };
      if (!file.parsed || file.symbols.length === 0) {
        markers.push({ ...base, symbol: "(file)", kind: "module", change: file.status === "added" ? "added" : file.status === "deleted" ? "removed" : "modified", signatureChanged: false });
        continue;
      }
      for (const sym of file.symbols) {
        const match = viewed?.symbols.find((s) => s.name === sym.name);
        markers.push({ ...base, symbol: sym.name, kind: sym.kind, change: sym.change, signatureChanged: sym.signatureChanged, range: match?.range });
      }
    }
    return markers;
  }

  private resolveViewPath(filePath: string): { rel?: string; viewerAgent?: string } {
    if (!path.isAbsolute(filePath)) return { rel: toPosix(path.normalize(filePath)) };
    // Compare canonical paths: symlinks, and 8.3 short names on Windows, would otherwise give a wrong relative path.
    const real = realpathLoose(filePath);
    for (const agent of this.store.listAgents()) {
      const wt = realpathLoose(agent.worktree.path);
      if (isInside(wt, real)) {
        return { rel: toPosix(path.relative(wt, real)), viewerAgent: agent.id };
      }
    }
    const root = realpathLoose(this.repoRoot);
    if (isInside(root, real)) {
      const rel = toPosix(path.relative(root, real));
      if (rel.startsWith(".synapse/")) return {};
      return { rel };
    }
    return {};
  }
}

/** Symbol-level difference between two versions of a file. */
/**
 * What changed between `base` and `snapshot`, down to the symbol. `cwd` is any
 * directory of the repository (an agent's worktree, or the main checkout for
 * a teammate's fetched snapshot). With `previous`, files whose before and
 * after blobs did not change keep their analysis.
 */
export async function analyzeSnapshot(
  cwd: string,
  base: string,
  snapshot: string,
  previous?: { details: Map<string, FileDetail>; files: FileChange[] },
  opts: { peer?: boolean } = {},
): Promise<{ files: FileChange[]; details: Map<string, FileDetail> }> {
  const allEntries = await diffFiles(cwd, base, snapshot);
  // A teammate's snapshot is not ours: how much of it is read is bounded.
  const entries = opts.peer ? allEntries.slice(0, PEER_MAX_FILES) : allEntries;
  const files: FileChange[] = [];
  const details = new Map<string, FileDetail>();
  const prevFiles = new Map((previous?.files ?? []).map((f) => [f.path, f]));
  const reusable = (e: (typeof entries)[number]) => {
    const d = previous?.details.get(e.path);
    return d && d.oldOid === e.oldOid && d.newOid === e.newOid && prevFiles.has(e.path) ? d : undefined;
  };
  // All other contents in one git call (cached by blob id across refreshes).
  // Blobs over MAX_PARSE_BYTES are never read: they would not be parsed anyway.
  const blobs = await readBlobs(
    cwd,
    entries.filter((e) => !reusable(e)).flatMap((e) => [e.oldOid, e.newOid]).filter((o): o is string => !!o),
    { maxBlobBytes: MAX_PARSE_BYTES, maxTotalBytes: opts.peer ? PEER_MAX_TOTAL_BYTES : undefined },
  );
  const text = (oid?: string) => {
    const t = oid ? blobs.get(oid) : undefined;
    return t === undefined || t.length > MAX_PARSE_BYTES || t.includes("\u0000") ? null : t;
  };

  for (const entry of entries) {
    const same = reusable(entry);
    if (same) {
      files.push({ ...prevFiles.get(entry.path)!, status: entry.status, linesAdded: entry.added, linesRemoved: entry.removed });
      details.set(entry.path, same);
      continue;
    }
    const oldText = text(entry.oldOid);
    const newText = text(entry.newOid);
    const oldParsed = oldText !== null ? await parseSafe(entry.path, oldText) : null;
    const newParsed = newText !== null ? await parseSafe(entry.path, newText) : null;
    const parsed = (oldText === null || oldParsed !== null) && (newText === null || newParsed !== null);
    const symbols = parsed ? diffSymbols(oldParsed, newParsed) : [];
    files.push({ path: entry.path, status: entry.status, parsed, symbols, linesAdded: entry.added, linesRemoved: entry.removed });
    details.set(entry.path, {
      path: entry.path,
      status: entry.status,
      oldOid: entry.oldOid,
      newOid: entry.newOid,
      oldText,
      newText,
      oldParsed,
      newParsed,
      changedSymbols: new Set(symbols.filter((s) => s.change !== "removed").map((s) => s.name)),
    });
  }
  findMoves(details);
  return { files, details };
}

export function diffSymbols(oldFile: ParsedFile | null, newFile: ParsedFile | null): OwnedSymbol[] {
  const oldMap = new Map((oldFile?.symbols ?? []).map((s) => [s.name, s]));
  const newMap = new Map((newFile?.symbols ?? []).map((s) => [s.name, s]));
  const out: OwnedSymbol[] = [];
  for (const [name, n] of newMap) {
    const o = oldMap.get(name);
    if (!o) {
      out.push({ name, kind: n.kind, change: "added", signatureChanged: false, newSignature: n.signature, range: n.range });
    } else if (o.textHash !== n.textHash || o.signature !== n.signature) {
      const signatureChanged = (o.signature ?? "") !== (n.signature ?? "") && isCallable(n.kind);
      out.push({
        name,
        kind: n.kind,
        change: "modified",
        signatureChanged,
        oldSignature: o.signature,
        newSignature: n.signature,
        range: n.range,
      });
    }
  }
  for (const [name, o] of oldMap) {
    if (!newMap.has(name)) out.push({ name, kind: o.kind, change: "removed", signatureChanged: false, oldSignature: o.signature });
  }
  return out;
}

export const isCallable = (kind: string) => kind === "function" || kind === "method" || kind === "class";

async function parseSafe(filePath: string, text: string): Promise<ParsedFile | null> {
  if (text.length > MAX_PARSE_BYTES) return null;
  try {
    return await parseSource(filePath, text);
  } catch {
    return null;
  }
}
