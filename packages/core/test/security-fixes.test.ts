import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { SynapseCore, defaultSocketPath } from "../src/index.js";
import { findMoves, type FileDetail } from "../src/ownership.js";
import { readBlobs } from "../src/git.js";
import { diffLines, similarity } from "../src/linediff.js";
import { SHOP, gitOut, makeRepo } from "../src/testing.js";

type Internals = {
  writeTextFile(id: string, p: { path: string; content: string }): Promise<null>;
  requestPermission(id: string, req: unknown): Promise<{ outcome: { outcome: string; optionId?: string } }>;
};
const internals = (core: SynapseCore) => core.agents as unknown as Internals;
const OPTIONS = [
  { optionId: "allow", name: "Allow", kind: "allow_once" },
  { optionId: "reject", name: "Reject", kind: "reject_once" },
];

/** Whether this user may make symbolic links to files: on Windows that takes administrator rights or developer mode. */
function canLinkFiles(): boolean {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "synapse-link-"));
  try {
    fs.symlinkSync(path.join(dir, "target"), path.join(dir, "link"));
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EPERM") return false;
    throw err;
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
}

test("a write through a symbolic link to a file that does not exist is refused", { skip: !canLinkFiles() && "this user may not make symbolic links" }, async () => {
  const core = await SynapseCore.open({ workspace: makeRepo(SHOP), ephemeral: true });
  try {
    const a = await core.agents.add({ preset: "mock", id: "alpha" });
    const outside = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "synapse-outside-")), "planted.txt");
    fs.symlinkSync(outside, path.join(a.worktree.path, "link.txt"));
    await assert.rejects(internals(core).writeTextFile("alpha", { path: "link.txt", content: "x" }), /symbolic link to a file that does not exist/);
    assert.ok(!fs.existsSync(outside), "nothing was written outside the worktree");
  } finally {
    await core.close();
  }
});

test("a write through a link to a folder outside the worktree is refused, whether the folder exists or not", async () => {
  const core = await SynapseCore.open({ workspace: makeRepo(SHOP), ephemeral: true });
  try {
    const a = await core.agents.add({ preset: "mock", id: "alpha" });
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "synapse-outside-"));
    // On Windows a junction, which anyone may make; elsewhere the type is ignored.
    fs.symlinkSync(path.join(outside, "nodir"), path.join(a.worktree.path, "gone"), "junction");
    await assert.rejects(internals(core).writeTextFile("alpha", { path: "gone/x.txt", content: "x" }), /symbolic link/);
    fs.symlinkSync(outside, path.join(a.worktree.path, "there"), "junction");
    await assert.rejects(internals(core).writeTextFile("alpha", { path: "there/x.txt", content: "x" }), /outside this agent's worktree/);
    assert.deepEqual(fs.readdirSync(outside), [], "nothing was written outside the worktree");
    // Ordinary writes still work.
    await internals(core).writeTextFile("alpha", { path: "src/new.ts", content: "export {};\n" });
    assert.ok(fs.existsSync(path.join(a.worktree.path, "src/new.ts")));
  } finally {
    await core.close();
  }
});

test("a permission request is checked against every path it names, and an edit naming none asks", async () => {
  const core = await SynapseCore.open({ workspace: makeRepo(SHOP), ephemeral: true });
  try {
    const a = await core.agents.add({ preset: "mock", id: "alpha" });
    const ask = (toolCall: Record<string, unknown>) =>
      Promise.race([
        internals(core).requestPermission("alpha", { sessionId: "s", toolCall: { toolCallId: Math.random().toString(36).slice(2), ...toolCall }, options: OPTIONS }).then((r) => r.outcome.optionId ?? r.outcome.outcome),
        new Promise((r) => setTimeout(() => r("asked"), 300)),
      ]);
    // A harmless first location, a protected second one: refused.
    assert.equal(await ask({ kind: "edit", locations: [{ path: path.join(a.worktree.path, "src/a.ts") }, { path: path.join(a.worktree.path, ".env") }] }), "reject");
    // A diff for a file outside the worktree, behind a harmless raw path: refused.
    assert.equal(await ask({ kind: "edit", rawInput: { file_path: "src/a.ts" }, content: [{ type: "diff", path: "/etc/hosts", oldText: "", newText: "x" }] }), "reject");
    // An edit that names no file goes to the person.
    assert.equal(await ask({ kind: "edit", title: "Edit something" }), "asked");
    assert.ok(core.store.snapshot().approvals.some((x) => x.agentId === "alpha" && x.status === "pending"));
    // One allowed file is still allowed at once.
    assert.equal(await ask({ kind: "edit", locations: [{ path: path.join(a.worktree.path, "src/a.ts") }] }), "allow");
  } finally {
    await core.close();
  }
});

