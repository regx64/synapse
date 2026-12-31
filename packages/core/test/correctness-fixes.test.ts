import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { SynapseCore } from "../src/index.js";
import { proposedEdit } from "../src/claims.js";
import { parseUnifiedDiff } from "../src/comments.js";
import { computeTextConflicts, pairKey } from "../src/conflicts.js";
import { runGit } from "../src/git.js";
import { evaluateCommand, evaluatePermission, globToRegExp, mergePolicy, DEFAULT_POLICY } from "../src/policy.js";
import { parseSource } from "../src/symbols.js";
import { gitOut, makeRepo, trustRepo, waitFor, write } from "../src/testing.js";
import { KeyedSerializer, mapLimit } from "../src/util.js";

/** A core with agents Alpha and Beta on a repository with `files`. */
async function pair(files: Record<string, string>, run: (c: { core: SynapseCore; repo: string; a: string; b: string }) => Promise<void>): Promise<void> {
  const repo = makeRepo(files);
  const core = await SynapseCore.open({ workspace: repo, ephemeral: true });
  try {
    const a = await core.agents.add({ preset: "mock", id: "alpha", name: "Alpha" });
    const b = await core.agents.add({ preset: "mock", id: "beta", name: "Beta" });
    await run({ core, repo, a: a.worktree.path, b: b.worktree.path });
  } finally {
    await core.close();
  }
}

const checkEdit = (core: SynapseCore, agentId: string, worktree: string, rel: string, raw: Record<string, unknown>) => {
  const file = path.join(worktree, rel);
  return (core as unknown as { checkEdit(a: string, w: string, f: string, c: undefined, r: unknown): Promise<{ action: string }> }).checkEdit(agentId, worktree, file, undefined, { file_path: file, ...raw });
};

const numbered = (n: number, change: Record<number, string> = {}) => `${Array.from({ length: n }, (_, i) => change[i] ?? `line ${i}`).join("\n")}\n`;

// ---------------------------------------------------------------------------
// Merging a review

test("merging a review keeps what the agent did after the review was prepared", async () => {
  await pair({ "a.ts": "export const a = 1;\n" }, async ({ core, repo, a, b }) => {
    write(a, "a.ts", "export const a = 2;\n");
    write(b, "b.ts", "export const b = 1;\n");
    const r = await core.reviews.prepare(["alpha", "beta"], false);
    write(a, "later.ts", "export const later = 1;\n");
    // Seen by Synapse before the merge, as file watching does.
    await core.refreshOwnership("alpha");
    await core.reviews.merge(r.id, { resetAgents: true });
    assert.equal(fs.readFileSync(path.join(a, "later.ts"), "utf8"), "export const later = 1;\n", "work that is not in the review is still there");
    assert.equal(gitOut(repo, "show", "main:a.ts"), "export const a = 2;");
    assert.equal(gitOut(b, "rev-parse", "HEAD"), gitOut(repo, "rev-parse", "main"), "an agent whose work is all merged is reset as before");
  });
});

test("the merge queue keeps what the agent did while its tests ran", async () => {
  const flag = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "synapse-flag-")), "go");
  const repo = makeRepo({
    "a.ts": "export const a = 1;\n",
    "wait.js": `const fs = require("fs"); fs.writeFileSync(${JSON.stringify(`${flag}.started`)}, ""); const t = setInterval(() => { if (fs.existsSync(${JSON.stringify(flag)})) clearInterval(t); }, 20);\n`,
    "synapse.config.json": JSON.stringify({ testCommand: "node wait.js", testsAfterTurn: false }),
  });
  await trustRepo(repo);
  const core = await SynapseCore.open({ workspace: repo, ephemeral: true });
  try {
    const a = await core.agents.add({ preset: "mock", id: "alpha", name: "Alpha" });
    write(a.worktree.path, "a.ts", "export const a = 2;\n");
    const q = core.mergeQueue.add("alpha");
    await waitFor(() => fs.existsSync(`${flag}.started`), "the tests to start");
    write(a.worktree.path, "later.ts", "export const later = 1;\n");
    await core.refreshOwnership("alpha");
    fs.writeFileSync(flag, "");
    await core.mergeQueue.idle();
    assert.equal(core.store.getQueueEntry(q.id)!.status, "merged");
    assert.ok(fs.existsSync(path.join(a.worktree.path, "later.ts")));
  } finally {
    await core.close();
  }
});

