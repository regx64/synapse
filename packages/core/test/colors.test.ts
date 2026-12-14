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
