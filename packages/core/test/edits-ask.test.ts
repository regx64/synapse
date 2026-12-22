import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { SynapseCore } from "../src/index.js";
import { SHOP, makeRepo, waitFor } from "../src/testing.js";

const LINE2 = "return total - (total * percent) / 100;";
const CAPPED = "return Math.max(0, total - (total * percent) / 100);";
const NOTE = { write: { path: "notes.txt", content: "hello\n" } };

/** A core with one running agent whose policy asks about edits. */
async function open(): Promise<SynapseCore> {
  const core = await SynapseCore.open({ workspace: makeRepo(SHOP), ephemeral: true });
  await core.agents.add({ preset: "mock", id: "alpha", name: "Alpha", policy: { edits: "ask" }, start: true });
  return core;
}
const prompt = (core: SynapseCore, id: string, steps: unknown[]) => core.agents.prompt(id, JSON.stringify({ steps }));
const idle = (core: SynapseCore, id: string) => waitFor(() => core.store.getAgent(id)!.status === "idle", `${id} idle`, 30_000);
const asked = (core: SynapseCore, id: string) => waitFor(() => core.store.listApprovals().find((a) => a.agentId === id && a.status === "pending"), `${id}'s approval`);
const approvals = (core: SynapseCore) => core.store.listApprovals(true).length;
const file = (core: SynapseCore, id: string, rel: string) => path.join(core.store.getAgent(id)!.worktree.path, rel);

test("edits: ask — a file written without asking waits for the person, and is written once allowed", async () => {
  const core = await open();
  try {
    prompt(core, "alpha", [NOTE]);
    const ap = await asked(core, "alpha");
    assert.equal(ap.title, "Write notes.txt");
    assert.equal(ap.toolKind, "edit");
    assert.equal(core.store.getAgent("alpha")!.status, "awaiting-approval");
    assert.equal(fs.existsSync(file(core, "alpha", "notes.txt")), false, "not before the answer");
    await core.handlers()["approvals.resolve"]({ id: ap.id });
    await idle(core, "alpha");
    assert.equal(fs.readFileSync(file(core, "alpha", "notes.txt"), "utf8"), "hello\n");
    assert.deepEqual(core.store.listAudit("alpha").filter((e) => e.title === "Write notes.txt").map((e) => `${e.outcome} by ${e.by}`).sort(), ["allowed by human", "asked by policy"]);
  } finally {
    await core.close();
  }
});

test("edits: ask — the approval shows what the write changes, not the whole file", async () => {
  const core = await open();
  try {
    prompt(core, "alpha", [{ edit: { path: "src/pricing.ts", find: LINE2, replace: CAPPED } }]);
    const ap = await asked(core, "alpha");
    assert.equal(ap.title, "Edit src/pricing.ts");
    // Git may check files out with CRLF on Windows.
    assert.deepEqual(JSON.parse(JSON.stringify(ap.detail).replaceAll("\\r", "")), { file_path: "src/pricing.ts", old_string: `  ${LINE2}`, new_string: `  ${CAPPED}` });
  } finally {
    await core.close();
  }
});

test("edits: ask — a write the person says no to is not made, and the agent is told", async () => {
  const core = await open();
  try {
    prompt(core, "alpha", [NOTE]);
    await core.handlers()["approvals.resolve"]({ id: (await asked(core, "alpha")).id, reject: true });
    await idle(core, "alpha");
    assert.equal(fs.existsSync(file(core, "alpha", "notes.txt")), false);
    assert.match(core.store.getAgent("alpha")!.lastMessage ?? "", /The person said no to this edit of notes\.txt/);
  } finally {
    await core.close();
  }
});

test("edits: ask — a write still waiting when the turn is stopped is not made", async () => {
  const core = await open();
  try {
    prompt(core, "alpha", [NOTE]);
    const ap = await asked(core, "alpha");
    core.agents.cancel("alpha");
    await idle(core, "alpha");
    assert.equal(core.store.getApproval(ap.id)!.status, "cancelled");
    assert.equal(fs.existsSync(file(core, "alpha", "notes.txt")), false);
  } finally {
    await core.close();
  }
});

test("edits: ask — an edit the agent asked about is not asked about again when it is written", async () => {
  const core = await open();
  try {
    prompt(core, "alpha", [{ edit: { path: "src/pricing.ts", find: LINE2, replace: CAPPED, ask: true } }]);
    await core.handlers()["approvals.resolve"]({ id: (await asked(core, "alpha")).id });
    await idle(core, "alpha");
    assert.match(fs.readFileSync(file(core, "alpha", "src/pricing.ts"), "utf8"), /Math\.max/);
    assert.equal(approvals(core), 1);
  } finally {
    await core.close();
  }
});

