import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { SynapseClient } from "@synapse/client";
import { makeRepo, waitFor } from "@synapse/core/testing";

const require = createRequire(import.meta.url);
const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "main.js");

test("the core starts as its own process on a fresh repository and stops on request", async () => {
  const repo = makeRepo({ "a.ts": "export const x = 1;\n" });
  const client = await SynapseClient.connectOrStart({ workspace: repo, coreMain: require.resolve("@synapse/core/main"), clientName: "process-test" });
  try {
    assert.equal(client.hello.baseRef, "main");
    const state = await client.call("state.get");
    assert.deepEqual(state.agents, []);
  } finally {
    await client.call("core.shutdown");
    client.close();
  }
  await waitFor(async () => !(await SynapseClient.connect({ workspace: repo }).then((c) => (c.close(), true), () => false)), "core to stop");
});

test("the CLI drives a mock agent end to end", () => {
  const repo = makeRepo({ "a.ts": "export function greet(name: string) { return name; }\n" });
  const run = (...args: string[]) => execFileSync(process.execPath, [cli, "-w", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  try {
    run("agent", "add", "mock", "--start");
    run("agent", "prompt", "mock", "--wait", JSON.stringify({ steps: [{ edit: { path: "a.ts", find: "name: string", replace: "name: string, n = 1" } }] }));
    const owners = JSON.parse(run("owners", "--json"));
    assert.equal(owners[0].files[0].symbols[0].name, "greet");
    assert.equal(owners[0].files[0].symbols[0].signatureChanged, true);
    const review = JSON.parse(run("review", "--json"));
    assert.equal(review.status, "ready");
    run("merge", review.id, "--reset-agents");
    assert.equal(execFileSync("git", ["log", "-1", "--format=%s"], { cwd: repo, encoding: "utf8" }).trim(), "Synapse: merge work of Mock");
  } finally {
    run("core", "stop");
  }
});

test("synapse init asks before it writes, and synapse doctor reports what it found", () => {
  const repo = makeRepo({ "package.json": JSON.stringify({ scripts: { test: "node --test" } }) });
  const run = (...args: string[]) => execFileSync(process.execPath, [cli, "-w", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const local = path.join(repo, ".synapse", "config.json");
  try {
    // No terminal to ask in and no --yes: it shows the plan and writes nothing.
    assert.throws(() => run("init"), (e: { status: number; stdout: string }) => e.status === 1 && /npm test/.test(e.stdout) && /--yes/.test(e.stdout));
    assert.ok(!fs.existsSync(local));
    assert.match(run("init", "--yes"), /Wrote \.synapse\/config\.json/);
    assert.equal(JSON.parse(fs.readFileSync(local, "utf8")).testCommand, "npm test");
    assert.match(run("init"), /Already set up/);

    const report = JSON.parse(run("doctor", "--json")) as { checks: { id: string; status: string; title: string }[] };
    const by = (id: string) => report.checks.find((c) => c.id === id);
    assert.equal(by("node")?.status, "ok");
    assert.equal(by("tests")?.title, "test command: npm test");
    assert.ok(by("preset:claude"), "each agent preset is checked");
  } finally {
    run("core", "stop");
  }
});

test("synapse doctor still answers outside a repository", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "synapse-norepo-"));
  let out = "";
  try {
    execFileSync(process.execPath, [cli, "-w", dir, "doctor"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    out = (e as { stdout: string }).stdout;
  }
  assert.match(out, /\[xx\] .* is not inside a git repository/);
  assert.match(out, /git init/);
});

test("synapse help shows the everyday commands; help all and <command> --help show the rest", () => {
  const help = (...args: string[]) => {
    try {
      return execFileSync(process.execPath, [cli, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      return (e as { stdout: string }).stdout; // bare `synapse` exits 1 after printing
    }
  };
  const short = help();
  for (const cmd of ["init", "doctor", "agent add", "agent prompt", "status", "review", "merge"]) assert.match(short, new RegExp(`\\n  ${cmd}`), cmd);
  assert.doesNotMatch(short, /team adopt|decision pin/, "the rest waits for help all");
  assert.equal(help("help"), short);
  assert.match(help("help", "all"), /team adopt/);
  assert.equal(help("--help", "--all"), help("help", "all"));
  const review = help("review", "--help");
  assert.match(review, /review diff <review-id>/);
  assert.doesNotMatch(review, /team adopt|agent add/);
  assert.match(help("agent", "--help"), /agent steer/);
});
