import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { diffFiles, git, readBlobs, snapshotWorktree } from "../src/git.js";
import { SynapseCore } from "../src/index.js";
import { SHOP, gitOut, makeRepo, waitFor, write } from "../src/testing.js";

test("a persistent snapshot index follows edits, reverts, new and deleted files, and commits", async () => {
  const repo = makeRepo(SHOP);
  const index = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "synapse-idx-")), "index");
  const head = gitOut(repo, "rev-parse", "HEAD");
  const snap = () => snapshotWorktree(repo, "snap", index);
  assert.equal(await snap(), head, "clean worktree: HEAD itself");

  write(repo, "src/pricing.ts", SHOP["src/pricing.ts"] + "\n// edit\n");
  const edited = await snap();
  assert.notEqual(edited, head);
  assert.equal(await snap(), edited, "deterministic: same content, same commit");

  write(repo, "src/new.ts", "export const n = 1;\n");
  const withNew = await snap();
  assert.match(await git(repo, ["show", "--name-only", "--format=", withNew]), /src\/new.ts/);

  fs.rmSync(path.join(repo, "src/new.ts"));
  write(repo, "src/pricing.ts", SHOP["src/pricing.ts"]);
  assert.equal(await snap(), head, "reverting everything gives HEAD again");

  // The agent commits: the index is rebuilt from the new HEAD.
  write(repo, "src/cart.ts", SHOP["src/cart.ts"] + "\n// committed\n");
  gitOut(repo, "commit", "-qam", "agent commit");
  const head2 = gitOut(repo, "rev-parse", "HEAD");
  assert.equal(await snap(), head2);
  fs.rmSync(path.join(repo, "src/cart.ts"));
  const deleted = await snap();
  assert.match(await git(repo, ["diff", "--name-status", head2, deleted]), /^D\tsrc\/cart.ts$/m);
});

test("readBlobs reads many blobs in one call, keeps multibyte text intact and skips missing ones", async () => {
  const repo = makeRepo({ "a.txt": "héllo — 世界\n", "b.txt": "plain\n" });
  const a = gitOut(repo, "rev-parse", "HEAD:a.txt");
  const b = gitOut(repo, "rev-parse", "HEAD:b.txt");
  const missing = "0123456789abcdef0123456789abcdef01234567";
  const r = await readBlobs(repo, [a, b, missing, a]);
  assert.equal(r.get(a), "héllo — 世界\n");
  assert.equal(r.get(b), "plain\n");
  assert.ok(!r.has(missing));
  assert.equal((await readBlobs(repo, [b])).get(b), "plain\n", "cached");
});

test("a refresh with no new changes keeps the agent's ownership as is", async () => {
  const repo = makeRepo(SHOP);
  const core = await SynapseCore.open({ workspace: repo, ephemeral: true });
  try {
    const a = await core.agents.add({ preset: "mock", id: "alpha" });
    write(a.worktree.path, "src/pricing.ts", SHOP["src/pricing.ts"].replace("/ 100;", "/ 100.0;"));
    write(a.worktree.path, "src/cart.ts", SHOP["src/cart.ts"].replace("this.items.push(price);", "this.items.push(+price);"));
    const [first] = await core.refreshOwnership("alpha");
    const [again] = await core.refreshOwnership("alpha");
    assert.equal(again!.updatedAt, first!.updatedAt, "nothing recomputed");
    // One more edit: the untouched file's analysis is reused, the edited one is redone.
    write(a.worktree.path, "src/cart.ts", SHOP["src/cart.ts"].replace("this.items.push(price);", "this.items.push(Number(price));"));
    const [third] = await core.refreshOwnership("alpha");
    assert.notEqual(third!.snapshot, first!.snapshot);
    assert.deepEqual(third!.files.map((f) => [f.path, f.symbols.map((s) => s.name)]).sort(), [["src/cart.ts", ["Cart.add"]], ["src/pricing.ts", ["applyDiscount"]]]);
  } finally {
    await core.close();
  }
});

test("a snapshot of the paths that changed is the same as one of the whole worktree", async () => {
  const repo = makeRepo({ ...SHOP, ".gitignore": "dist/\n*.log\n", "app/[id].ts": "1\n", "app/i.ts": "1\n", "old/a.ts": "1\n", "old/b.ts": "1\n", "swap": "a file\n", "own/kept.ts": "1\n" });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "synapse-idx-"));
  const known = path.join(dir, "known");
  let full = 0;
  const same = async (what: string, paths: string[]) => assert.equal(await snapshotWorktree(repo, "snap", known, paths), await snapshotWorktree(repo, "snap", path.join(dir, `full-${full++}`)), what);
  const rm = (p: string) => fs.rmSync(path.join(repo, p), { recursive: true });
  await snapshotWorktree(repo, "snap", known);

  write(repo, "app/[id].ts", "2\n");
  await same("a name that is also a pattern", ["app/[id].ts"]);
  write(repo, "new dir/한글 name.ts", "1\n");
  write(repo, "new dir/deep/x.ts", "1\n");
  await same("a new folder, by its own name only", ["new dir"]);
  write(repo, "dist/out.js", "1\n");
  write(repo, "run.log", "1\n");
  write(repo, "app/i.ts", "2\n");
  await same("ignored files along with others", ["dist", "dist/out.js", "run.log", "app/i.ts"]);
  rm("old");
  await same("a deleted folder", ["old"]);
  write(repo, "app/i.ts", "3\n");
  await same("a temporary file that is gone again", ["app/i.ts.tmp", "app/i.ts"]);
  rm("swap");
  write(repo, "swap/now.ts", "1\n");
  await same("a file replaced by a folder", ["swap", "swap/now.ts"]);
  rm("own");
  write(repo, "own", "now a file\n");
  await same("a folder replaced by a file", ["own/kept.ts", "own"]);

  // What makes it fast: nothing else is looked at.
  const before = await snapshotWorktree(repo, "snap", known);
  write(repo, "src/cart.ts", "// not named\n");
  assert.equal(await snapshotWorktree(repo, "snap", known, ["app/i.ts"]), before);
  // A commit makes the index start over: then everything is looked at.
  gitOut(repo, "commit", "-qam", "agent commit");
  write(repo, "src/pricing.ts", "// not named either\n");
  await same("after HEAD moved", ["app/i.ts"]);
});

