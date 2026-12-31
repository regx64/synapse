#!/usr/bin/env node
// Experiment E2: two real agents given overlapping tasks at the same time,
// with Synapse stopping overlapping edits ("claims": "refuse"), with Synapse
// but without stopping them ("off"), and with no tool at all ("none": both
// agents run Gemini CLI on their own, in one shared folder). Both tasks
// change the same function and the same test file. The outcome is judged by
// hidden checks (checks.mjs), written before the runs, on the code that ends
// up on main (or in the shared folder).
//
// Each run: both tasks start together; when both agents have finished their
// turns, the merge queue merges what has changes; an agent that was stopped
// is told when the lines are free (and moved onto the merged code) and takes
// another turn, whose work is merged in turn. Recorded: whether
// each agent's work merged, whether the tests pass on main afterwards, how
// many edits were stopped, how many times the person was asked, and how long
// it took.
//
//   node bench/live-claims/run.mjs [--agent gemini|claude] [--runs 3] [--modes refuse,off,none] [--pause 150] [--out results.json] [--resume] [--alternate] [--dump dir]
//
// Needs `npm run build`, and for --agent gemini (default) Gemini CLI on PATH
// and a Gemini API key the environment supplies (GEMINI_API_KEY, or a proxy
// that adds it); for --agent claude, ANTHROPIC_API_KEY, the Claude CLI on
// PATH for the "none" arm (on Windows the native claude.exe, not an npm
// claude.cmd), and npx (the Claude preset runs its ACP adapter).
// Models: E2_MODEL_A, E2_MODEL_B.
import * as fs from "node:fs";
import * as path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const { SynapseCore } = await import(path.join(root, "packages/core/dist/src/index.js"));
const { makeRepo, trustRepo } = await import(path.join(root, "packages/core/dist/src/testing.js"));
const { hiddenChecks } = await import(path.join(root, "bench/live-claims/checks.mjs"));
const { findOnPath } = await import(path.join(root, "packages/core/dist/src/setup.js"));

const args = process.argv.slice(2);
const opt = (name, def) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : def);
const runs = Number(opt("runs", "3"));
const modes = opt("modes", "refuse,off,none").split(",");
const outFile = opt("out", undefined);
// --dump <dir>: keep each run's transcripts, audit log, approvals and queue, to see why a run went as it did.
const dumpDir = opt("dump", undefined);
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

const AGENT = opt("agent", "gemini");
if (!["gemini", "claude"].includes(AGENT)) throw new Error(`--agent must be gemini or claude, not ${AGENT}`);
if (AGENT === "claude" && !process.env.ANTHROPIC_API_KEY) throw new Error("--agent claude needs ANTHROPIC_API_KEY");
// The "none" arm runs the Claude CLI itself, with the prompt as an argument: check for it before
// any run. On Windows that has to be the native claude.exe; Node cannot pass arguments to an
// npm-installed claude.cmd without a shell.
const CLAUDE_BIN = AGENT === "claude" && modes.includes("none") ? claudeBinary() : "claude";
function claudeBinary() {
  if (process.platform !== "win32") {
    const p = findOnPath("claude");
    if (!p) throw new Error("the none arm needs the Claude CLI on PATH: curl -fsSL https://claude.ai/install.sh | bash");
    return p;
  }
  const exe = findOnPath("claude.exe");
  if (exe) return exe;
  const shim = findOnPath("claude.cmd");
  throw new Error(
    shim
      ? `the none arm needs the native claude.exe; ${shim} (npm) cannot be started without a shell. Install it with: irm https://claude.ai/install.ps1 | iex`
      : "the none arm needs the Claude CLI on PATH. Install it with: irm https://claude.ai/install.ps1 | iex",
  );
}
const KEY = process.env.GEMINI_API_KEY || "AIzaSyPLACEHOLDER-the-proxy-adds-the-key";
// Separate models: on a free key each model has its own per-minute quota.
const MODEL =
  AGENT === "claude"
    ? { a: process.env.E2_MODEL_A || "claude-sonnet-5-5", b: process.env.E2_MODEL_B || "claude-sonnet-5-5" }
    : { a: process.env.E2_MODEL_A || "gemini-3.5-flash-lite", b: process.env.E2_MODEL_B || "gemini-3.1-flash-lite" };
// Claude agents talk to Anthropic's API itself, whatever base URL the shell running the bench has.
const CLAUDE_ENV = { ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY ?? "", ANTHROPIC_BASE_URL: "https://api.anthropic.com" };
// --alternate: the two models swap agents on even runs, so neither task (nor
// the agent that edits second and is stopped) is always the same model (E2b).
const alternate = args.includes("--alternate");
const modelsFor = (i) => (alternate && i % 2 === 0 ? { a: MODEL.b, b: MODEL.a } : MODEL);

