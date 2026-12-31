import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { randomBytes } from "node:crypto";

export class GitError extends Error {
  constructor(
    message: string,
    public readonly args: string[],
    public readonly code: number | null,
    public readonly stderr: string,
  ) {
    super(message);
    this.name = "GitError";
  }
}

export interface GitResult {
  stdout: string;
  stderr: string;
  code: number | null;
}

export interface GitOptions {
  env?: Record<string, string>;
  input?: string;
}

/** Identity used for commits Synapse makes itself (snapshots, integration merges). */
export const SYNAPSE_IDENTITY: Record<string, string> = {
  GIT_AUTHOR_NAME: "Synapse",
  GIT_AUTHOR_EMAIL: "synapse@localhost",
  GIT_COMMITTER_NAME: "Synapse",
  GIT_COMMITTER_EMAIL: "synapse@localhost",
};

export function runGit(cwd: string, args: string[], opts: GitOptions = {}): Promise<GitResult> {
  return runGitRaw(cwd, args, opts).then((r) => ({ stdout: r.stdout.toString("utf8"), stderr: r.stderr, code: r.code }));
}

function spawnGit(cwd: string, args: string[], env?: Record<string, string>) {
  return spawn("git", args, {
    cwd,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", ...env },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
}

/** Like runGit, with stdout as bytes (for output that mixes byte counts and content). */
function runGitRaw(cwd: string, args: string[], opts: GitOptions = {}): Promise<{ stdout: Buffer; stderr: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawnGit(cwd, args, opts.env);
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.on("data", (d: Buffer) => err.push(d));
    child.stdin.on("error", () => {}); // git ended before it read all of its input: its exit code tells
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString("utf8"), code });
    });
    if (opts.input !== undefined) child.stdin.end(opts.input);
    else child.stdin.end();
  });
}

/**
 * `git diff` as a patch in one fixed form, whatever the person's own diff
 * settings are (no prefixes, other prefixes, an external tool), and with
 * names such as "한글.txt" as they are, not as "\355\225…".
 */
