import { test } from "node:test";
import assert from "node:assert/strict";
import { SynapseCore } from "../src/index.js";
import { makeRepo, trustRepo, waitFor } from "../src/testing.js";

const FILES = {
  "src/pricing.js": "exports.applyDiscount = (total, percent) => total - (total * percent) / 100;\n",
  "src/cart.js": "exports.total = (items) => items.reduce((a, b) => a + b, 0);\n",
  "test.js": [
    'const cart = require("./src/cart");',
    'const pricing = require("./src/pricing");',
    "if (pricing.applyDiscount(100, 10, 50) !== 90) process.exit(1);",
    "if (cart.checkout && cart.checkout(100) !== 90) { console.error('checkout(100) gave', cart.checkout(100)); process.exit(1); }",
    "",
  ].join("\n"),
  "synapse.config.json": JSON.stringify({ testCommand: "node test.js" }),
};

async function turn(core: SynapseCore, id: string, steps: unknown[]) {
  core.agents.prompt(id, JSON.stringify({ steps }));
  await waitFor(() => (core.store.getAgent(id)!.status === "idle" ? true : undefined), `${id}'s turn`, 30_000);
}

test("work that passes its tests separately and fails together is a conflict", async () => {
  const repo = makeRepo(FILES);
  await trustRepo(repo);
  const core = await SynapseCore.open({ workspace: repo, ephemeral: true });
  try {
    await core.agents.add({ preset: "mock", id: "alpha", name: "Alpha", start: true });
    await core.agents.add({ preset: "mock", id: "beta", name: "Beta", start: true });
    // Alpha: applyDiscount takes a required cap (no cap: NaN). Its own tests pass.
    await turn(core, "alpha", [{ write: { path: "src/pricing.js", content: "exports.applyDiscount = (total, percent, cap) => total - Math.min((total * percent) / 100, cap);\n" } }]);
    await waitFor(() => (core.store.getAgent("alpha")!.tests?.status === "passed" ? true : undefined), "alpha's tests", 30_000);
    // Beta: a new caller without a cap, in another file. Its own tests pass; merged as text, cleanly.
    await turn(core, "beta", [{ write: { path: "src/cart.js", content: 'const { applyDiscount } = require("./pricing");\nexports.total = (items) => items.reduce((a, b) => a + b, 0);\nexports.checkout = (total) => applyDiscount(total, 10);\n' } }]);
    await waitFor(() => (core.store.getAgent("beta")!.tests?.status === "passed" ? true : undefined), "beta's tests", 30_000);
    const c = await waitFor(() => core.store.getConflicts().find((x) => x.kind === "combined-tests"), "combined conflict", 60_000);
    assert.deepEqual(c.agents, ["alpha", "beta"]);
    assert.equal(c.severity, "error");
    assert.match(c.output ?? "", /checkout\(100\) gave NaN/);
    assert.ok(!core.store.getConflicts().some((x) => x.kind === "text-conflict"), "it merges cleanly as text");
  } finally {
    await core.close();
  }
});
