#!/usr/bin/env node
// Experiment E2: two real agents given overlapping tasks at the same time,
// with Synapse stopping overlapping edits ("claims": "refuse") and without
// ("off"). Both tasks change the same function and the same test file.
//
// Each run: both tasks start together; when both agents have finished their
// turns, the merge queue merges A's work, then B's (B is told when A's lines
// are free and moved onto the merged code, with claims on). Recorded: whether
// each agent's work merged, whether the tests pass on main afterwards, how
// many edits were stopped, how many times the person was asked, and how long
// it took.
//
//   node bench/live-claims/run.mjs [--runs 3] [--modes refuse,off] [--out results.json]
//
// Needs `npm run build`, Gemini CLI on PATH, and a Gemini API key the
// environment supplies (GEMINI_API_KEY, or a proxy that adds it).
import * as fs from "node:fs";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const { SynapseCore } = await import(path.join(root, "packages/core/dist/src/index.js"));
const { makeRepo } = await import(path.join(root, "packages/core/dist/src/testing.js"));

const args = process.argv.slice(2);
const opt = (name, def) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : def);
const runs = Number(opt("runs", "3"));
const modes = opt("modes", "refuse,off").split(",");
const outFile = opt("out", undefined);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms, what) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(1000);
  }
  throw new Error(`timed out: ${what}`);
}

const FILES = {
  "src/pricing.js": "function applyDiscount(total, percent) {\n  return total - (total * percent) / 100;\n}\n\nmodule.exports = { applyDiscount };\n",
  "src/cart.js": 'const { applyDiscount } = require("./pricing");\n\nfunction checkout(items, percent) {\n  const total = items.reduce((a, b) => a + b, 0);\n  return applyDiscount(total, percent);\n}\n\nmodule.exports = { checkout };\n',
  "test.js": 'const assert = require("assert");\nconst { applyDiscount } = require("./src/pricing");\nconst { checkout } = require("./src/cart");\n\nassert.strictEqual(applyDiscount(100, 10), 90);\nassert.strictEqual(checkout([50, 50], 10), 90);\nconsole.log("ok");\n',
  "package.json": JSON.stringify({ name: "shop", private: true, scripts: { test: "node test.js" } }, null, 2) + "\n",
};
const TASKS = {
  a: {
    title: "Add a discount cap",
    description: "In src/pricing.js, give applyDiscount a third parameter `cap`: the largest amount the discount may take off (default: no limit). Add assertions for it to test.js. `node test.js` must pass. Do not change other files.",
  },
  b: {
    title: "Validate the discount percent",
    description: "In src/pricing.js, make applyDiscount throw a RangeError when percent is below 0 or above 100. Add assertions for it to test.js. `node test.js` must pass. Do not change other files.",
  },
};