test("a review's merges do not run the repository's commit hooks or sign", async () => {
  await pair({ "a.ts": "export const a = 1;\n" }, async ({ core, repo, a }) => {
    for (const hook of ["commit-msg", "prepare-commit-msg", "pre-merge-commit"]) fs.writeFileSync(path.join(repo, ".git", "hooks", hook), "#!/bin/sh\necho no >&2\nexit 1\n", { mode: 0o755 });
    gitOut(repo, "config", "commit.gpgsign", "true");
    gitOut(repo, "config", "gpg.format", "openpgp");
    gitOut(repo, "config", "gpg.program", "synapse-no-such-program");
    write(a, "a.ts", "export const a = 2;\n");
    const r = await core.reviews.prepare(["alpha"], false);
    assert.equal(r.error, undefined);
    assert.equal(r.status, "ready");
  });
});

test("a merge that fails without conflicting files is reported as a failure, with git's reason", async () => {
  await pair({ "a.txt": "1\n" }, async ({ core, a }) => {
    write(a, "a.txt", "2\n");
    await core.refreshOwnership("alpha");
    const own = core.store.getOwnership("alpha")!;
    const refresh = core.ownership.refresh.bind(core.ownership);
    core.ownership.refresh = async (id) => {
      await refresh(id);
      core.store.setOwnership({ ...own, snapshot: "1".repeat(40) });
      return core.store.getOwnership(id);
    };
    const r = await core.reviews.prepare(["alpha"], false);
    assert.equal(r.status, "failed");
    assert.match(r.error!, /Alpha[\s\S]*1111111/);
  });
});

// ---------------------------------------------------------------------------
// The edit an agent is about to make

test("an edit's new text is taken as it is, `$` included", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "synapse-edit-"));
  write(dir, "a.ts", "old();\n");
  const next = "s.replace(re, '$$-$&-$1-$`');";
  assert.equal((await proposedEdit(dir, "a.ts", undefined, { old_string: "old();", new_string: next }))!.after, `${next}\n`);
  assert.equal((await proposedEdit(dir, "a.ts", [{ type: "diff", path: "a.ts", oldText: "old();", newText: next }], undefined))!.after, `${next}\n`);
});

test("an edit that replaces every occurrence, or makes several changes, is seen whole", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "synapse-edit-"));
  write(dir, "a.ts", "f(1);\nf(2);\n");
  const after = async (raw: unknown, content?: Parameters<typeof proposedEdit>[2]) => (await proposedEdit(dir, "a.ts", content, raw))?.after;
  assert.equal(await after({ old_string: "f(", new_string: "g(", replace_all: true }), "g(1);\ng(2);\n");
  assert.equal(await after({ old_string: "f(", new_string: "g(" }), "g(1);\nf(2);\n");
  const diff = { type: "diff", path: "a.ts", oldText: "f(", newText: "g(" };
  assert.equal(await after({ replace_all: true }, [diff]), "g(1);\ng(2);\n");
  // Each change is made on the result of the one before.
  assert.equal(await after({ edits: [{ old_string: "f(1)", new_string: "h(1)" }, { old_string: "h(1);\nf(2)", new_string: "both()" }] }), "both();\n");
  assert.equal(await after(undefined, [{ ...diff, oldText: "f(1)", newText: "x" }, { ...diff, oldText: "f(2)", newText: "y" }]), "x;\ny;\n");
  // Nothing of it fits the file: unknown, as before.
  assert.equal(await after({ edits: [{ old_string: "nowhere", new_string: "x" }] }), undefined);
});

test("an edit given with plain line ends is seen in a file with Windows line ends", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "synapse-edit-"));
  write(dir, "a.ts", "one\r\ntwo\r\nthree\r\n");
  const after = async (raw: unknown) => (await proposedEdit(dir, "a.ts", undefined, raw))?.after;
  assert.equal(await after({ old_string: "one\ntwo\n", new_string: "one\n2\n" }), "one\r\n2\r\nthree\r\n");
  assert.equal(await after({ old_string: "two", new_string: "2\n2b" }), "one\r\n2\r\n2b\r\nthree\r\n");
  assert.equal(await after({ old_string: "two\r\n", new_string: "2\r\n" }), "one\r\n2\r\nthree\r\n");
});

test("replacing every occurrence is stopped when one of them is on another agent's line", async () => {
  await pair({ "a.txt": numbered(40, { 5: "use(old);", 30: "use(old);" }) }, async ({ core, a, b }) => {
    write(a, "a.txt", numbered(40, { 5: "use(old);", 30: "use(other);" }));
    await core.refreshOwnership();
    assert.equal((await checkEdit(core, "beta", b, "a.txt", { old_string: "use(old);", new_string: "use(neu);" })).action, "allow", "the first occurrence is free");
    assert.equal((await checkEdit(core, "beta", b, "a.txt", { old_string: "use(old);", new_string: "use(neu);", replace_all: true })).action, "refuse");
  });
});

