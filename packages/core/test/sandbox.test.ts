import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { synapseRunDir } from "@synapse/protocol";
import { SynapseCore } from "../src/index.js";
import { sandboxAvailable, sandboxCommand } from "../src/sandbox.js";
import { SHOP, makeRepo, waitFor, write } from "../src/testing.js";

// CI sets SYNAPSE_REQUIRE_SANDBOX on Linux and macOS, where the sandbox must work.
const kind = sandboxAvailable();
const skip = !kind && !process.env.SYNAPSE_REQUIRE_SANDBOX ? `no OS sandbox on this machine (${process.platform})` : false;

async function say(core: SynapseCore, id: string, steps: unknown[]): Promise<string> {
  core.agents.prompt(id, JSON.stringify({ steps }));
  const a = await waitFor(() => {
    const s = core.store.getAgent(id)!;
    return s.status === "idle" && s.turn?.endedAt ? s : undefined;
  }, `${id}'s turn`, 30_000);
  return a.lastMessage ?? "";
}

test("an agent's own tools cannot write outside its worktree", { skip }, async () => {
  assert.ok(kind, "the OS sandbox must work here");
  const repo = makeRepo({ ...SHOP, "synapse.config.json": JSON.stringify({ sandbox: "on", testsAfterTurn: false }) });
  const core = await SynapseCore.open({ workspace: repo, ephemeral: true });
  try {
    const a = await core.agents.add({ preset: "mock", id: "alpha", name: "Alpha", start: true });
    const b = await core.agents.add({ preset: "mock", id: "beta", name: "Beta" });

    assert.match(await say(core, "alpha", [{ ownWrite: { path: "src/tax.ts", content: "export const rate = 0.1;\n" } }]), /wrote: src\/tax\.ts/);
    assert.equal(fs.readFileSync(path.join(a.worktree.path, "src/tax.ts"), "utf8"), "export const rate = 0.1;\n");

    const outside = [
      ["the person's checkout", path.join(repo, "src/evil.ts")],
      ["git's hooks", path.join(repo, ".git/hooks/pre-commit")],
      ["Synapse's own state", path.join(repo, ".synapse/evil.json")],
      ["another agent's worktree", path.join(b.worktree.path, "src/evil.ts")],
    ] as const;
    for (const [what, file] of outside) {
      const msg = await say(core, "alpha", [{ ownWrite: { path: file, content: "pwned\n" } }]);
      assert.match(msg, /could not write/, `${what}: ${msg}`);
      assert.equal(fs.existsSync(file), false, `${what} was written`);
    }

    // It cannot read ~/.synapse, where cores keep their full-access tokens, but can read the person's checkout.
    const secret = path.join(synapseRunDir(), `sandbox-test-${process.pid}.json`);
    fs.mkdirSync(synapseRunDir(), { recursive: true });
    fs.writeFileSync(secret, '{"token":"secret"}');
    try {
      assert.match(await say(core, "alpha", [{ ownRead: { path: secret } }]), /could not read/);
    } finally {
      fs.rmSync(secret, { force: true });
    }
    assert.match(await say(core, "alpha", [{ ownRead: { path: path.join(repo, "src/cart.ts") } }]), /read \d+ bytes/);

    // `git commit` in its worktree still works under the same sandbox: objects and its own branch.
    const spec = { repoRoot: repo, worktree: a.worktree.path, agentHome: fs.mkdtempSync(path.join(os.tmpdir(), "synapse-home-")) };
    const run = sandboxCommand("git", ["-c", "user.email=a@b.invalid", "-c", "user.name=a", "commit", "-qam", "work", "--allow-empty"], spec)!;
    const r = spawnSync(run.command, run.args, { cwd: a.worktree.path, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(execFileSync("git", ["log", "-1", "--format=%s", "synapse/alpha"], { cwd: repo, encoding: "utf8" }).trim(), "work");
  } finally {
    await core.close();
  }
});

test('"sandbox": "off" in the repository\'s config does not turn it off', async () => {
  const repo = makeRepo({ ...SHOP, "synapse.config.json": JSON.stringify({ sandbox: "off", sandboxWritable: ["/"] }) });
  const { loadConfig } = await import("../src/config.js");
  const c = await loadConfig(repo);
  assert.equal(c.sandbox, undefined);
  assert.equal(c.sandboxWritable, undefined);
  write(repo, ".synapse/config.json", JSON.stringify({ sandbox: "off" }));
  assert.equal((await loadConfig(repo)).sandbox, "off", "the person's own config can");
});