async function run(mode, i) {
  const repo = makeRepo({ ...FILES, "synapse.config.json": JSON.stringify({ testCommand: "node test.js", claims: mode, testsCombined: false }) });
  const core = await SynapseCore.open({ workspace: repo, ephemeral: true });
  const t0 = Date.now();
  const r = { mode, run: i, merged: { a: false, b: false }, testsPassOnMain: false, stopped: 0, asked: 0, turns: { a: 0, b: 0 }, seconds: 0, notes: [] };
  const turnsSeen = { a: 0, b: 0 };
  const watcher = setInterval(() => {
    // The person, in this experiment, declines what Synapse asks about overlapping lines.
    for (const ap of core.store.listApprovals().filter((x) => x.status === "pending")) {
      const overlap = /^Overlaps /.test(ap.title);
      if (overlap) r.asked++;
      core.agents.resolveApproval(ap.id, undefined, overlap);
    }
  }, 1000);
  const stop = () => clearInterval(watcher);
  try {
    const env = { GEMINI_API_KEY: process.env.GEMINI_API_KEY || "AIzaSyPLACEHOLDER-the-proxy-adds-the-key" };
    const policy = { edits: "allow", network: "deny", otherwise: "allow", commands: { allow: ["node *", "npm test", "npm run *", "ls *", "cat *"], deny: [] } };
    for (const id of ["a", "b"]) await core.agents.add({ preset: "gemini", id, name: id === "a" ? "Alpha" : "Beta", env, policy, start: true });
    await until(() => core.store.listAgents().every((a) => a.status === "idle"), 180_000, "agents to start");
    const h = core.handlers();
    const tasks = {};
    for (const id of ["a", "b"]) {
      tasks[id] = await h["tasks.create"]({ title: TASKS[id].title, description: TASKS[id].description, agentId: id });
    }
    for (const id of ["a", "b"]) await h["tasks.start"]({ id: tasks[id].id });
    const idle = (id) => core.store.getAgent(id).status === "idle";
    const turnEnded = (id) => (core.store.getAgent(id).turn?.endedAt ? 1 : 0);
    await sleep(3000);
    await until(() => idle("a") && idle("b"), 900_000, "both turns");
    r.turns.a = 1;
    r.turns.b = 1;
    // A's work first, then B's (with claims, B is moved onto A's merged work and continues).
    const qa = await h["queue.add"]({ agentId: "a", taskId: tasks.a.id });
    await until(() => ["merged", "failed"].includes(core.store.listQueue().find((e) => e.id === qa.id).status), 600_000, "A merged");
    const ea = core.store.listQueue().find((e) => e.id === qa.id);
    r.merged.a = ea.status === "merged";
    if (!r.merged.a) r.notes.push(`A not merged: ${ea.error}`);
    // B may be told its lines are free and take another turn.
    await sleep(8000);
    if (!idle("b")) {
      r.turns.b++;
      await until(() => idle("b"), 900_000, "B's follow-up");
    }
    await core.refreshOwnership("b");
    const qb = await h["queue.add"]({ agentId: "b", taskId: tasks.b.id });
    await until(() => ["merged", "failed"].includes(core.store.listQueue().find((e) => e.id === qb.id).status), 600_000, "B merged");
    const eb = core.store.listQueue().find((e) => e.id === qb.id);
    r.merged.b = eb.status === "merged";
    if (!r.merged.b) r.notes.push(`B not merged: ${(eb.error || "").split("\n")[0]}`);
    try {
      execFileSync("node", ["test.js"], { cwd: repo, stdio: "pipe" });
      r.testsPassOnMain = true;
    } catch {
      r.testsPassOnMain = false;
    }
    r.stopped = core.store.listAudit(undefined, 1000).filter((e) => e.rule === "claim" && e.outcome === "denied").length;
    r.mainLog = execFileSync("git", ["log", "--oneline"], { cwd: repo, encoding: "utf8" }).trim().split("\n");
    void turnsSeen;
    void turnEnded;
  } catch (err) {
    r.notes.push(`error: ${err.message}`);
  } finally {
    stop();
    r.seconds = Math.round((Date.now() - t0) / 1000);
    await core.close().catch(() => {});
  }
  return r;
}

const results = [];
for (let i = 1; i <= runs; i++) {
  for (const mode of modes) {
    const r = await run(mode, i);
    results.push(r);
    console.log(JSON.stringify(r));
    if (outFile) fs.writeFileSync(outFile, JSON.stringify(results, null, 2) + "\n");
  }
}
for (const mode of modes) {
  const rs = results.filter((r) => r.mode === mode);
  const both = rs.filter((r) => r.merged.a && r.merged.b).length;
  const pass = rs.filter((r) => r.testsPassOnMain).length;
  console.log(`${mode}: ${rs.length} runs, both merged ${both}, tests pass on main ${pass}, stopped ${rs.reduce((s, r) => s + r.stopped, 0)}, asked ${rs.reduce((s, r) => s + r.asked, 0)}, median ${rs.map((r) => r.seconds).sort((x, y) => x - y)[Math.floor(rs.length / 2)]}s`);
}
