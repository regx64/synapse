import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { readDiscovery } from "@synapse/client";
import { SynapseCore, serve } from "@synapse/core";
import { SHOP, makeRepo } from "@synapse/core/testing";

const unix = process.platform !== "win32";

test("a discovery file the repository ships is not trusted", { skip: !unix && "file modes and socket owners are Unix" }, async () => {
  const repo = makeRepo(SHOP);
  // Someone's socket, and a .synapse/core.json naming it, as a cloned repository could carry.
  const sock = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "synapse-evil-")), "evil.sock");
  const evil = net.createServer().listen(sock);
  await new Promise((r) => evil.once("listening", r));
  try {
    const file = path.join(repo, ".synapse", "core.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ pid: 1, socket: sock, token: "t", version: 1, startedAt: "" }), { mode: 0o644 });
    fs.chmodSync(file, 0o644);
    assert.equal(readDiscovery(repo), undefined, "readable by all: as git checks files out");
    fs.chmodSync(file, 0o600);
    assert.ok(readDiscovery(repo), "private, this user's, naming this user's socket");
    fs.writeFileSync(file, JSON.stringify({ pid: 1, socket: path.join(repo, "package.json"), token: "t", version: 1, startedAt: "" }));
    assert.equal(readDiscovery(repo), undefined, "names something that is not a socket");
  } finally {
    evil.close();
  }
});

test("the core replaces an old discovery file instead of writing through it", { skip: !unix && "symbolic links need extra rights on Windows" }, async () => {
  const repo = makeRepo(SHOP);
  const file = path.join(repo, ".synapse", "core.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const target = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "synapse-target-")), "stolen.json");
  fs.symlinkSync(target, file);
  const core = await SynapseCore.open({ workspace: repo, ephemeral: true });
  const server = await serve(core, { socket: path.join(os.tmpdir(), `synapse-disc-${process.pid}.sock`) });
  try {
    assert.ok(!fs.existsSync(target), "the link was not followed");
    const st = fs.lstatSync(file);
    assert.ok(st.isFile());
    assert.equal(st.mode & 0o777, 0o600);
    assert.equal(readDiscovery(repo)?.token, server.token);
  } finally {
    await server.close();
    await core.close();
  }
});
