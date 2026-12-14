import { test } from "node:test";
import assert from "node:assert/strict";
import { AGENT_COLORS, migrateAgentColor } from "../src/util.js";
import { listPresets } from "../src/presets.js";

const grey = (c: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  // The UI's greys lean slightly cool, like its text greys: channels within 12 of each other.
  return Math.max(r!, g!, b!) - Math.min(r!, g!, b!) <= 12;
};

test("agents are told apart in greys; the first four differ in brightness", () => {
  assert.ok(AGENT_COLORS.every(grey), "black and white");
  assert.equal(new Set(AGENT_COLORS).size, AGENT_COLORS.length);
  const lum = AGENT_COLORS.slice(0, 4).map((c) => parseInt(c.slice(1, 3), 16));
  for (let i = 1; i < lum.length; i++) assert.ok(Math.abs(lum[i]! - lum[i - 1]!) >= 0x18, `agents ${i - 1} and ${i} differ in brightness`);
  for (const p of listPresets({} as never)) if (p.color) assert.ok(grey(p.color), `${p.id}'s colour is a grey`);
});

test("agents saved with the earlier colours get their grey", () => {
  assert.equal(migrateAgentColor("#FF7A66"), AGENT_COLORS[0]);
  assert.equal(migrateAgentColor("#3ddbb4"), AGENT_COLORS[1]);
  assert.equal(migrateAgentColor("#123456"), "#123456", "a colour someone chose stays");
});

test("the person sets an agent's color and icon; null puts the defaults back; bad values are refused", async () => {
  const { SynapseCore } = await import("../src/index.js");
  const { SHOP, makeRepo } = await import("../src/testing.js");
  const repo = makeRepo(SHOP);
  const core = await SynapseCore.open({ workspace: repo });
  try {
    const a = await core.agents.add({ preset: "mock", id: "alpha", name: "Alpha" });
    assert.ok(AGENT_COLORS.includes(a.color) || a.color === "#8b8b94", "a grey by default");
    assert.equal(a.icon, undefined, "a dot by default");
    const set = core.handlers()["agents.setAppearance"];
    let x = await set({ id: "alpha", color: "#FF7A66", icon: "star" });
    assert.equal(x.color, "#ff7a66");
    assert.equal(x.icon, "star");
    x = await set({ id: "alpha", icon: "dot" });
    assert.equal(x.icon, undefined, "dot is the default mark");
    x = await set({ id: "alpha", color: null });
    assert.ok(AGENT_COLORS.includes(x.color), "back to a grey");
    await assert.rejects(async () => set({ id: "alpha", color: "red" }), /#rrggbb/);
    await assert.rejects(async () => set({ id: "alpha", icon: "unicorn" as never }), /Unknown icon/);
    await assert.rejects(core.agents.add({ preset: "mock", id: "beta", color: "blue" }), /#rrggbb/);
    await set({ id: "alpha", color: "#5b9dff", icon: "hexagon" });
  } finally {
    await core.close();
  }
  // Kept across restarts.
  const again = await SynapseCore.open({ workspace: repo });
  try {
    const a = again.store.getAgent("alpha")!;
    assert.equal(a.color, "#5b9dff");
    assert.equal(a.icon, "hexagon");
  } finally {
    await again.close();
  }
  // State saved before the UI went black and white: its default colours become greys, once.
  const fs = await import("node:fs");
  const path = await import("node:path");
  const file = path.join(repo, ".synapse", "state.json");
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  saved.version = 1;
  fs.writeFileSync(file, JSON.stringify(saved));
  const old = await SynapseCore.open({ workspace: repo });
  try {
    assert.equal(old.store.getAgent("alpha")!.color, "#d4d4d8", "the old default blue is now its grey");
  } finally {
    await old.close();
  }
});