test("blobs over the size limit are never read, and a total limit stops reading", async () => {
  // Contents unique to this run: readBlobs caches by blob id.
  const tag = `${process.pid}-${Date.now()}`;
  const repo = makeRepo({ "small.txt": `a ${tag}\n`, "big.txt": `${tag}\n${"x".repeat(200_000)}`, "m1.txt": `1 ${tag}\n${"y".repeat(600)}`, "m2.txt": `2 ${tag}\n${"y".repeat(600)}` });
  const oid = (f: string) => gitOut(repo, "rev-parse", `HEAD:${f}`).trim();
  const r = await readBlobs(repo, [oid("small.txt"), oid("big.txt")], { maxBlobBytes: 100_000 });
  assert.equal(r.get(oid("small.txt")), `a ${tag}\n`);
  assert.equal(r.has(oid("big.txt")), false);
  const r2 = await readBlobs(repo, [oid("m1.txt"), oid("m2.txt")], { maxTotalBytes: 1000 });
  assert.equal(r2.size, 1, "the second would pass the total");
});

test("finding moved files stays bounded however many files a snapshot has", () => {
  const lines = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `${tag} line ${i}`).join("\n");
  const details = new Map<string, FileDetail>();
  const mk = (p: string, status: FileDetail["status"], text: string): FileDetail => ({
    path: p, status, oldText: status === "deleted" ? text : null, newText: status === "added" ? text : null, oldParsed: null, newParsed: null, changedSymbols: new Set(),
  });
  // 20 × 20 files of 20 000 different lines: unbounded, this is 400 large diffs.
  for (let i = 0; i < 20; i++) details.set(`gone${i}.ts`, mk(`gone${i}.ts`, "deleted", lines(20_000, `g${i}`)));
  for (let i = 0; i < 20; i++) details.set(`new${i}.ts`, mk(`new${i}.ts`, "added", lines(20_000, `n${i}`)));
  const started = Date.now();
  findMoves(details);
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
  // A real move is still found.
  const small = new Map<string, FileDetail>([
    ["a.ts", mk("a.ts", "deleted", lines(50, "same"))],
    ["b/a.ts", mk("b/a.ts", "added", lines(50, "same") + "\nmore")],
  ]);
  findMoves(small);
  assert.equal(small.get("a.ts")!.movedTo, "b/a.ts");
});

test("line diffs of long files keep only what each step can reach", () => {
  // Before, each of up to 4000 steps copied an array as long as both files together.
  const a = Array.from({ length: 9_000 }, (_, i) => `line ${i}`);
  const b = [...a];
  for (let i = 0; i < 9_000; i += 9) b[i] = `changed ${i}`;
  const hunks = diffLines(a.join("\n"), b.join("\n"));
  assert.ok(hunks && hunks.length > 0);
  assert.ok(similarity(a.join("\n"), b.join("\n")) > 0.85);
});

test("the core's socket lives in a private folder of this user's", { skip: process.platform === "win32" && "named pipes" }, () => {
  const socket = defaultSocketPath("/some/repo");
  const dir = path.dirname(socket);
  const st = fs.statSync(dir);
  assert.equal(st.uid, process.getuid!());
  assert.equal(st.mode & 0o777, 0o700);
  assert.match(path.basename(dir), /^synapse-\d+$/);
});

test("a decision with wrongly typed fields is refused, and old stored ones no longer break the log", async () => {
  const core = await SynapseCore.open({ workspace: makeRepo(SHOP), ephemeral: true });
  try {
    await core.agents.add({ preset: "mock", id: "alpha" });
    const bad = { title: "t", decision: "d", tags: "x" } as unknown as Parameters<typeof core.collab.addDecision>[1];
    await assert.rejects(core.collab.addDecision("alpha", bad), /tags must be a list of strings/);
    await assert.rejects(core.collab.addDecision("alpha", { title: 1, decision: "d" } as unknown as Parameters<typeof core.collab.addDecision>[1]), /needs a title/);
    // One stored before the check: the log and later decisions still work.
    core.store.putDecision({ id: "D-9", title: "old", decision: "d", status: "accepted", author: "alpha", tags: "x" as unknown as string[], createdAt: new Date().toISOString() });
    const d = await core.handlers()["decisions.add"]({ title: "Use cents", decision: "Prices are integers", tags: ["money", "x\u001b[31m"] });
    assert.deepEqual(d.tags, ["money", "x [31m"]);
  } finally {
    await core.close();
  }
});
