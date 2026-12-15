import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { SynapseCore } from "../src/index.js";
import { addsConflict, conflicts, fileCollides } from "../src/claims.js";
import { SHOP, gitOut, makeRepo, waitFor } from "../src/testing.js";

const LINE2 = "return total - (total * percent) / 100;";

async function turn(core: SynapseCore, id: string, steps: unknown[]) {
  core.agents.prompt(id, JSON.stringify({ steps }));
  await waitFor(() => (core.store.getAgent(id)!.status === "idle" ? true : undefined), `${id}'s turn`, 30_000);
  return core.store.getAgent(id)!;
}

test("an edit to lines another agent is changing is stopped; elsewhere in the file it goes through", async () => {
  const core = await SynapseCore.open({ workspace: makeRepo(SHOP), ephemeral: true });
  try {
    const alpha = await core.agents.add({ preset: "mock", id: "alpha", name: "Alpha", start: true });
    const beta = await core.agents.add({ preset: "mock", id: "beta", name: "Beta", start: true });
    await turn(core, "alpha", [{ edit: { path: "src/pricing.ts", find: LINE2, replace: "return Math.max(0, total - (total * percent) / 100);" } }]);
    await core.refreshOwnership();

    // Same line: stopped, with the reason; Beta's file is unchanged.
    let b = await turn(core, "beta", [{ edit: { path: "src/pricing.ts", find: LINE2, replace: "return total * (1 - percent / 100);" } }]);
    assert.match(b.lastMessage ?? "", /Synapse stopped your edit to src\/pricing\.ts: Alpha is changing lines 2–2/);
    assert.match(fs.readFileSync(path.join(beta.worktree.path, "src/pricing.ts"), "utf8"), /return total - \(total \* percent\) \/ 100;/);
    assert.ok(core.store.listAudit("beta").some((e) => e.rule === "claim" && e.outcome === "denied"));

    // Another part of the same file: goes through.
    b = await turn(core, "beta", [{ edit: { path: "src/pricing.ts", find: 'return "$" + value.toFixed(2);', replace: 'return "$" + value.toFixed(2) + " USD";' } }]);
    assert.doesNotMatch(b.lastMessage ?? "", /stopped/);
    assert.match(fs.readFileSync(path.join(beta.worktree.path, "src/pricing.ts"), "utf8"), /USD/);

    // Back to Alpha's lines (asking permission, like a real agent): now the person decides.
    core.agents.prompt("beta", JSON.stringify({ steps: [{ edit: { path: "src/pricing.ts", find: LINE2, replace: "return total * (1 - percent / 100);", ask: true } }] }));
    const ap = await waitFor(() => core.store.listApprovals().find((x) => x.agentId === "beta" && x.status === "pending"), "approval");
    assert.match(ap.title, /^Overlaps Alpha's lines 2–2 of src\/pricing\.ts: Edit src\/pricing\.ts/);
    await core.handlers()["approvals.resolve"]({ id: ap.id, optionId: "reject" });
    await waitFor(() => (core.store.getAgent("beta")!.status === "idle" ? true : undefined), "beta idle");

    // Alpha's work is merged (main moves on; Alpha starts again from it): Beta is
    // moved onto the new main, keeping its own work, and told the lines are free.
    const repo = core.store.repoRoot;
    fs.copyFileSync(path.join(alpha.worktree.path, "src/pricing.ts"), path.join(repo, "src/pricing.ts"));
    gitOut(repo, "commit", "-qam", "Alpha's work");
    await core.agents.reset("alpha");
    await core.refreshOwnership();
    await waitFor(() => (/Lines 2–2 of src\/pricing\.ts, which Alpha was changing, are free now/.test(core.store.getAgent("beta")!.lastMessage ?? "") ? true : undefined), "release notice", 30_000);
    const merged = fs.readFileSync(path.join(beta.worktree.path, "src/pricing.ts"), "utf8");
    assert.match(merged, /Math\.max\(0, total/, "Beta's worktree has Alpha's merged change");
    assert.match(merged, /USD/, "and still Beta's own");
    assert.equal(core.store.getAgent("beta")!.worktree.baseCommit, gitOut(repo, "rev-parse", "HEAD"));
    assert.equal(gitOut(beta.worktree.path, "status", "--porcelain").includes("src/pricing.ts"), true, "Beta's work is still uncommitted");
  } finally {
    await core.close();
  }
});

test("asking permission for an overlapping edit: refused, and the agent is told why", async () => {
  const core = await SynapseCore.open({ workspace: makeRepo(SHOP), ephemeral: true });
  try {
    await core.agents.add({ preset: "mock", id: "alpha", name: "Alpha", start: true });
    await core.agents.add({ preset: "mock", id: "gamma", name: "Gamma", start: true });
    await turn(core, "alpha", [{ edit: { path: "src/pricing.ts", find: LINE2, replace: "return Math.max(0, total - (total * percent) / 100);" } }]);
    await core.refreshOwnership();
    core.agents.prompt("gamma", JSON.stringify({ steps: [{ edit: { path: "src/pricing.ts", find: "export function applyDiscount(total: number, percent: number): number {", replace: "export function applyDiscount(total: number, percent: number, cap = Infinity): number {", ask: true } }] }));
    // Line 1 touches Alpha's line 2: refused, then Gamma gets the reason as guidance.
    await waitFor(() => (/Synapse stopped your edit to src\/pricing\.ts: Alpha is changing lines 1–2/.test(core.store.getAgent("gamma")!.lastMessage ?? "") ? true : undefined), "reason given", 30_000);
    assert.equal(core.store.listApprovals().filter((x) => x.agentId === "gamma").length, 0, "the person was not asked");
  } finally {
    await core.close();
  }
});

test("claims off: overlapping edits go through (conflicts are still reported)", async () => {
  const repo = makeRepo({ ...SHOP, "synapse.config.json": JSON.stringify({ claims: "off" }) });
  const core = await SynapseCore.open({ workspace: repo, ephemeral: true });
  try {
    await core.agents.add({ preset: "mock", id: "alpha", name: "Alpha", start: true });
    const beta = await core.agents.add({ preset: "mock", id: "beta", name: "Beta", start: true });
    await turn(core, "alpha", [{ edit: { path: "src/pricing.ts", find: LINE2, replace: "return Math.max(0, total - (total * percent) / 100);" } }]);
    await core.refreshOwnership();
    await turn(core, "beta", [{ edit: { path: "src/pricing.ts", find: LINE2, replace: "return total * (1 - percent / 100);" } }]);
    assert.match(fs.readFileSync(path.join(beta.worktree.path, "src/pricing.ts"), "utf8"), /1 - percent/);
    await core.refreshOwnership();
    const conflicts = core.store.getConflicts();
    assert.ok(conflicts.some((c) => c.kind === "text-conflict" || c.kind === "same-symbol"));
  } finally {
    await core.close();
  }
});

test("git's three-way merge decides: the same change, or one a line away, is free", async () => {
  const base = "a\nb\nc\nd\ne\n";
  const theirs = "a\nB\nc\nd\ne\n";
  assert.equal(await conflicts(base, theirs, theirs), 0, "the same change");
  assert.equal(await conflicts(base, theirs, "a\nb\nC\nd\ne\n"), 1, "the next line: git does not merge it");
  assert.equal(await conflicts(base, theirs, "a\nb\nc\nD\ne\n"), 0, "one unchanged line between");
  assert.equal(await conflicts(base, theirs, "a\nX\nc\nd\ne\n"), 1, "the same line, changed differently");
  assert.equal(await conflicts(base, null, theirs), 1, "deleted on one side, changed on the other");
  assert.equal(await conflicts(null, "x\n", "x\n"), 0, "the same new file on both sides");
  assert.equal(await conflicts("\0png", "\0png2", "\0png3"), 1, "binary: no line merge");
  // A worktree checked out with CRLF (Windows) against LF in git: still only line 2 differs.
  const crlf = (t: string) => t.replace(/\n/g, "\r\n");
  assert.equal(await conflicts(base, theirs, crlf("a\nb\nc\nD\ne\n")), 0);
  assert.equal(await addsConflict(base, theirs, crlf(base), crlf("a\nX\nc\nd\ne\n")), true);
  // A conflict the person already allowed is not counted again for the next edit.
  const allowed = "a\nX\nc\nd\ne\n";
  assert.equal(await addsConflict(base, theirs, allowed, "a\nX\nc\nd\nE\n"), false);
  assert.equal(await addsConflict(base, theirs, base, allowed), true);
});

test("an agent making the same change as another is not stopped", async () => {
  const core = await SynapseCore.open({ workspace: makeRepo(SHOP), ephemeral: true });
  try {
    await core.agents.add({ preset: "mock", id: "alpha", name: "Alpha", start: true });
    const beta = await core.agents.add({ preset: "mock", id: "beta", name: "Beta", start: true });
    const fixed = "return Math.max(0, total - (total * percent) / 100);";
    await turn(core, "alpha", [{ edit: { path: "src/pricing.ts", find: LINE2, replace: fixed } }]);
    await core.refreshOwnership();
    const b = await turn(core, "beta", [{ edit: { path: "src/pricing.ts", find: LINE2, replace: fixed } }]);
    assert.doesNotMatch(b.lastMessage ?? "", /stopped/);
    assert.match(fs.readFileSync(path.join(beta.worktree.path, "src/pricing.ts"), "utf8"), /Math\.max/);
  } finally {
    await core.close();
  }
});

const SUMMARY = "  summary(percent: number): string {";
const HALF = '  half(): string {\n    return formatPrice(applyDiscount(this.total(), 50));\n  }\n\n';

test("a new call that does not fit a signature another agent changed is stopped; one that fits goes through", async () => {
  const core = await SynapseCore.open({ workspace: makeRepo(SHOP), ephemeral: true });
  try {
    await core.agents.add({ preset: "mock", id: "alpha", name: "Alpha", start: true });
    const beta = await core.agents.add({ preset: "mock", id: "beta", name: "Beta", start: true });
    await turn(core, "alpha", [{ edit: { path: "src/pricing.ts", find: "applyDiscount(total: number, percent: number)", replace: "applyDiscount(total: number, percent: number, cap: number)" } }]);
    await core.refreshOwnership();
    // Another file, no lines in common: only the call breaks.
    let b = await turn(core, "beta", [{ edit: { path: "src/cart.ts", find: SUMMARY, replace: HALF + SUMMARY } }]);
    assert.match(b.lastMessage ?? "", /Synapse stopped your edit: Alpha changes the signature of `applyDiscount` from .* to `\(total: number, percent: number, cap: number\) : number`/);
    assert.doesNotMatch(fs.readFileSync(path.join(beta.worktree.path, "src/cart.ts"), "utf8"), /half\(\)/);
    b = await turn(core, "beta", [{ edit: { path: "src/cart.ts", find: SUMMARY, replace: HALF.replace("50)", "50, 100)") + SUMMARY } }]);
    assert.doesNotMatch(b.lastMessage ?? "", /stopped/);
    assert.match(fs.readFileSync(path.join(beta.worktree.path, "src/cart.ts"), "utf8"), /applyDiscount\(this\.total\(\), 50, 100\)/);
  } finally {
    await core.close();
  }
});

test("changing a signature another agent's new code calls is stopped; a compatible change goes through", async () => {
  const core = await SynapseCore.open({ workspace: makeRepo(SHOP), ephemeral: true });
  try {
    const alpha = await core.agents.add({ preset: "mock", id: "alpha", name: "Alpha", start: true });
    await core.agents.add({ preset: "mock", id: "beta", name: "Beta", start: true });
    await turn(core, "beta", [{ edit: { path: "src/cart.ts", find: SUMMARY, replace: HALF + SUMMARY } }]);
    await core.refreshOwnership();
    let a = await turn(core, "alpha", [{ edit: { path: "src/pricing.ts", find: "applyDiscount(total: number, percent: number)", replace: "applyDiscount(total: number, percent: number, cap: number)" } }]);
    assert.match(a.lastMessage ?? "", /Synapse stopped your edit to src\/pricing\.ts: it changes the signature of `applyDiscount`.*Beta has new code that calls it \(src\/cart\.ts:\d+\)/);
    a = await turn(core, "alpha", [{ edit: { path: "src/pricing.ts", find: "applyDiscount(total: number, percent: number)", replace: "applyDiscount(total: number, percent: number, cap = Infinity)" } }]);
    assert.doesNotMatch(a.lastMessage ?? "", /stopped/);
    assert.match(fs.readFileSync(path.join(alpha.worktree.path, "src/pricing.ts"), "utf8"), /cap = Infinity/);
  } finally {
    await core.close();
  }
});

test("files moved: an edit follows the move as git's merge does", async () => {
  const text = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
  const edited = text.replace("line 3\n", "line three\n");
  // They moved it; I change it: my change goes to where they moved it.
  assert.equal(await fileCollides(text, { text: edited }, { text: null, movedTo: "b/x.txt", movedText: text }), undefined);
  // Unless they also changed those lines there.
  assert.ok(await fileCollides(text, { text: edited }, { text: null, movedTo: "b/x.txt", movedText: text.replace("line 3\n", "line 3!\n") }));
  // They moved it; I delete it (and the other way round): git cannot merge that.
  assert.ok(await fileCollides(text, { text: null }, { text: null, movedTo: "b/x.txt", movedText: text }));
  assert.ok(await fileCollides(text, { text: null, movedTo: "b/x.txt", movedText: text }, { text: null }));
  // I move it; they change it: theirs comes along.
  assert.equal(await fileCollides(text, { text: null, movedTo: "b/x.txt", movedText: text }, { text: edited }), undefined);
  // Both move it: to the same place it merges, to two places it does not.
  assert.equal(await fileCollides(text, { text: null, movedTo: "b/x.txt", movedText: edited }, { text: null, movedTo: "b/x.txt", movedText: text }), undefined);
  assert.ok(await fileCollides(text, { text: null, movedTo: "b/x.txt", movedText: text }, { text: null, movedTo: "c/x.txt", movedText: text }));
  // Both deleted it: nothing to merge.
  assert.equal(await fileCollides(text, { text: null }, { text: null }), undefined);
});

test("an edit to a file another agent moved goes through; moving a file another agent deleted is stopped", async () => {
  const lines = Array.from({ length: 12 }, (_, i) => `export const v${i + 1} = ${i + 1};`).join("\n") + "\n";
  const repo = makeRepo({ ...SHOP, "src/values.ts": lines, "src/old.ts": lines.replace(/v(\d+)/g, "w$1") });
  const core = await SynapseCore.open({ workspace: repo, ephemeral: true });
  try {
    const alpha = await core.agents.add({ preset: "mock", id: "alpha", name: "Alpha" });
    const beta = await core.agents.add({ preset: "mock", id: "beta", name: "Beta" });
    // Alpha moves src/values.ts to lib/values.ts and deletes src/old.ts.
    gitOut(alpha.worktree.path, "mv", "src/values.ts", "lib-values.ts");
    gitOut(alpha.worktree.path, "rm", "-q", "src/old.ts");
    await core.refreshOwnership();
    const edit = (p: string, before: string | null, after: string) => core.claims.check("beta", { path: p, before, after });
    // Beta edits the file Alpha moved: git carries the change to lib-values.ts.
    assert.equal(await edit("src/values.ts", lines, lines.replace("v3 = 3", "v3 = 30")), undefined);
    // Beta moves src/old.ts (deletes it, writes it elsewhere), which Alpha deleted: stopped.
    fs.rmSync(path.join(beta.worktree.path, "src/old.ts"));
    await core.refreshOwnership();
    const old = lines.replace(/v(\d+)/g, "w$1");
    const o = await edit("lib/old.ts", null, old);
    assert.equal(o?.holder, "alpha");
    assert.equal(o?.path, "src/old.ts");
  } finally {
    await core.close();
  }
});

test("an agent that reads a file calling a function another agent is changing is told the new signature, once", async () => {
  const core = await SynapseCore.open({ workspace: makeRepo(SHOP), ephemeral: true });
  try {
    await core.agents.add({ preset: "mock", id: "alpha", name: "Alpha", start: true });
    await core.agents.add({ preset: "mock", id: "beta", name: "Beta", start: true });
    await turn(core, "alpha", [{ edit: { path: "src/pricing.ts", find: "applyDiscount(total: number, percent: number)", replace: "applyDiscount(total: number, percent: number, cap: number)" } }]);
    await core.refreshOwnership();
    const said: string[] = [];
    core.store.on("event", (e: { type: string; data?: { agentId?: string; phase?: string; guidance?: string } }) => {
      if (e.type === "agent.output" && e.data?.agentId === "beta" && e.data.phase === "guidance" && e.data.guidance) said.push(e.data.guidance);
    });
    // Beta reads src/cart.ts (it calls applyDiscount) and carries on working: it is told, mid-turn.
    core.agents.prompt("beta", JSON.stringify({ steps: [{ read: { path: "src/cart.ts" } }, { sleep: 3000 }] }));
    const guidance = await waitFor(() => said[0], "read notice", 15_000);
    assert.match(guidance, /Before you edit: src\/cart\.ts touches a function another agent is changing/);
    assert.match(guidance, /Alpha is changing `applyDiscount` in src\/pricing\.ts from `\(total: number, percent: number\) : number` to `\(total: number, percent: number, cap: number\) : number`/);
    await waitFor(() => (core.store.getAgent("beta")!.status === "idle" ? true : undefined), "beta idle", 30_000);
    // Reading it again tells nothing new.
    assert.equal(await core.claims.readNotice("beta", "src/cart.ts"), undefined);
    // A file that neither defines nor calls it: nothing to tell.
    assert.equal(await core.claims.readNotice("beta", "src/pricing.ts.missing"), undefined);
  } finally {
    await core.close();
  }
});