/** No tool: each agent is Gemini CLI on its own (approving its own tool calls), both in one folder at once. */
async function runNone(i) {
  const repo = makeRepo(FILES);
  const t0 = Date.now();
  const models = modelsFor(i);
  const r = { mode: "none", run: i, models, merged: { a: false, b: false }, testsPassOnMain: false, stopped: 0, asked: 0, turns: { a: 1, b: 1 }, seconds: 0, tokens: 0, notes: [] };
  const one = (id) =>
    new Promise((resolve) => {
      const prompt = `${TASKS[id].title}. ${TASKS[id].description}`;
      const child =
        AGENT === "claude"
          ? spawn(CLAUDE_BIN, ["-p", prompt, "--model", models[id], "--dangerously-skip-permissions", "--output-format", "json"], { cwd: repo, env: { ...process.env, ...CLAUDE_ENV }, stdio: ["ignore", "pipe", "pipe"] })
          : spawn("gemini", ["-m", models[id], "--skip-trust", "--yolo", "--output-format", "json", "-p", prompt], { cwd: repo, env: { ...process.env, GEMINI_API_KEY: KEY }, stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (err += d));
      const timer = setTimeout(() => child.kill("SIGKILL"), 900_000);
      child.on("close", (code) => {
        clearTimeout(timer);
        let tokens = 0;
        try {
          const j = JSON.parse(out.slice(out.indexOf("{")));
          for (const m of Object.values(j.stats?.models ?? {})) tokens += m.tokens?.total ?? 0;
          // Claude CLI: usage and the final text in its JSON result.
          if (j.usage) tokens += (j.usage.input_tokens ?? 0) + (j.usage.output_tokens ?? 0) + (j.usage.cache_read_input_tokens ?? 0) + (j.usage.cache_creation_input_tokens ?? 0);
          if (j.error || j.is_error) r.notes.push(`${id} error: ${String(j.error?.message ?? j.error ?? j.result).slice(0, 200)}`);
          else r.notes.push(`${id} last: ${String(j.response ?? j.result ?? "").replace(/\s+/g, " ").slice(-240)}`);
        } catch {
          r.notes.push(`${id} exit ${code}: ${(err || out).replace(/\s+/g, " ").slice(-200)}`);
        }
        r.tokens += tokens;
        resolve();
      });
    });
  try {
    await Promise.all([one("a"), one("b")]);
    try {
      execFileSync("node", ["test.js"], { cwd: repo, stdio: "pipe" });
      r.testsPassOnMain = true;
    } catch {
      r.testsPassOnMain = false;
    }
    r.hidden = hiddenChecks(repo);
    r.merged = { a: r.hidden.a, b: r.hidden.b };
  } catch (err) {
    r.notes.push(`error: ${err.message}`);
  }
  r.seconds = Math.round((Date.now() - t0) / 1000);
  return r;
}

async function run(mode, i) {
  if (mode === "none") return runNone(i);
  const repo = makeRepo({ ...FILES, "synapse.config.json": JSON.stringify({ testCommand: "node test.js", claims: mode, testsCombined: false }) });
  // The bench wrote this repository's testCommand itself, so it trusts it: the
  // merge queue then runs the tests before it merges (untrusted, it would not).
  await trustRepo(repo);
  const core = await SynapseCore.open({ workspace: repo, ephemeral: true });
  const t0 = Date.now();
  const models = modelsFor(i);
  const r = { mode, run: i, models, merged: { a: false, b: false }, testsPassOnMain: false, stopped: 0, asked: 0, turns: { a: 1, b: 1 }, seconds: 0, notes: [] };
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
    const env = { GEMINI_API_KEY: KEY };
    const policy = { edits: "allow", network: "deny", otherwise: "allow", commands: { allow: ["node *", "npm test", "npm run *", "ls *", "cat *"], deny: [] } };
    for (const id of ["a", "b"]) {
      const name = id === "a" ? "Alpha" : "Beta";
      if (AGENT === "claude") await core.agents.add({ preset: "claude", id, name, env: { ...CLAUDE_ENV, ANTHROPIC_MODEL: models[id] }, policy, start: true });
      // The bench made this repository itself, so it trusts it (the preset leaves that to the person).
      else await core.agents.add({ preset: "gemini", id, name, args: ["--acp", "--skip-trust"], env: { ...env, GEMINI_MODEL: models[id] }, policy, start: true });
    }
    await until(() => core.store.listAgents().every((a) => a.status === "idle"), 180_000, "agents to start");
    const h = core.handlers();
    const tasks = {};
    for (const id of ["a", "b"]) {
      tasks[id] = await h["tasks.create"]({ title: TASKS[id].title, description: TASKS[id].description, agentId: id });
    }
    for (const id of ["a", "b"]) await h["tasks.start"]({ id: tasks[id].id });
    const idle = (id) => core.store.getAgent(id).status === "idle";
    await sleep(3000);
    await until(() => idle("a") && idle("b"), 900_000, "both turns");
    // Merge whatever has changes; an agent that was stopped is told when the
    // lines are free (and moved onto the merged code) and takes another turn.
    // Repeat until nothing is left to merge or nobody is working.
    for (let round = 0; round < 4; round++) {
      let queued = 0;
      for (const id of ["a", "b"]) {
        await core.refreshOwnership(id);
        if (!core.store.getOwnership(id)?.files.length) continue;
        const q = await h["queue.add"]({ agentId: id, taskId: tasks[id].id });
        queued++;
        await until(() => ["merged", "failed"].includes(core.store.listQueue().find((e) => e.id === q.id).status), 600_000, `${id} merged`);
        const e = core.store.listQueue().find((x) => x.id === q.id);
        if (e.status === "merged") r.merged[id] = true;
        else r.notes.push(`${id} not merged (round ${round + 1}): ${(e.error || "").split("\n")[0]}`);
      }
      // Follow-up turns after lines were freed.
      await sleep(10_000);
      const busy = ["a", "b"].filter((id) => !idle(id));
      for (const id of busy) r.turns[id]++;
      if (busy.length) await until(() => idle("a") && idle("b"), 900_000, "follow-up turns");
      if (!queued && !busy.length) break;
    }
    try {
      execFileSync("node", ["test.js"], { cwd: repo, stdio: "pipe" });
      r.testsPassOnMain = true;
    } catch {
      r.testsPassOnMain = false;
    }
    // What both tasks asked for, judged on main by the hidden checks.
    r.hidden = hiddenChecks(repo);
    r.tokens = ["a", "b"].reduce((n, id) => n + (core.store.getAgent(id).usage?.tokens?.total ?? 0), 0);
    r.stopped = core.store.listAudit(undefined, 1000).filter((e) => e.rule === "claim" && e.outcome === "denied").length;
    for (const id of ["a", "b"]) {
      const a = core.store.getAgent(id);
      r.notes.push(`${id} last: ${a.error ? `error ${a.error.slice(0, 200)}` : (a.lastMessage || "").replace(/\s+/g, " ").slice(-240)}`);
    }
    r.mainLog = execFileSync("git", ["log", "--oneline"], { cwd: repo, encoding: "utf8" }).trim().split("\n");
  } catch (err) {
    r.notes.push(`error: ${err.message}`);
  } finally {
    stop();
    if (dumpDir) {
      try {
        fs.mkdirSync(dumpDir, { recursive: true });
        const dump = {
          transcripts: Object.fromEntries(["a", "b"].map((id) => [id, core.transcripts.list(id)])),
          audit: core.store.listAudit(undefined, 1000),
          approvals: core.store.listApprovals(),
          queue: core.store.listQueue(),
          pricing: fs.readFileSync(path.join(repo, "src/pricing.js"), "utf8"),
          testJs: fs.readFileSync(path.join(repo, "test.js"), "utf8"),
        };
        fs.writeFileSync(path.join(dumpDir, `${mode}-${i}.json`), JSON.stringify(dump, null, 2));
      } catch (err) {
        console.error(`dump failed: ${err.message}`);
      }
    }
    r.seconds = Math.round((Date.now() - t0) / 1000);
    await core.close().catch(() => {});
  }
  return r;
}

