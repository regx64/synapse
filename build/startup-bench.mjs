#!/usr/bin/env node
// How long a built Synapse takes to start, measured the same way every time.
//
//   node build/startup-bench.mjs <built app folder> [--runs 5] [--out startup.json]
//
// Each run launches the app on a small git repository and records (ms from
// launch): the window, the workbench (the editor's own didStartWorkbench mark),
// synapse-core serving the repository (.synapse/core.json), and the home tab
// drawn. The first run uses a fresh profile (first start); the others reuse it
// (warm start). Medians are printed. On Linux without a display: xvfb-run -a.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { _electron as electron } from "playwright-core";
import { findAppRoot } from "./lib.mjs";

const args = process.argv.slice(2);
const opt = (name, def) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : def);
const dir = args[0];
const appRoot = dir && findAppRoot(path.resolve(dir));
if (!appRoot) {
  console.error("usage: node build/startup-bench.mjs <built app folder> [--runs 5] [--out startup.json]");
  process.exit(2);
}
const runs = Number(opt("runs", "5"));
const exe = executableOf(path.resolve(dir));

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "synapse-startup-")));
const repo = path.join(tmp, "repo");
fs.mkdirSync(path.join(repo, "src"), { recursive: true });
fs.writeFileSync(path.join(repo, "src", "a.ts"), "export const a = 1;\n");
const git = (...a) => execFileSync("git", a, { cwd: repo, stdio: "pipe" });
git("init", "-q", "-b", "main");
git("-c", "user.email=bench@example.com", "-c", "user.name=bench", "add", "-A");
git("-c", "user.email=bench@example.com", "-c", "user.name=bench", "commit", "-qm", "init");
const user = path.join(tmp, "user");
fs.mkdirSync(path.join(user, "User"), { recursive: true });
fs.writeFileSync(path.join(user, "User", "settings.json"), JSON.stringify({ "workbench.tips.enabled": false, "security.workspace.trust.enabled": false }));

const results = [];
for (let i = 0; i < runs; i++) {
  const t0 = Date.now();
  const app = await electron.launch({
    executablePath: exe,
    args: [repo, `--user-data-dir=${user}`, `--extensions-dir=${path.join(tmp, "ext")}`, "--skip-welcome", "--skip-release-notes", "--disable-workspace-trust", "--disable-gpu", ...(process.platform === "linux" ? ["--no-sandbox"] : [])],
    timeout: 120_000,
  });
  const r = { run: i + 1, first: i === 0 };
  try {
    const page = await app.firstWindow();
    r.window = Date.now() - t0;
    await page.waitForSelector(".monaco-workbench", { timeout: 60_000 });
    r.workbench = Date.now() - t0;
    const core = path.join(repo, ".synapse", "core.json");
    const coreStart = fs.existsSync(core) ? fs.statSync(core).mtimeMs : 0;
    for (let k = 0; k < 3000 && r.core === undefined; k++) {
      if (fs.existsSync(core) && fs.statSync(core).mtimeMs > coreStart && fs.statSync(core).mtimeMs >= t0) r.core = Date.now() - t0;
      else await new Promise((res) => setTimeout(res, 10));
    }
    for (let k = 0; k < 3000 && r.home === undefined; k++) {
      for (const f of page.frames()) if (await f.locator("#root h1").count().catch(() => 0)) r.home = Date.now() - t0;
      if (r.home === undefined) await new Promise((res) => setTimeout(res, 20));
    }
    r.marks = Object.fromEntries(
      JSON.parse(await page.evaluate(() => JSON.stringify(performance.getEntriesByType("mark").map((m) => [m.name, Math.round(m.startTime)])))).filter(([n]) =>
        /code\/(didLoadWorkbenchMain|didStartWorkbench|willLoadExtensions|didLoadExtensions|didRestoreEditors)$/.test(n),
      ),
    );
  } finally {
    await app.close().catch(() => {});
  }
  // Stop the core, so every run starts it (as after a reboot).
  try {
    const { pid } = JSON.parse(fs.readFileSync(path.join(repo, ".synapse", "core.json"), "utf8"));
    if (pid) process.kill(pid);
  } catch {
    // not running
  }
  await new Promise((res) => setTimeout(res, 1500));
  results.push(r);
  console.log(`run ${r.run}${r.first ? " (first start)" : ""}: window ${r.window} ms, workbench ${r.workbench} ms, core ${r.core ?? "-"} ms, home ${r.home ?? "-"} ms`);
}
const median = (xs) => {
  const v = xs.filter((x) => typeof x === "number").sort((a, b) => a - b);
  return v.length ? v[Math.floor(v.length / 2)] : undefined;
};
const warm = results.filter((r) => !r.first);
const summary = Object.fromEntries(["window", "workbench", "core", "home"].map((k) => [k, median(warm.map((r) => r[k]))]));
console.log(`warm start, median of ${warm.length}: window ${summary.window} ms, workbench ${summary.workbench} ms, core ${summary.core} ms, home ${summary.home} ms`);
const out = opt("out", undefined);
if (out) fs.writeFileSync(out, JSON.stringify({ runs: results, warm: summary }, null, 2) + "\n");

function executableOf(folder) {
  if (process.platform === "darwin") {
    const appDir = fs.readdirSync(folder).find((n) => n.endsWith(".app"));
    const macos = path.join(folder, appDir, "Contents", "MacOS");
    return path.join(macos, fs.readdirSync(macos)[0]);
  }
  const exeName = fs.readdirSync(folder).find((n) => /^synapse(\.exe)?$/i.test(n) || n === "code-oss" || n === "Code - OSS.exe");
  return path.join(folder, exeName);
}
