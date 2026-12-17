import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { SynapseCore } from "../src/index.js";
import { listPresets } from "../src/presets.js";
import { SHOP, makeRepo, waitFor } from "../src/testing.js";

// What a refused agent is told, from the refusal to the moment the lines are
// free (experiment E2b: the refused agent left its own task for the other's).

const mock = listPresets({}).find((p) => p.id === "mock")!;
const LINE2 = "return total - (total * percent) / 100;";
const SIG = "export function applyDiscount(total: number, percent: number): number {";
// One line at a time: on Windows the files are checked out with CRLF line endings.
// Line 1 touches the line Beta changes (line 2), so the edit is refused.
const CAP = {
  edit: {
    path: "src/pricing.ts",
    find: SIG,
    replace: "export function applyDiscount(total: number, percent: number, cap = Infinity): number {",
    ask: true,
  },
};

/** A mock agent whose plain-text prompts (tasks, guidance) play these scripted turns in order. */
async function addMock(core: SynapseCore, id: string, turns?: unknown[][]) {
  const args = [...mock.args];
  if (turns) {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "synapse-script-")), "script.json");
    fs.writeFileSync(file, JSON.stringify({ turns: turns.map((steps) => ({ steps })) }));
    args.push("--script", file);
  }
  return core.agents.add({ preset: "mock", id, name: id[0]!.toUpperCase() + id.slice(1), args, start: true });
}

const idle = (core: SynapseCore, id: string) => waitFor(() => (core.store.getAgent(id)!.status === "idle" ? true : undefined), `${id} idle`, 30_000);
const prompts = (core: SynapseCore, id: string) =>
  core.transcripts
    .list(id)
    .filter((e) => e.kind === "prompt")
    .map((e) => e.text);

test("a refused agent keeps its task: told by Synapse with its own task, the task waits, and the lines-free message sends it back to it", async () => {
  const core = await SynapseCore.open({ workspace: makeRepo(SHOP), ephemeral: true });
  try {
    // Alpha: tries the cap edit (refused), then waits, then finishes once the lines are free.
    await addMock(core, "alpha", [[CAP, { sleep: 3000 }, { say: "edited" }], [{ say: "Nothing else to do outside those lines; waiting." }], [{ say: "Cap added." }]]);
    await addMock(core, "beta");
    const h = core.handlers();
    // Beta is changing line 2 first.
    core.agents.prompt("beta", JSON.stringify({ steps: [{ edit: { path: "src/pricing.ts", find: LINE2, replace: "if (percent < 0 || percent > 100) throw new RangeError(\"percent\"); return total - (total * percent) / 100;" } }] }));
    await idle(core, "beta");
    await core.refreshOwnership();

    const t = await h["tasks.create"]({ title: "Add a discount cap", description: "Give applyDiscount a third parameter cap.", agentId: "alpha" });
    await h["tasks.start"]({ id: t.id });
    await waitFor(() => (prompts(core, "alpha").length >= 2 && core.store.getAgent("alpha")!.status === "idle" ? true : undefined), "refusal and follow-up turn", 30_000);

    // The refusal comes from Synapse, not the person, and names Alpha's own task.
    const told = prompts(core, "alpha")[1]!;
    assert.match(told, /Synapse stopped your edit to src\/pricing\.ts: Beta is changing lines/);
    assert.doesNotMatch(told, /The person interrupted|Guidance from the person/);
    assert.match(told, /Your own task has not changed: "Add a discount cap"/);
    // The interrupted turn's request is given again, in case the agent lost it.
    assert.match(told, /What you were asked in the interrupted turn/);
    assert.match(told, /Give applyDiscount a third parameter cap\./);

    // Waiting for the lines is not finishing: the task stays in progress, still Alpha's.
    assert.equal(core.store.getTask(t.id)!.status, "in_progress");
    assert.equal(core.store.getAgent("alpha")!.currentTaskId, t.id);

    // Beta's work is merged: Alpha is moved onto it and sent back to its own task.
    const q = await h["queue.add"]({ agentId: "beta" });
    await waitFor(() => (core.store.listQueue().find((e) => e.id === q.id)!.status === "merged" ? true : undefined), "beta merged", 60_000);
    await waitFor(() => (prompts(core, "alpha").length >= 3 ? true : undefined), "lines-free message", 30_000);
    const free = prompts(core, "alpha")[2]!;
    assert.match(free, /are free now/);
    assert.match(free, /Read src\/pricing\.ts again before you edit it/);
    assert.match(free, /Go back to your own task "Add a discount cap"/);
    assert.match(free, /Give applyDiscount a third parameter cap\./);
    // The conversation view shows these as Synapse's messages, not the person's.
    const entries = core.transcripts.list("alpha");
    assert.ok(entries.some((e) => e.kind === "guidance" && e.by === "synapse" && /Synapse stopped your edit/.test(e.text)));
    const freeEntry = entries.find((e) => e.kind === "prompt" && /are free now/.test(e.text))!;
    assert.equal(freeEntry.by, "synapse");
    assert.equal(freeEntry.taskId, undefined, "shown as Synapse's message, not as the task card");

    // When that turn ends, the task is done as usual.
    await waitFor(() => (core.store.getTask(t.id)!.status === "review" ? true : undefined), "task in review", 30_000);
    assert.equal(core.store.getAgent("alpha")!.currentTaskId, undefined);
  } finally {
    await core.close();
  }
});

test("when the person says no to an overlapping edit, the agent is told why", async () => {
  const core = await SynapseCore.open({ workspace: makeRepo(SHOP), ephemeral: true });
  try {
    await addMock(core, "alpha");
    await addMock(core, "beta");
    core.agents.prompt("beta", JSON.stringify({ steps: [{ edit: { path: "src/pricing.ts", find: LINE2, replace: "return Math.max(0, total - (total * percent) / 100);" } }] }));
    await idle(core, "beta");
    await core.refreshOwnership();
    // First try: refused with the reason. Second try at the same lines: the person is asked.
    core.agents.prompt("alpha", JSON.stringify({ steps: [CAP] }));
    await waitFor(() => (prompts(core, "alpha").length >= 2 && core.store.getAgent("alpha")!.status === "idle" ? true : undefined), "refused", 30_000);
    core.agents.prompt("alpha", JSON.stringify({ steps: [CAP, { sleep: 200 }] }));
    const ap = await waitFor(() => core.store.listApprovals().find((x) => x.status === "pending" && x.agentId === "alpha"), "asked", 30_000);
    assert.match(ap.title, /^Overlaps Beta's lines/);
    core.agents.resolveApproval(ap.id, undefined, true);
    await waitFor(() => (prompts(core, "alpha").some((p) => /The person said no to your edit of src\/pricing\.ts/.test(p)) ? true : undefined), "told why", 30_000);
    const why = prompts(core, "alpha").find((p) => /The person said no/.test(p))!;
    assert.match(why, /Beta is changing those lines/);
    assert.match(why, /Synapse tells you when they are free/);
  } finally {
    await core.close();
  }
});
