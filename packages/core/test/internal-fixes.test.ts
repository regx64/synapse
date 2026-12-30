import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { SynapseCore } from "../src/index.js";
import { listPresets } from "../src/presets.js";
import { SHOP, makeRepo, waitFor } from "../src/testing.js";

const mock = listPresets({}).find((p) => p.id === "mock")!;

function script(turns: unknown[][]): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "synapse-script-")), "script.json");
  fs.writeFileSync(file, JSON.stringify({ turns: turns.map((steps) => ({ steps })) }));
  return file;
}

test("stopping an agent in the middle of a task frees it: the task goes back to to-do, a new task can start, waiters are let go", async () => {
  const core = await SynapseCore.open({ workspace: makeRepo(SHOP), ephemeral: true });
  try {
    await core.agents.add({ preset: "mock", id: "alpha", name: "Alpha", args: [...mock.args, "--script", script([[{ sleep: 5000 }, { say: "done" }], [{ say: "next" }]])], start: true });
    const h = core.handlers();
    const t = await h["tasks.create"]({ title: "Long task", agentId: "alpha" });
    await h["tasks.start"]({ id: t.id });
    await waitFor(() => (core.store.getAgent("alpha")!.status === "working" ? true : undefined), "working");
    const started = Date.now();
    const waited = core.agents.waitForTurnEnd("alpha", 10_000);
    await core.agents.stop("alpha");
    assert.equal(await waited, true, "the turn's waiters are let go when the agent stops");
    assert.ok(Date.now() - started < 5000, "at once, not at the timeout");
    await waitFor(() => (core.store.getTask(t.id)!.status === "todo" ? true : undefined), "task back to to-do");
    assert.equal(core.store.getAgent("alpha")!.currentTaskId, undefined);
    // The agent can take new work after a restart.
    await core.agents.start("alpha");
    const t2 = await h["tasks.create"]({ title: "Next task", agentId: "alpha" });
    await h["tasks.start"]({ id: t2.id });
    assert.equal(core.store.getTask(t2.id)!.status, "in_progress");
  } finally {
    await core.close();
  }
});

test("a permission request for a path outside the agent's worktree is denied, relative or not", async () => {
  const core = await SynapseCore.open({ workspace: makeRepo(SHOP), ephemeral: true });
  try {
    await core.agents.add({ preset: "mock", id: "alpha", name: "Alpha" });
    const edit = (p: string) => core.agents.evaluate("alpha", { toolKind: "edit", path: p });
    assert.equal(edit("src/pricing.ts").decision, "allow");
    assert.equal(edit("./src/../src/pricing.ts").decision, "allow", "still inside");
    // The worktree is <repo>/.synapse/worktrees/alpha: three levels up is the person's own checkout.
    assert.deepEqual(edit("../../../src/pricing.ts"), { decision: "deny", rule: "outside the agent's worktree" });
    assert.equal(edit("../../core.json").decision, "deny");
    assert.equal(edit("~/.bashrc").decision, "deny");
    assert.equal(core.agents.evaluate("alpha", { toolKind: "read", path: "../beta/src/pricing.ts" }).decision, "deny", "another agent's worktree");
  } finally {
    await core.close();
  }
});

test("a closed core leaves the state file alone, also when work it had under way ends later", async () => {
  const repo = makeRepo(SHOP);
  const file = path.join(repo, ".synapse", "state.json");
  const core = await SynapseCore.open({ workspace: repo });
  const task = await core.handlers()["tasks.create"]({ title: "Long task" });
  await core.close();
  assert.match(fs.readFileSync(file, "utf8"), /Long task/, "closing saves the state");
  fs.writeFileSync(file, "the next core's state");
  // What the end of an agent's turn does, when its git calls outlast the close.
  core.store.putTask({ ...core.store.getTask(task.id)!, status: "todo" });
  await new Promise((r) => setTimeout(r, 400)); // changes are saved 200 ms later
  assert.equal(fs.readFileSync(file, "utf8"), "the next core's state");
});

test("after a restart no agent is still on a task, and a damaged state file does not keep Synapse from starting", async () => {
  const repo = makeRepo(SHOP);
  let core = await SynapseCore.open({ workspace: repo });
  try {
    await core.agents.add({ preset: "mock", id: "alpha", name: "Alpha", args: [...mock.args, "--script", script([[{ sleep: 5000 }]])], start: true });
    const h = core.handlers();
    const t = await h["tasks.create"]({ title: "Long task", agentId: "alpha" });
    await h["tasks.start"]({ id: t.id });
    core.store.flush();
  } finally {
    await core.close();
  }
  core = await SynapseCore.open({ workspace: repo });
  try {
    assert.equal(core.store.getAgent("alpha")!.currentTaskId, undefined);
    assert.equal(core.store.listTasks()[0]!.status, "todo");
  } finally {
    await core.close();
  }
  fs.writeFileSync(path.join(repo, ".synapse", "state.json"), "{ not json");
  const logs: string[] = [];
  core = await SynapseCore.open({ workspace: repo, log: (m) => logs.push(m) });
  try {
    assert.equal(core.store.listAgents().length, 0);
    assert.ok(logs.some((m) => /saved state could not be read/.test(m)));
    assert.ok(fs.readdirSync(path.join(repo, ".synapse")).some((f) => f.startsWith("state.json.damaged-")), "the damaged file is kept aside");
  } finally {
    await core.close();
  }
});
