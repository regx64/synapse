import { test } from "node:test";
import assert from "node:assert/strict";
import { SynapseCore } from "../src/index.js";
import { SHOP, makeRepo, write } from "../src/testing.js";
import { debounce } from "../src/util.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("debounce with a longest wait: calls that never pause still run it, a pause runs it once", async () => {
  const ran: number[] = [];
  const f = debounce((n: number) => void ran.push(n), 100, 300);
  for (let n = 1; n <= 16; n++) {
    f(n);
    await sleep(50);
  }
  assert.ok(ran.length >= 1, "ran while the calls kept coming");
  assert.ok(ran.length <= 4, `at most once per longest wait, ran ${ran.length} times`);
  await sleep(250);
  assert.equal(ran.at(-1), 16, "the last call is never lost");

  const before = ran.length;
  f(17);
  f(18);
  await sleep(500);
  assert.deepEqual(ran.slice(before), [18], "two calls and a pause: one run, not a second one at the longest wait");

  f(19);
  f.cancel();
  await sleep(500);
  assert.equal(ran.at(-1), 18, "cancel drops the waiting run");
});

test("a conflict is reported while an agent keeps editing, not only once it pauses", async () => {
  const core = await SynapseCore.open({ workspace: makeRepo(SHOP), ephemeral: true });
  try {
    const a = await core.agents.add({ preset: "mock", id: "alpha", name: "Alpha" });
    const b = await core.agents.add({ preset: "mock", id: "beta", name: "Beta" });
    const edit = (n: number) => SHOP["src/pricing.ts"].replace("toFixed(2)", `toFixed(${n})`);
    assert.notEqual(edit(3), SHOP["src/pricing.ts"], "the edit changes the file");
    write(a.worktree.path, "src/pricing.ts", edit(3));
    await core.ownership.refresh("alpha");

    // Beta edits the same function every 50 ms, without a pause, for up to 5 seconds.
    let seen = false;
    for (let i = 0; i < 100 && !seen; i++) {
      write(b.worktree.path, "src/pricing.ts", edit(4 + (i % 5)));
      core.scheduleRefresh("beta");
      await sleep(50);
      seen = core.store.getConflicts().some((c) => c.kind === "same-symbol");
    }
    assert.ok(seen, "the conflict shows up while beta is still editing");
  } finally {
    await core.close();
  }
});