export const PATCH_FORMAT = ["-c", "core.quotePath=false", "diff", "--no-color", "--no-renames", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/"];

/** Runs git and returns trimmed stdout; throws GitError on a non-zero exit. */
export async function git(cwd: string, args: string[], opts: GitOptions = {}): Promise<string> {
  const r = await runGit(cwd, args, opts);
  if (r.code !== 0) {
    throw new GitError(`git ${args.join(" ")} failed (${r.code}): ${r.stderr.trim() || r.stdout.trim()}`, args, r.code, r.stderr);
  }
  return r.stdout.replace(/\s+$/, "");
}

export async function revParse(cwd: string, ref: string): Promise<string> {
  return git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
}

export async function tryRevParse(cwd: string, ref: string): Promise<string | undefined> {
  const r = await runGit(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return r.code === 0 ? r.stdout.trim() : undefined;
}

export async function repoRootOf(dir: string): Promise<string> {
  return git(dir, ["rev-parse", "--show-toplevel"]);
}

export async function currentBranch(cwd: string): Promise<string | undefined> {
  const r = await runGit(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  return r.code === 0 ? r.stdout.trim() : undefined;
}

/** Contents of `path` at `rev`, or null when the path does not exist there. */
export async function showFile(cwd: string, rev: string, filePath: string): Promise<string | null> {
  const r = await runGit(cwd, ["show", `${rev}:${filePath}`]);
  return r.code === 0 ? r.stdout : null;
}

export async function readBlob(cwd: string, oid: string): Promise<string> {
  const text = (await readBlobs(cwd, [oid])).get(oid);
  if (text === undefined) throw new GitError(`git cat-file: blob ${oid} not found`, ["cat-file"], 1, "");
  return text;
}

// Blobs are content-addressed and never change, so their text can be cached by id.
const BLOB_CACHE_BYTES = 64 * 1024 * 1024;
const blobCache = new Map<string, string>();
let blobCacheBytes = 0;

function cacheBlob(oid: string, text: string): void {
  if (text.length > BLOB_CACHE_BYTES / 16) return;
  blobCache.set(oid, text);
  blobCacheBytes += text.length;
  for (const [k, v] of blobCache) {
    if (blobCacheBytes <= BLOB_CACHE_BYTES) break;
    blobCache.delete(k);
    blobCacheBytes -= v.length;
  }
}

export interface BlobLimits {
  maxBlobBytes?: number;
  maxTotalBytes?: number;
}

/**
 * Reads many blobs with one `git cat-file`. Missing blobs, and those past the
 * limits, are left out of the result. Cached by blob id.
 */
export async function readBlobs(cwd: string, oids: string[], limits: BlobLimits = {}): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const missing: string[] = [];
  for (const oid of new Set(oids)) {
    const hit = blobCache.get(oid);
    if (hit === undefined) missing.push(oid);
    else {
      blobCache.delete(oid); // keep recently used blobs last
      blobCache.set(oid, hit);
      out.set(oid, hit);
    }
  }
  if (!missing.length) return out;
  // Each answer: "<oid> <type> <size>\n<size bytes>\n", or "<oid> missing\n".
  let at = 0;
  const buf = await catFile(cwd, missing, limits);
  while (at < buf.length) {
    const nl = buf.indexOf(10, at);
    if (nl < 0) break;
    const [oid, type, size] = buf.subarray(at, nl).toString("utf8").split(" ");
    at = nl + 1;
    if (type === "missing" || size === undefined) continue;
    const n = Number(size);
    const text = buf.subarray(at, at + n).toString("utf8");
    at += n + 1;
    if (type === "blob" && oid) {
      out.set(oid, text);
      cacheBlob(oid, text);
    }
  }
  return out;
}

/**
 * What `git cat-file --batch-command` answers for the contents of `oids`. It
 * is asked for their sizes first, so a blob past the limits is never loaded.
 */
function catFile(cwd: string, oids: string[], limits: BlobLimits): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const args = ["cat-file", "--batch-command", "--buffer"];
    const child = spawnGit(cwd, args);
    let out: Buffer[] = [];
    const err: Buffer[] = [];
    let sizesLeft = oids.length;
    child.stdout.on("data", (d: Buffer) => {
      out.push(d);
      if (sizesLeft <= 0) return;
      for (const byte of d) if (byte === 10) sizesLeft--;
      if (sizesLeft > 0) return;
      const wanted = withinLimits(Buffer.concat(out).toString("utf8"), limits);
      out = [];
      child.stdin.end(wanted.map((oid) => `contents ${oid}\n`).join(""));
    });
    child.stderr.on("data", (d: Buffer) => err.push(d));
    child.stdin.on("error", () => {}); // git ended early: its exit code tells
    child.on("error", reject);
    child.on("close", (code) => {
      const stderr = Buffer.concat(err).toString("utf8");
      if (code === 0) resolve(Buffer.concat(out));
      else reject(new GitError(`git cat-file failed (${code}): ${stderr.trim()}`, args, code, stderr));
    });
    child.stdin.write(oids.map((oid) => `info ${oid}\n`).join("") + "flush\n");
  });
}

/**
 * The blobs worth reading, from lines of `<oid> <type> <size>`: none over
 * `maxBlobBytes`, and no more than `maxTotalBytes` in all. Used for contents
 * that are not ours, such as a teammate's snapshot.
 */
function withinLimits(sizes: string, limits: BlobLimits): string[] {
  const keep: string[] = [];
  let total = 0;
  for (const line of sizes.split("\n")) {
    const [oid, type, size] = line.split(" ");
    const n = Number(size);
    if (!oid || type !== "blob" || !Number.isFinite(n)) continue;
    if (limits.maxBlobBytes !== undefined && n > limits.maxBlobBytes) continue;
    if (limits.maxTotalBytes !== undefined && total + n > limits.maxTotalBytes) continue;
    total += n;
    keep.push(oid);
  }
  return keep;
}

