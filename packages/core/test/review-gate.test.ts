import { test } from "node:test";
import assert from "node:assert/strict";
import { SynapseCore } from "../src/index.js";
import { SHOP, gitOut, makeRepo, write } from "../src/testing.js";

const FILES = {
  ...SHOP,
  "synapse.config.json": JSON.stringify({ testCommand: "node -e \"process.exit(0)\"", testsAfterTurn: false, testsCombined: false }),
};

test("a review whose testCommand did not run because it is untrusted does not merge without force", async () => {
  const repo = makeRepo(FILES);
  const core = await SynapseCore.open({ workspace: repo, ephemeral: true });
  try {
    const a = await core.agents.add({ preset: "mock", id: "alpha", name: "Alpha" });
    write(a.worktree.path, "src/tax.ts", "export const rate = 0.1;\n");
    await core.refreshOwnership();
    const h = core.handlers();
    const base = gitOut(repo, "rev-parse", "main");

    const r = await h["review.prepare"]({ agents: ["alpha"] });
    assert.equal(r.status, "ready");
    assert.equal(r.tests, undefined);
    assert.equal(r.testsUntrusted, true);
    await assert.rejects(async () => h["review.merge"]({ id: r.id }), /not trusted yet/);
    assert.equal(gitOut(repo, "rev-parse", "main"), base, "nothing merged");

    // Merge queue: the same gate, so untested work is not merged on its own.
    const q = await h["queue.add"]({ agentId: "alpha" });
    const status = () => core.store.getQueueEntry(q.id)!.status;
    for (let i = 0; i < 300 && (status() === "queued" || status() === "merging"); i++) await new Promise((res) => setTimeout(res, 100));
    assert.equal(status(), "failed");
    assert.match(core.store.getQueueEntry(q.id)!.error!, /not trusted yet/);
    assert.equal(gitOut(repo, "rev-parse", "main"), base, "the queue merged nothing");

    const forced = await h["review.merge"]({ id: r.id, force: true });
    assert.equal(forced.status, "merged");
  } finally {
    await core.close();
  }
});

test("no testCommand, or asking for no tests, does not need force", async () => {
  for (const [files, runTests] of [[{ ...SHOP }, true], [FILES, false]] as const) {
    const repo = makeRepo(files);
    const core = await SynapseCore.open({ workspace: repo, ephemeral: true });
    try {
      const a = await core.agents.add({ preset: "mock", id: "alpha", name: "Alpha" });
      write(a.worktree.path, "src/tax.ts", "export const rate = 0.1;\n");
      await core.refreshOwnership();
      const h = core.handlers();
      const r = await h["review.prepare"]({ agents: ["alpha"], runTests });
      assert.equal(r.testsUntrusted, undefined);
      assert.equal((await h["review.merge"]({ id: r.id })).status, "merged");
    } finally {
      await core.close();
    }
  }
});
