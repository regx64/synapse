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
//
//   --reopen   with window.stayRunning on: start once, then each run closes the
//              window (it stays running, hidden) and launches the app again, the
//              way a launcher does; records when the window is back on screen,
//              and the app's memory while it waits.
import { execFileSync, spawn } from "node:child_process";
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
const reopen = args.includes("--reopen");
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
fs.writeFileSync(path.join(user, "User", "settings.json"), JSON.stringify({ "workbench.tips.enabled": false, "security.workspace.trust.enabled": false, ...(reopen ? { "window.stayRunning": true } : {}) }));
// In-memory secret storage, as in the smoke test: on a CI Mac the keychain can block the app.
const launchArgs = [`--user-data-dir=${user}`, `--extensions-dir=${path.join(tmp, "ext")}`, "--skip-welcome", "--skip-release-notes", "--disable-workspace-trust", "--use-inmemory-secretstorage", "--disable-gpu", ...(process.platform === "linux" ? ["--no-sandbox"] : [])];
// Every wait below is bounded, and the whole run too: a hung app must not hold a CI job for hours.
const say = (msg) => console.error(`[${new Date().toISOString().slice(11, 19)}] ${msg}`);
const giveUp = setTimeout(() => {
  console.error("startup-bench: gave up after 15 minutes");
  process.exit(1);
}, 15 * 60_000);
const within = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`timed out: ${what}`)), ms))]);
// Close the app; if it does not exit in 20 s, end its whole process tree.
async function shut(app) {
  const pid = app.process().pid;
  await within(app.close(), 20_000, "close").catch((e) => say(e.message));
  if (!pid) return;
  try {
    if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    else process.kill(pid, "SIGKILL");
  } catch {
    // already gone
  }
}
if (reopen) {
  await reopenBench();
  clearTimeout(giveUp);
  process.exit(0);
}

const results = [];
for (let i = 0; i < runs; i++) {
  const t0 = Date.now();
  say(`run ${i + 1}: launch`);
  const app = await electron.launch({
    executablePath: exe,
    args: [repo, ...launchArgs],
    timeout: 120_000,
  });
  const r = { run: i + 1, first: i === 0 };
  try {
    const page = await app.firstWindow({ timeout: 120_000 });
    r.window = Date.now() - t0;
    say(`run ${i + 1}: window`);
    await page.waitForSelector(".monaco-workbench", { timeout: 60_000 });
    r.workbench = Date.now() - t0;
    say(`run ${i + 1}: workbench`);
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
    say(`run ${i + 1}: core ${r.core ?? "-"}, home ${r.home ?? "-"}`);
    r.marks = Object.fromEntries(
      JSON.parse(await within(page.evaluate(() => JSON.stringify(performance.getEntriesByType("mark").map((m) => [m.name, Math.round(m.startTime)]))), 10_000, "marks")).filter(([n]) =>
        /code\/(didLoadWorkbenchMain|didStartWorkbench|willLoadExtensions|didLoadExtensions|didRestoreEditors)$/.test(n),
      ),
    );
  } catch (err) {
    r.error = err.message.split("\n")[0];
    say(`run ${i + 1}: ${r.error}`);
  } finally {
    await shut(app);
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
clearTimeout(giveUp);
process.exit(0);

async function reopenBench() {
  const app = await electron.launch({ executablePath: exe, args: [repo, ...launchArgs], timeout: 120_000 });
  const mb = async () => Math.round((await app.evaluate(({ app }) => app.getAppMetrics().reduce((n, m) => n + m.memory.workingSetSize, 0))) / 1024);
  const visible = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => !w.webContents.isOffscreen()).map((w) => w.isVisible()));
  const out = [];
  try {
    const page = await app.firstWindow({ timeout: 120_000 });
    await page.waitForSelector(".monaco-workbench", { timeout: 60_000 });
    say("reopen: workbench");
    for (let k = 0; k < 3000; k++) {
      if ((await Promise.all(page.frames().map((f) => f.locator("#root h1").count().catch(() => 0)))).some(Boolean)) break;
      await new Promise((res) => setTimeout(res, 20));
    }
    const open = await mb();
    for (let i = 0; i < runs; i++) {
      // Close the window as the close button does.
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.isVisible())?.close());
      for (let k = 0; k < 500 && (await visible()).some(Boolean); k++) await new Promise((res) => setTimeout(res, 10));
      const states = await visible();
      if (states.length === 0 || states.some(Boolean)) throw new Error(`the window did not stay running hidden: ${JSON.stringify(states)}`);
      await new Promise((res) => setTimeout(res, 2000));
      const waiting = await mb();
      // Launch the app again, as a launcher or desktop icon does (no folder).
      const t0 = Date.now();
      const second = spawn(exe, launchArgs, { stdio: "ignore" });
      let shown;
      for (let k = 0; k < 3000 && shown === undefined; k++) {
        if ((await visible()).some(Boolean)) shown = Date.now() - t0;
        else await new Promise((res) => setTimeout(res, 5));
      }
      const handedOver = await within(new Promise((res) => second.on("exit", () => res(Date.now() - t0))), 30_000, "second launch to exit").catch((e) => {
        say(e.message);
        second.kill();
        return undefined;
      });
      out.push({ run: i + 1, shown, secondInstanceExited: handedOver, memoryOpenMB: open, memoryWaitingMB: waiting });
      console.log(`run ${i + 1}: window back on screen ${shown} ms (second launch exited at ${handedOver} ms); memory while closed ${waiting} MB (open: ${open} MB)`);
      await new Promise((res) => setTimeout(res, 500));
    }
  } catch (err) {
    say(`reopen: ${err.message.split("\n")[0]}`);
  } finally {
    await within(app.evaluate(({ app }) => app.quit()), 10_000, "quit").catch(() => {});
    await shut(app);
  }
  const median = (xs) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  const summary = { shown: median(out.map((r) => r.shown)), memoryWaitingMB: median(out.map((r) => r.memoryWaitingMB)), memoryOpenMB: out[0]?.memoryOpenMB };
  console.log(`reopen, median of ${out.length}: window back on screen ${summary.shown} ms; memory while closed ${summary.memoryWaitingMB} MB`);
  const file = opt("out", undefined);
  if (file) fs.writeFileSync(file, JSON.stringify({ reopen: out, summary }, null, 2) + "\n");
}

function executableOf(folder) {
  if (process.platform === "darwin") {
    const appDir = fs.readdirSync(folder).find((n) => n.endsWith(".app"));
    const macos = path.join(folder, appDir, "Contents", "MacOS");
    return path.join(macos, fs.readdirSync(macos)[0]);
  }
  const exeName = fs.readdirSync(folder).find((n) => /^synapse(\.exe)?$/i.test(n) || n === "code-oss" || n === "Code - OSS.exe");
  return path.join(folder, exeName);
}