/**
 * No checksum over a snapshot's private index: it is rebuilt when git cannot
 * read it, and in a repository of 100,000 files the checksum is about a quarter
 * of a snapshot's time. Git before 2.40 ignores the setting.
 */
const PRIVATE_INDEX = ["-c", "index.skipHash=true"];

/**
 * Writes a commit that captures the worktree at `cwd`, including uncommitted
 * and untracked (but not ignored) files, without touching the worktree, its
 * index, or any branch. Returns HEAD itself when nothing changed.
 *
 * With `indexFile`, that private index is kept between calls (it is rebuilt
 * only when HEAD moves), so git re-hashes only files whose stat data changed
 * instead of every file in the worktree. Calls for one index must not overlap.
 *
 * With `touched` as well, only those paths (relative to `cwd`, files or
 * folders) are looked at. It must name all that changed since the last call
 * for this index; anything else shows up in the next call without it.
 */
export async function snapshotWorktree(cwd: string, message: string, indexFile?: string, touched?: string[]): Promise<string> {
  // HEAD, its tree and its commit time in one call.
  const [head, headTree, time] = (await git(cwd, ["log", "-1", "--format=%H%n%T%n%ct", "HEAD"])).split("\n");
  if (!head || !headTree || !time) throw new GitError("git log -1 HEAD gave no commit", ["log"], 1, "");
  const temporary = !indexFile;
  const index = indexFile ?? path.join(os.tmpdir(), `synapse-index-${process.pid}-${randomBytes(4).toString("hex")}`);
  const env = { GIT_INDEX_FILE: index, ...SYNAPSE_IDENTITY };
  const headMark = `${index}.head`;
  try {
    const builtFrom = temporary ? undefined : await fs.readFile(headMark, "utf8").catch(() => undefined);
    const rebuild = builtFrom !== head;
    if (rebuild) {
      await git(cwd, [...PRIVATE_INDEX, "read-tree", head], { env });
      if (!temporary) await fs.writeFile(headMark, head);
    }
    if (rebuild || !touched || !(await addTouched(cwd, touched, env))) await git(cwd, [...PRIVATE_INDEX, "add", "-A", "--", "."], { env });
    const tree = await git(cwd, [...PRIVATE_INDEX, "write-tree"], { env });
    if (tree === headTree) return head;
    // Deterministic: the same tree on the same parent always gives the same commit,
    // so "did this agent change anything since?" is a plain comparison.
    const date = `${time} +0000`;
    return await git(cwd, ["commit-tree", tree, "-p", head, "-m", message], { env: { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
  } catch (err) {
    // A broken private index must not wedge future snapshots.
    if (!temporary) await fs.rm(headMark, { force: true });
    throw err;
  } finally {
    if (temporary) await fs.rm(index, { force: true });
  }
}

/**
 * Brings `touched` up to date in the index of `env`. False when git did not
 * take them all: the caller then goes through the whole worktree.
 */
async function addTouched(cwd: string, touched: string[], env: Record<string, string>): Promise<boolean> {
  const there: string[] = [];
  const gone: string[] = [];
  for (const p of touched) {
    try {
      await fs.lstat(path.join(cwd, p));
      there.push(p);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") return false;
      gone.push(p);
    }
  }
  // The paths are names, not patterns (`[id].ts`), and come over stdin: a command line has a length limit.
  const run = (args: string[], paths: string[]) =>
    runGit(cwd, [...PRIVATE_INDEX, ...args, "--pathspec-from-file=-", "--pathspec-file-nul"], { env: { ...env, GIT_LITERAL_PATHSPECS: "1" }, input: paths.join("\0") });
  // `git add` refuses a path that is neither on disk nor in the index, such as a temporary file that is gone again.
  if (gone.length && (await run(["rm", "--cached", "-r", "-f", "-q", "--ignore-unmatch"], gone)).code !== 0) return false;
  if (!there.length) return true;
  const r = await run(["add", "-A"], there);
  // Exit code 1 with only this message: ignored files were among them, and the others were added.
  return r.code === 0 || (r.code === 1 && r.stderr.startsWith("The following paths are ignored") && !/^(error|fatal):/m.test(r.stderr));
}

export interface DiffFile {
  status: "added" | "modified" | "deleted";
  path: string;
  oldOid?: string;
  newOid?: string;
  /** Lines added and removed; 0 for a binary file. */
  added: number;
  removed: number;
}

const ZERO_OID = /^0+$/;

/** The files that differ between two commits, without rename detection. */
export async function diffFiles(cwd: string, from: string, to: string): Promise<DiffFile[]> {
  const out = await git(cwd, ["diff", "--raw", "--numstat", "-z", "--no-renames", "--abbrev=40", from, to]);
  // First ":<modes> <old blob> <new blob> <status>\0<path>\0" for every file, then "<added>\t<removed>\t<path>\0".
  const parts = out.split("\0");
  const files = new Map<string, DiffFile>();
  let i = 0;
  for (; parts[i]?.startsWith(":"); i += 2) {
    const [, , oldOid, newOid, letter = "M"] = parts[i]!.split(" ");
    const filePath = parts[i + 1]!;
    files.set(filePath, {
      status: letter[0] === "A" ? "added" : letter[0] === "D" ? "deleted" : "modified",
      path: filePath,
      oldOid: oldOid && !ZERO_OID.test(oldOid) ? oldOid : undefined,
      newOid: newOid && !ZERO_OID.test(newOid) ? newOid : undefined,
      added: 0,
      removed: 0,
    });
  }
  for (; i < parts.length; i++) {
    const [, added, removed, filePath] = /^(\d+)\t(\d+)\t(.*)$/s.exec(parts[i]!) ?? [];
    const file = filePath === undefined ? undefined : files.get(filePath);
    if (file) Object.assign(file, { added: Number(added), removed: Number(removed) });
  }
  return [...files.values()];
}

/**
 * Predicts whether two commits merge cleanly, without touching any worktree
 * (`git merge-tree --write-tree`, git >= 2.38). Returns conflicted paths.
 */
export async function predictMergeConflicts(cwd: string, a: string, b: string): Promise<{ clean: boolean; paths: string[] }> {
  const r = await runGit(cwd, ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", a, b]);
  if (r.code === 0) return { clean: true, paths: [] };
  if (r.code === 1) {
    // The merged tree, then the conflicted paths.
    return { clean: false, paths: [...new Set(r.stdout.split("\0").filter(Boolean).slice(1))] };
  }
  throw new GitError(`git merge-tree failed: ${r.stderr.trim()}`, ["merge-tree"], r.code, r.stderr);
}

export async function isWorkingTreeClean(cwd: string): Promise<boolean> {
  const out = await git(cwd, ["status", "--porcelain", "--untracked-files=normal"]);
  return out.trim().length === 0;
}

/** Makes git ignore `.synapse/` in this repository without editing tracked files. */
export async function ensureLocalExclude(repoRoot: string, pattern: string): Promise<void> {
  const commonDir = path.resolve(repoRoot, await git(repoRoot, ["rev-parse", "--git-common-dir"]));
  const excludeFile = path.join(commonDir, "info", "exclude");
  await fs.mkdir(path.dirname(excludeFile), { recursive: true });
  let current = "";
  try {
    current = await fs.readFile(excludeFile, "utf8");
  } catch {
    /* new file */
  }
  if (current.split(/\r?\n/).includes(pattern)) return;
  const prefix = current.length && !current.endsWith("\n") ? "\n" : "";
  await fs.appendFile(excludeFile, `${prefix}# Added by Synapse\n${pattern}\n`);
}
