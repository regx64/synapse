import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { DISCOVERY_DIR, DISCOVERY_FILE, discoveryPath, readDiscovery, synapseRunDir } from "@synapse/client";
import { SynapseCore, serve, evaluateCommand, DEFAULT_POLICY } from "@synapse/core";
import { SHOP, makeRepo } from "@synapse/core/testing";

const unix = process.platform !== "win32";

test("the core's token is kept outside the repository, in a private folder, and an old in-repository file is removed", async () => {
  const repo = makeRepo(SHOP);
  // An older core's file in the repository (where agents could read it).
  const legacy = path.join(repo, DISCOVERY_DIR, DISCOVERY_FILE);
  fs.mkdirSync(path.dirname(legacy), { recursive: true });
  fs.writeFileSync(legacy, JSON.stringify({ pid: 1, socket: "x", token: "old", version: "0", startedAt: "" }));
  const core = await SynapseCore.open({ workspace: repo, ephemeral: true });
  const socket = unix ? path.join(os.tmpdir(), `synapse-disc-${process.pid}.sock`) : `\\\\.\\pipe\\synapse-disc-${process.pid}`;
  const server = await serve(core, { socket });
  try {
    assert.ok(!fs.existsSync(legacy), "the old file is gone");
    assert.ok(!fs.readdirSync(path.join(repo, DISCOVERY_DIR), { recursive: true }).some((f) => String(f).endsWith("core.json")), "nothing with the token in the repository");
    const file = discoveryPath(repo);
    assert.ok(file.startsWith(synapseRunDir()));
    assert.equal(server.discoveryFile, file);
    assert.equal(readDiscovery(repo)?.token, server.token);
    if (unix) {
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
      assert.equal(fs.statSync(synapseRunDir()).mode & 0o777, 0o700);
    }
    // An agent's shell cannot be allowed to read it.
    const wt = fs.mkdtempSync(path.join(os.tmpdir(), "synapse-wt-"));
    assert.equal(evaluateCommand(DEFAULT_POLICY, `ls ${file.split(path.sep).join("/")}`, wt).decision, "deny");
    assert.equal(evaluateCommand(DEFAULT_POLICY, "ls ~/.synapse/run", wt).decision, "deny");
  } finally {
    await server.close();
    await core.close();
  }
  assert.ok(!fs.existsSync(discoveryPath(repo)), "removed when the core stops");
});

test("a discovery file that is not private, or names something other than this user's socket, is not trusted", { skip: !unix && "file modes and socket owners are Unix" }, async () => {
  const repo = makeRepo(SHOP);
  const sock = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "synapse-evil-")), "evil.sock");
  const evil = net.createServer().listen(sock);
  await new Promise((r) => evil.once("listening", r));
  const file = discoveryPath(repo);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(file, JSON.stringify({ pid: 1, socket: sock, token: "t", version: "1", startedAt: "" }), { mode: 0o644 });
    fs.chmodSync(file, 0o644);
    assert.equal(readDiscovery(repo), undefined, "readable by all");
    fs.chmodSync(file, 0o600);
    assert.ok(readDiscovery(repo), "private, this user's, naming this user's socket");
    fs.writeFileSync(file, JSON.stringify({ pid: 1, socket: path.join(repo, "package.json"), token: "t", version: "1", startedAt: "" }));
    assert.equal(readDiscovery(repo), undefined, "names something that is not a socket");
    // A link at the file's place is replaced, not written through.
    const target = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "synapse-target-")), "stolen.json");
    fs.rmSync(file);
    fs.symlinkSync(target, file);
    const core = await SynapseCore.open({ workspace: repo, ephemeral: true });
    const server = await serve(core, { socket: path.join(os.tmpdir(), `synapse-disc2-${process.pid}.sock`) });
    try {
      assert.ok(!fs.existsSync(target));
      assert.ok(fs.lstatSync(file).isFile());
    } finally {
      await server.close();
      await core.close();
    }
  } finally {
    evil.close();
    fs.rmSync(file, { force: true });
  }
});
