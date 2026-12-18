import { test } from "node:test";
import assert from "node:assert/strict";
import { SynapseCore } from "../src/index.js";
import { SHOP, makeRepo } from "../src/testing.js";
import { listPresets } from "../src/presets.js";
import { presetRuntimeEnv } from "../src/agents.js";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

test("the Claude preset will not start without API-key credentials (vendor terms)", async () => {
  const saved = { ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, CLAUDE_CODE_USE_BEDROCK: process.env.CLAUDE_CODE_USE_BEDROCK, CLAUDE_CODE_USE_VERTEX: process.env.CLAUDE_CODE_USE_VERTEX };
  for (const k of Object.keys(saved)) delete process.env[k];
  const core = await SynapseCore.open({ workspace: makeRepo(SHOP), ephemeral: true });
  try {
    const claude = listPresets({}).find((p) => p.id === "claude")!;
    assert.deepEqual(claude.requiresEnv?.anyOf, ["ANTHROPIC_API_KEY", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"]);
    await core.agents.add({ preset: "claude", id: "claude" });
    await assert.rejects(core.agents.start("claude"), /needs one of ANTHROPIC_API_KEY/);
    const state = core.store.getAgent("claude")!;
    assert.equal(state.status, "error");
    assert.match(state.error ?? "", /API-key authentication/);
  } finally {
    await core.close();
    for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v;
  }
});

test("the Codex preset uses the maintained adapter package", () => {
  const codex = listPresets({}).find((p) => p.id === "codex")!;
  assert.match(codex.args.join(" "), /@agentclientprotocol\/codex-acp@\d/);
});

test("the Gemini preset does not skip Gemini CLI's folder trust check", () => {
  const gemini = listPresets({}).find((p) => p.id === "gemini")!;
  assert.ok(!gemini.args.includes("--skip-trust"));
});

test("the Codex preset runs only with an API key, in a Codex home of its own", async () => {
  const saved = { CODEX_API_KEY: process.env.CODEX_API_KEY, OPENAI_API_KEY: process.env.OPENAI_API_KEY };
  for (const k of Object.keys(saved)) delete process.env[k];
  const repo = makeRepo(SHOP);
  const core = await SynapseCore.open({ workspace: repo, ephemeral: true });
  try {
    const codex = listPresets({}).find((p) => p.id === "codex")!;
    assert.deepEqual(codex.requiresEnv?.anyOf, ["CODEX_API_KEY", "OPENAI_API_KEY"]);
    await core.agents.add({ preset: "codex", id: "codex" });
    await assert.rejects(core.agents.start("codex"), /needs one of CODEX_API_KEY, OPENAI_API_KEY/);
    assert.match(core.store.getAgent("codex")!.error ?? "", /API key only/);
    // What it runs with: the API key as the only sign-in, and a home that is not ~/.codex.
    const env = presetRuntimeEnv("codex", core.repoRoot, "codex");
    assert.equal(env.NO_BROWSER, "1");
    assert.deepEqual(JSON.parse(env.DEFAULT_AUTH_REQUEST!), { methodId: "api-key" });
    assert.ok(env.CODEX_HOME!.startsWith(path.join(os.homedir(), ".synapse", "agents")));
    assert.notEqual(env.CODEX_HOME, path.join(os.homedir(), ".codex"));
    assert.ok(fs.existsSync(env.CODEX_HOME!));
    if (process.platform !== "win32") assert.equal(fs.statSync(path.dirname(env.CODEX_HOME!)).mode & 0o777, 0o700);
    assert.deepEqual(presetRuntimeEnv("claude", core.repoRoot, "x"), {});
    // Removing the agent removes its home.
    await core.agents.remove("codex");
    assert.ok(!fs.existsSync(path.dirname(env.CODEX_HOME!)));
  } finally {
    await core.close();
    for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v;
  }
});