// With --resume, runs already in --out are kept and not run again (a restarted machine loses the process).
const results = args.includes("--resume") && outFile && fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile, "utf8")) : [];
const pause = Number(opt("pause", "150")) * 1000;
const quotaHit = (r) => r.notes.some((n) => /exceeded your current quota|RESOURCE_EXHAUSTED|rate limit|quota|429/i.test(n));
for (let i = 1; i <= runs; i++) {
  for (const mode of modes) {
    if (results.some((r) => r.mode === mode && r.run === i)) continue;
    // Free keys have per-minute limits: rest between runs, and run again once when a run hit them.
    await sleep(pause);
    let r = await run(mode, i);
    // Up to two more tries after longer rests; a run that still hits the quota is kept, marked cut short.
    for (let tries = 1; quotaHit(r) && tries <= 2; tries++) {
      console.log(`run ${mode} ${i} hit the quota; again after a rest`);
      await sleep(pause * (tries + 1));
      r = await run(mode, i);
      r.retried = tries;
    }
    if (quotaHit(r)) r.cutShort = true;
    results.push(r);
    console.log(JSON.stringify(r));
    if (outFile) fs.writeFileSync(outFile, JSON.stringify(results, null, 2) + "\n");
  }
}
for (const mode of modes) {
  const rs = results.filter((r) => r.mode === mode);
  const both = rs.filter((r) => r.hidden?.a && r.hidden?.b).length;
  const pass = rs.filter((r) => r.testsPassOnMain).length;
  const tokens = rs.map((r) => r.tokens ?? 0).sort((x, y) => x - y)[Math.floor(rs.length / 2)];
  console.log(`${mode}: ${rs.length} runs (${rs.filter((r) => r.cutShort).length} cut short by the quota), both tasks on main (hidden checks) ${both}, A ${rs.filter((r) => r.hidden?.a).length}, B ${rs.filter((r) => r.hidden?.b).length}, tests pass on main ${pass}, stopped ${rs.reduce((s, r) => s + r.stopped, 0)}, asked ${rs.reduce((s, r) => s + r.asked, 0)}, median ${rs.map((r) => r.seconds).sort((x, y) => x - y)[Math.floor(rs.length / 2)]}s, median tokens ${tokens}`);
}