// ---------------------------------------------------------------------------
// File names

const NAMES = ["한글 파일.txt", "a b/c.txt"];

test("file names that are not plain ASCII are shown as they are in conflicts, diffs and reviews", async () => {
  for (const name of NAMES) {
    await pair({ [name]: "one\ntwo\nthree\n" }, async ({ core, repo, a, b }) => {
      // The person's own diff settings do not change what Synapse reads.
      gitOut(repo, "config", "diff.noprefix", "true");
      write(a, name, "one\nA\nthree\n");
      write(b, name, "one\nB\nthree\n");
      await core.refreshOwnership();
      const text = core.store.getConflicts().find((c) => c.kind === "text-conflict");
      assert.equal(text?.path, name);
      const diff = await core.comments.diff("alpha");
      assert.deepEqual(diff.files.map((f) => f.path), [name]);
      const r = await core.reviews.prepare(["alpha", "beta"], false);
      assert.equal(r.status, "conflicted");
      assert.deepEqual(r.mergeConflicts, [name]);
      assert.match(await core.reviews.diff(r.id), new RegExp(`^diff --git a/${name} b/${name}$`, "m"));
    });
  }
});

test("a diff's file name is read back from git's quoting", () => {
  const of = (header: string) => parseUnifiedDiff(`${header}\n--- /dev/null\n@@ -0,0 +1 @@\n+x`)[0]!.path;
  assert.equal(of("diff --git a/src/a.ts b/src/a.ts"), "src/a.ts");
  assert.equal(of("diff --git a/x b/y b/x b/y"), "x b/y");
  assert.equal(of('diff --git "a/q\\"t\\\\\\t.txt" "b/q\\"t\\\\\\t.txt"'), 'q"t\\\t.txt');
  assert.equal(of('diff --git "a/\\355\\225\\234.txt" "b/\\355\\225\\234.txt"'), "한.txt");
});

// ---------------------------------------------------------------------------
// Argument counts

test("a destructured parameter with a rest is one parameter, and TypeScript's `this` is none", async () => {
  const params = async (file: string, src: string) => (await parseSource(file, src))!.symbols[0]!.params;
  assert.deepEqual(await params("a.js", "function f({ a, ...rest }, b) {}"), { min: 2, max: 2 });
  assert.deepEqual(await params("a.js", "function f([a, ...rest], b) {}"), { min: 2, max: 2 });
  assert.deepEqual(await params("a.js", "function f(a, ...rest) {}"), { min: 1, max: Infinity });
  assert.deepEqual(await params("a.ts", "function f(a: number, ...rest: number[]) {}"), { min: 1, max: Infinity });
  assert.deepEqual(await params("a.ts", "function f(this: Foo, a: number) {}"), { min: 1, max: 1 });
  assert.deepEqual(await params("a.py", "def f(a, *rest):\n    pass\n"), { min: 1, max: Infinity });
  assert.deepEqual(await params("a.py", "def f(a, *rest: int):\n    pass\n"), { min: 1, max: Infinity });
});

// ---------------------------------------------------------------------------
// Policy globs

test("a policy glob's braces can hold wildcards", () => {
  const src = globToRegExp("{src/**,test/*.ts}");
  assert.ok(src.test("src/a/b.ts"));
  assert.ok(src.test("test/a.ts"));
  assert.ok(!src.test("test/a/b.ts"));
  assert.ok(globToRegExp("**/{*.pem,*.key}").test("certs/x.key"));
  assert.ok(globToRegExp("a{b,{c,d}*}.ts").test("ad1.ts"), "nested");
  assert.ok(globToRegExp("a{b.ts").test("a{b.ts"), "an unclosed brace is itself");
  const policy = mergePolicy(DEFAULT_POLICY, { protected: ["**/{*.pem,*.key}"] });
  assert.equal(evaluatePermission(policy, { toolKind: "edit", path: "certs/x.key" }).decision, "deny");
  // In a command pattern only `*` is special.
  const commands = mergePolicy(DEFAULT_POLICY, { commands: { allow: ["?x", "echo a?"], deny: [] } });
  assert.equal(evaluateCommand(commands, "echo b").decision, "ask");
  assert.equal(evaluateCommand(commands, "echo ").decision, "ask", "`?` does not make the letter before it optional");
});

// ---------------------------------------------------------------------------
// Running things

