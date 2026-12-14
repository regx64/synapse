import { test } from "node:test";
import assert from "node:assert/strict";
import { SynapseCore } from "../src/index.js";
import { SHOP, makeRepo, waitFor } from "../src/testing.js";

test("an agent's text before and after a tool call reads as separate paragraphs", async () => {
  const core = await SynapseCore.open({ workspace: makeRepo(SHOP), ephemeral: true });
  try {
    await core.agents.add({ preset: "mock", id: "alpha", name: "Alpha", start: true });
    const steps = [{ stream: "I'll add the file." }, { write: { path: "src/new.ts", content: "export {};\n" } }, { stream: "Done, " }, { stream: "the file is there." }];
    core.agents.prompt("alpha", JSON.stringify({ steps }));
    await waitFor(() => (core.store.getAgent("alpha")!.status === "idle" ? true : undefined), "turn end");
    assert.equal(core.store.getAgent("alpha")!.lastMessage, "I'll add the file.\n\nDone, the file is there.");
  } finally {
    await core.close();
  }
});