test("diffFiles gives status, blobs and line counts, also for binary files and odd names", async () => {
  const repo = makeRepo({ "a.txt": "1\n2\n", "gone.txt": "1\n", "bin": "\0a" });
  const from = gitOut(repo, "rev-parse", "HEAD");
  write(repo, "a.txt", "1\n3\n4\n");
  write(repo, "bin", "\0b");
  write(repo, "1 new\u00e9.txt", "x\n");
  fs.rmSync(path.join(repo, "gone.txt"));
  gitOut(repo, "add", "-A");
  gitOut(repo, "commit", "-qm", "changes");
  const blob = (rev: string, p: string) => gitOut(repo, "rev-parse", `${rev}:${p}`);
  assert.deepEqual(await diffFiles(repo, from, "HEAD"), [
    { status: "added", path: "1 new\u00e9.txt", oldOid: undefined, newOid: blob("HEAD", "1 new\u00e9.txt"), added: 1, removed: 0 },
    { status: "modified", path: "a.txt", oldOid: blob(from, "a.txt"), newOid: blob("HEAD", "a.txt"), added: 2, removed: 1 },
    { status: "modified", path: "bin", oldOid: blob(from, "bin"), newOid: blob("HEAD", "bin"), added: 0, removed: 0 },
    { status: "deleted", path: "gone.txt", oldOid: blob(from, "gone.txt"), newOid: undefined, added: 0, removed: 1 },
  ]);
  assert.deepEqual(await diffFiles(repo, from, from), []);
});

test("one refresh after an edit runs git at most seven times", async () => {
  const core = await SynapseCore.open({ workspace: makeRepo(SHOP), ephemeral: true });
  const trace = fs.mkdtempSync(path.join(os.tmpdir(), "synapse-trace-"));
  try {
    const a = await core.agents.add({ preset: "mock", id: "alpha" });
    await core.ownership.refresh("alpha");
    write(a.worktree.path, "src/pricing.ts", SHOP["src/pricing.ts"] + "\n// edit\n");
    process.env.GIT_TRACE2_EVENT = trace; // git writes one file per process there
    await core.ownership.refresh("alpha");
    delete process.env.GIT_TRACE2_EVENT;
    // The core also looks at its base branch now and then, with rev-parse.
    const runs = fs.readdirSync(trace).filter((f) => !fs.readFileSync(path.join(trace, f), "utf8").includes('"rev-parse"')).length;
    assert.ok(runs > 0 && runs <= 7, `${runs} git processes`);
  } finally {
    delete process.env.GIT_TRACE2_EVENT;
    await core.close();
  }
});

test("a change that was not reported is still found shortly after the edits stop", async () => {
  const core = await SynapseCore.open({ workspace: makeRepo(SHOP), ephemeral: true });
  try {
    // Not started, so nothing watches the worktree.
    const a = await core.agents.add({ preset: "mock", id: "alpha" });
    await core.ownership.refresh("alpha");
    const files = () => core.store.getOwnership("alpha")!.files.map((f) => f.path);
    write(a.worktree.path, "src/pricing.ts", "// reported\n");
    write(a.worktree.path, "src/cart.ts", "// not reported\n");
    core.scheduleRefresh("alpha", ["src/pricing.ts"]);
    await waitFor(() => files().length > 0, "the reported change");
    assert.deepEqual(files(), ["src/pricing.ts"]);
    await waitFor(() => files().length === 2, "the other change", 8000);
  } finally {
    await core.close();
  }
});

test("an edit in a running agent's worktree is refreshed by its path alone", async () => {
  const core = await SynapseCore.open({ workspace: makeRepo(SHOP), ephemeral: true });
  const trace = fs.mkdtempSync(path.join(os.tmpdir(), "synapse-trace-"));
  try {
    const a = await core.agents.add({ preset: "mock", id: "alpha", start: true });
    await core.ownership.refresh("alpha");
    process.env.GIT_TRACE2_EVENT = trace;
    write(a.worktree.path, "src/pricing.ts", "// edit\n");
    await waitFor(() => core.store.getOwnership("alpha")!.files.length > 0, "the edit");
    delete process.env.GIT_TRACE2_EVENT;
    const adds = fs.readdirSync(trace).map((f) => fs.readFileSync(path.join(trace, f), "utf8")).filter((t) => t.includes('"add","-A"'));
    assert.ok(adds.length > 0 && adds.every((t) => t.includes("--pathspec-from-file=-")), "no look at the whole worktree");
  } finally {
    delete process.env.GIT_TRACE2_EVENT;
    await core.close();
  }
});