test("edits: ask — one approval covers one write of that file, not the next one", async () => {
  const core = await open();
  try {
    prompt(core, "alpha", [{ edit: { path: "src/pricing.ts", find: LINE2, replace: CAPPED, ask: true } }, { write: { path: "src/pricing.ts", content: "" } }]);
    await core.handlers()["approvals.resolve"]({ id: (await asked(core, "alpha")).id });
    await waitFor(() => approvals(core) === 2, "second approval");
    await core.handlers()["approvals.resolve"]({ id: (await asked(core, "alpha")).id, reject: true });
    await idle(core, "alpha");
    assert.match(fs.readFileSync(file(core, "alpha", "src/pricing.ts"), "utf8"), /Math\.max/, "the second write was refused");
  } finally {
    await core.close();
  }
});

test("edits: ask — \"always allow\" on an edit holds for direct writes, until the policy is set again", async () => {
  const core = await open();
  try {
    prompt(core, "alpha", [{ edit: { path: "src/pricing.ts", find: LINE2, replace: CAPPED, ask: true } }, NOTE]);
    await core.handlers()["approvals.resolve"]({ id: (await asked(core, "alpha")).id, optionId: "always" });
    await idle(core, "alpha");
    assert.ok(fs.existsSync(file(core, "alpha", "notes.txt")));
    assert.equal(approvals(core), 1);

    core.agents.setPolicy("alpha", { edits: "ask" });
    prompt(core, "alpha", [{ write: { path: "more.txt", content: "x\n" } }]);
    assert.equal((await asked(core, "alpha")).title, "Write more.txt");
  } finally {
    await core.close();
  }
});

test("edits: ask — after the wait, the write is checked against the policy as it is then", async () => {
  const core = await open();
  try {
    prompt(core, "alpha", [NOTE]);
    const ap = await asked(core, "alpha");
    core.agents.setPolicy("alpha", { writable: ["src/**"] });
    await core.handlers()["approvals.resolve"]({ id: ap.id });
    await idle(core, "alpha");
    assert.equal(fs.existsSync(file(core, "alpha", "notes.txt")), false);
    assert.match(core.store.getAgent("alpha")!.lastMessage ?? "", /notes\.txt is not writable by policy/);
  } finally {
    await core.close();
  }
});

test("edits: ask — lines another agent took during the wait are not overwritten", async () => {
  const core = await open();
  try {
    await core.agents.add({ preset: "mock", id: "beta", name: "Beta", start: true });
    prompt(core, "alpha", [{ edit: { path: "src/pricing.ts", find: LINE2, replace: CAPPED } }]);
    const ap = await asked(core, "alpha");
    prompt(core, "beta", [{ edit: { path: "src/pricing.ts", find: LINE2, replace: "return total * (1 - percent / 100);" } }]);
    await idle(core, "beta");
    await core.refreshOwnership();
    await core.handlers()["approvals.resolve"]({ id: ap.id });
    await waitFor(() => /Synapse stopped your edit to src\/pricing\.ts: Beta is changing lines/.test(core.store.getAgent("alpha")!.lastMessage ?? ""), "refusal", 30_000);
    assert.doesNotMatch(fs.readFileSync(file(core, "alpha", "src/pricing.ts"), "utf8"), /Math\.max/);
  } finally {
    await core.close();
  }
});

test("an overlapping edit the person allowed is written", async () => {
  const core = await SynapseCore.open({ workspace: makeRepo(SHOP), ephemeral: true });
  try {
    await core.agents.add({ preset: "mock", id: "alpha", name: "Alpha", start: true });
    await core.agents.add({ preset: "mock", id: "beta", name: "Beta", start: true });
    prompt(core, "alpha", [{ edit: { path: "src/pricing.ts", find: LINE2, replace: CAPPED } }]);
    await idle(core, "alpha");
    await core.refreshOwnership();
    const again = { path: "src/pricing.ts", find: LINE2, replace: "return total * (1 - percent / 100);" };
    prompt(core, "beta", [{ edit: again }]); // refused once, with the reason
    await idle(core, "beta");
    prompt(core, "beta", [{ edit: { ...again, ask: true } }]);
    const ap = await asked(core, "beta");
    assert.match(ap.title, /^Overlaps Alpha's lines/);
    await core.handlers()["approvals.resolve"]({ id: ap.id });
    await idle(core, "beta");
    assert.match(fs.readFileSync(file(core, "beta", "src/pricing.ts"), "utf8"), /1 - percent \/ 100/);
  } finally {
    await core.close();
  }
});
