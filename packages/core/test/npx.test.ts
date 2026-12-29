import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { SynapseCore } from "../src/index.js";
import { installedNpxLaunch } from "../src/npx.js";
import { listPresets } from "../src/presets.js";
import { SHOP, makeRepo } from "../src/testing.js";

const mockMain = listPresets({}).find((p) => p.id === "mock")!.args[0]!;

interface Fake {
  name?: string;
  version?: string;
  /** The version npm's own record of the folder has; null: no record (an install that did not finish). */
  recorded?: string | null;
  bin?: unknown;
  script?: string;
}

/** An npm cache with one package as `npx` leaves it after its first run. */
function npmCache({ name = "@acme/fake-acp", version = "1.2.3", recorded = version, bin = { "fake-acp": "dist/index.js" }, script = "#!/usr/bin/env node\n" }: Fake = {}): string {
  const cache = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "synapse npm cache-")));
  const modules = path.join(cache, "_npx", "0123456789abcdef", "node_modules");
  const dir = path.join(modules, ...name.split("/"));
  fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name, version, type: "module", bin }));
  fs.writeFileSync(path.join(dir, "dist", "index.js"), script);
  if (recorded !== null) fs.writeFileSync(path.join(modules, ".package-lock.json"), JSON.stringify({ packages: { [`node_modules/${name}`]: { version: recorded } } }));
  return cache;
}

const env = (cache: string): NodeJS.ProcessEnv => ({ PATH: path.dirname(process.execPath), npm_config_cache: cache });
const scriptIn = (cache: string) => path.join(cache, "_npx", "0123456789abcdef", "node_modules", "@acme", "fake-acp", "dist", "index.js");

test("a package npx already fetched, at that exact version, is run with node, its other arguments kept", () => {
  const cache = npmCache();
  const launch = installedNpxLaunch("npx", ["-y", "@acme/fake-acp@1.2.3", "--flag", "a b"], env(cache));
  assert.ok(launch);
  assert.equal(path.basename(launch.command).replace(/\.exe$/i, ""), "node");
  assert.deepEqual(launch.args, [scriptIn(cache), "--flag", "a b"]);
  // Programs the package brings along are found on PATH, as under npx.
  assert.deepEqual(Object.values(launch.env), [[path.join(cache, "_npx", "0123456789abcdef", "node_modules", ".bin"), path.dirname(process.execPath)].join(path.delimiter)]);
});

test("npx itself runs whenever the fetched package is not surely the one asked for", () => {
  const ask = (cache: string, args = ["-y", "@acme/fake-acp@1.2.3"], command = "npx", e = env(cache)) => installedNpxLaunch(command, args, e);
  assert.equal(ask(npmCache({ version: "1.2.4" })), undefined, "another version");
  assert.equal(ask(npmCache({ recorded: null })), undefined, "an install that did not finish");
  assert.equal(ask(npmCache({ recorded: "1.2.2" })), undefined, "npm's record names another version");
  assert.equal(ask(npmCache({ bin: { one: "dist/index.js", two: "dist/other.js" } })), undefined, "which program to run is unclear");
  assert.equal(ask(npmCache({ bin: { "fake-acp": "../../../outside.js" } })), undefined, "a program outside the package");
  assert.equal(ask(npmCache({ script: "#!/bin/sh\n" })), undefined, "not a node program");
  const cache = npmCache();
  assert.equal(ask(cache, ["-y", "@acme/fake-acp@^1.2.3"]), undefined, "a range: npm decides the version");
  assert.equal(ask(cache, ["-y", "@acme/fake-acp"]), undefined, "no version");
  assert.equal(ask(cache, ["@acme/fake-acp@1.2.3"]), undefined, "without -y npx asks first");
  assert.equal(ask(cache, undefined, "my-agent"), undefined, "not npx");
  assert.equal(ask(cache, undefined, "npx", { ...env(cache), PATH: cache }), undefined, "no node on PATH");
  assert.equal(ask(path.join(cache, "missing")), undefined, "nothing fetched yet");
  // From the cache's own parent: on Windows the temporary folder can be on another drive, with no relative path to it.
  const cwd = process.cwd();
  process.chdir(path.dirname(cache));
  try {
    assert.equal(ask(path.basename(cache)), undefined, "a cache relative to a folder only npx knows");
  } finally {
    process.chdir(cwd);
  }
});

test("an agent whose npx package is already there starts without npm", async () => {
  const cache = npmCache({ script: `#!/usr/bin/env node\nawait import(${JSON.stringify(pathToFileURL(mockMain).href)});\n` });
  const core = await SynapseCore.open({ workspace: makeRepo(SHOP), ephemeral: true });
  try {
    // npm could only fail here: it is offline and knows no such package.
    const agent = await core.agents.add({ id: "fake", command: "npx", args: ["-y", "@acme/fake-acp@1.2.3"], env: { npm_config_cache: cache, npm_config_offline: "true" }, start: true });
    assert.equal(agent.status, "idle");
  } finally {
    await core.close();
  }
});