test("a change that comes in during a refresh that fails is still refreshed", async () => {
  const s = new KeyedSerializer();
  let runs = 0;
  const task = async () => {
    const n = ++runs;
    await new Promise((r) => setTimeout(r, 5));
    if (n === 1) throw new Error("index.lock");
  };
  const first = s.run("k", task);
  const second = s.run("k", task);
  await Promise.all([first, second]);
  assert.equal(runs, 2);
  runs = 0;
  await assert.rejects(s.run("k", task), /index\.lock/, "with nothing after it, the failure is told");
});

test("git that ends before it has read its input is an exit code, not a crash", async () => {
  const uncaught: Error[] = [];
  const on = (e: Error) => uncaught.push(e);
  process.on("uncaughtException", on);
  try {
    const r = await runGit(os.tmpdir(), ["hash-object", "--no-such-option", "--stdin"], { input: "x".repeat(5_000_000) });
    assert.notEqual(r.code, 0);
    await new Promise((res) => setTimeout(res, 50));
    assert.deepEqual(uncaught, []);
  } finally {
    process.off("uncaughtException", on);
  }
});

test("an agent added under a removed one's id starts afresh", async () => {
  await pair({ "a.txt": numbered(40) }, async ({ core, a, b }) => {
    write(a, "a.txt", numbered(40, { 30: "alpha" }));
    await core.refreshOwnership();
    const edit = { old_string: "line 30\n", new_string: "beta\n" };
    assert.equal((await checkEdit(core, "beta", b, "a.txt", edit)).action, "refuse");
    assert.equal(core.claims.isWaiting("beta"), true);
    const token = core.agentToken("beta");
    await core.handlers()["agents.remove"]({ id: "beta" });
    assert.equal(core.claims.isWaiting("beta"), false);
    const again = await core.agents.add({ preset: "mock", id: "beta", name: "Beta" });
    assert.equal(core.agentForToken(token), undefined, "the removed agent's token is not the new one's");
    assert.equal((await checkEdit(core, "beta", again.worktree.path, "a.txt", edit)).action, "refuse", "told once, like any agent");
  });
});

test("setupCommand runs again for an agent added under a removed one's id", async () => {
  const repo = makeRepo({
    "a.txt": "1\n",
    ".gitignore": "ready\n",
    "synapse.config.json": JSON.stringify({ setupCommand: "node -e \"require('fs').writeFileSync('ready','')\"", testCommand: "node -e \"process.exit(require('fs').existsSync('ready')?0:1)\"" }),
  });
  await trustRepo(repo);
  const core = await SynapseCore.open({ workspace: repo, ephemeral: true });
  try {
    for (const round of ["first", "second"]) {
      await core.agents.add({ preset: "mock", id: "alpha", name: "Alpha" });
      await core.agentTests.runNow("alpha");
      const t = await waitFor(() => {
        const x = core.store.getAgent("alpha")!.tests;
        return x && x.status !== "running" ? x : undefined;
      }, "the tests to end");
      assert.equal(t.status, "passed", round);
      await core.handlers()["agents.remove"]({ id: "alpha" });
    }
  } finally {
    await core.close();
  }
});

test("a merge prediction that could not run is tried again", async () => {
  const repo = makeRepo({ "a.txt": "1\n" });
  const commit = (text: string) => {
    gitOut(repo, "checkout", "-q", "--detach", "main");
    write(repo, "a.txt", text);
    gitOut(repo, "commit", "-qam", text);
    return gitOut(repo, "rev-parse", "HEAD");
  };
  const own = [commit("2\n"), commit("3\n")].map((snapshot, i) => ({ agentId: `a${i}`, snapshot, updatedAt: "", files: [{ path: "a.txt", status: "modified" as const, parsed: false, symbols: [], linesAdded: 1, linesRemoved: 1 }] }));
  assert.equal((await computeTextConflicts(path.join(repo, "not-there-yet"), own)).size, 0);
  assert.deepEqual((await computeTextConflicts(repo, own)).get(pairKey("a0", "a1")), ["a.txt"]);
});

test("mapLimit keeps the order of the results and runs no more than the limit at once", async () => {
  let now = 0;
  let most = 0;
  const out = await mapLimit([5, 1, 4, 2, 3], 2, async (n) => {
    most = Math.max(most, ++now);
    await new Promise((r) => setTimeout(r, n));
    now--;
    return n * 10;
  });
  assert.deepEqual(out, [50, 10, 40, 20, 30]);
  assert.equal(most, 2);
  await assert.rejects(mapLimit([1, 2], 2, async (n) => { if (n === 2) throw new Error("no"); }), /no/);
});
