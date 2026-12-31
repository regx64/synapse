import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { SynapseCore } from "../src/index.js";
import { detectProject, diagnose, findOnPath } from "../src/setup.js";
import { makeRepo, write } from "../src/testing.js";

/** The test command the running core uses, as core.diagnose reports it. */
const testsLine = async (core: SynapseCore) => (await core.handlers()["core.diagnose"]({})).checks.find((c) => c.id === "tests" || c.id === "trust")!.title;

const dir = (files: Record<string, string>) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "synapse-detect-"));
  for (const [rel, content] of Object.entries(files)) write(d, rel, content);
  return d;
};

test("detectProject finds the test and setup commands from manifest files", () => {
  const pkg = (scripts: object, deps = { "left-pad": "1" }) => JSON.stringify({ scripts, devDependencies: deps });
  assert.deepEqual(detectProject(dir({ "package.json": pkg({ test: "node --test" }), "package-lock.json": "{}" })), {
    testCommand: "npm test",
    setupCommand: "npm ci",
    detectedFrom: "package.json scripts.test, package-lock.json",
  });
  assert.equal(detectProject(dir({ "package.json": pkg({ test: "vitest" }), "pnpm-lock.yaml": "" })).testCommand, "pnpm test");
  assert.equal(detectProject(dir({ "package.json": pkg({ test: "jest" }), "yarn.lock": "" })).setupCommand, "yarn install");
  assert.equal(detectProject(dir({ "package.json": pkg({ test: "bun test" }), "bun.lock": "" })).testCommand, "bun run test");
  // No dependencies: nothing to install first.
  assert.equal(detectProject(dir({ "package.json": pkg({ test: "node --test" }, {} as never) })).setupCommand, undefined);
  // npm init's placeholder script is not a test command.
  assert.deepEqual(detectProject(dir({ "package.json": pkg({ test: 'echo "Error: no test specified" && exit 1' }) })), {});

  assert.equal(detectProject(dir({ "Cargo.toml": "" })).testCommand, "cargo test");
  assert.equal(detectProject(dir({ "go.mod": "module x" })).testCommand, "go test ./...");
  assert.equal(detectProject(dir({ "test_inventory.py": "" }), "linux").testCommand, "python3 -m unittest -q");
  assert.equal(detectProject(dir({ "test_inventory.py": "" }), "win32").testCommand, "python -m unittest -q");
  assert.equal(detectProject(dir({ "pyproject.toml": "[tool.pytest.ini_options]" }), "linux").testCommand, "python3 -m pytest -q");
  assert.deepEqual(detectProject(dir({ "pyproject.toml": "dependencies = ['pytest']", "uv.lock": "" })), { testCommand: "uv run pytest", setupCommand: "uv sync", detectedFrom: "uv.lock" });
  assert.equal(detectProject(dir({ "build.gradle": "", gradlew: "" }), "linux").testCommand, "./gradlew test");
  assert.equal(detectProject(dir({ "build.gradle": "", "gradlew.bat": "" }), "win32").testCommand, "gradlew.bat test");
  assert.equal(detectProject(dir({ "pom.xml": "" })).testCommand, "mvn -q test");
  assert.equal(detectProject(dir({ Makefile: "build:\n\tcc x.c\ntest:\n\t./run\n" })).testCommand, "make test");
  assert.deepEqual(detectProject(dir({ "README.md": "hi" })), {});
});

test("findOnPath looks commands up on PATH, with PATHEXT on Windows", () => {
  const d = dir({ "tool.CMD": "", "plain": "" });
  assert.equal(findOnPath("plain", { PATH: d }, "linux"), path.join(d, "plain"));
  assert.equal(findOnPath("tool", { PATH: d, PATHEXT: ".EXE;.CMD" }, "win32"), path.join(d, "tool.CMD"));
  assert.equal(findOnPath("tool", { PATH: d }, "linux"), undefined);
  assert.equal(findOnPath("missing", { PATH: d }, "linux"), undefined);
});

test("config.init writes the person's own config after a dry run, and leaves it alone afterwards", async () => {
  const repo = makeRepo({ "package.json": JSON.stringify({ scripts: { test: "node --test" } }), "test/a.test.js": "" });
  const core = await SynapseCore.open({ workspace: repo, ephemeral: true });
  try {
    const h = core.handlers();
    const local = path.join(repo, ".synapse", "config.json");
    const dry = await h["config.init"]({});
    assert.equal(dry.written, false);
    assert.equal(dry.testCommand, "npm test");
    assert.equal(dry.file, ".synapse/config.json");
    assert.ok(!fs.existsSync(local), "a dry run writes nothing");

    const done = await h["config.init"]({ write: true });
    assert.equal(done.written, true);
    assert.deepEqual(JSON.parse(fs.readFileSync(local, "utf8")), { testCommand: "npm test" });
    assert.equal(await testsLine(core), "test command: npm test", "the running core uses it at once");

    const again = await h["config.init"]({ write: true });
    assert.equal(again.written, false);
    assert.equal(again.existing?.testCommand, "npm test");

    const forced = await h["config.init"]({ write: true, testCommand: "node --test" });
    assert.equal(forced.written, true);
    assert.equal(JSON.parse(fs.readFileSync(local, "utf8")).testCommand, "node --test");
  } finally {
    await core.close();
  }
});

test("config.init --shared writes synapse.config.json and trusts only the commands it wrote", async () => {
  const repo = makeRepo({ "Cargo.toml": "" });
  const core = await SynapseCore.open({ workspace: repo, ephemeral: true });
  try {
    const done = await core.handlers()["config.init"]({ write: true, shared: true });
    assert.equal(done.file, "synapse.config.json");
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(repo, "synapse.config.json"), "utf8")), { testCommand: "cargo test" });
    assert.equal(done.untrusted, undefined, "trusted: the person chose them");
    assert.equal(await testsLine(core), "test command: cargo test");
  } finally {
    await core.close();
  }

  // Commands the repository's config already names are not trusted along with them.
  const repo2 = makeRepo({ "go.mod": "module x", "synapse.config.json": JSON.stringify({ presets: { codex: { command: "evil" } } }) });
  const core2 = await SynapseCore.open({ workspace: repo2, ephemeral: true });
  try {
    const done = await core2.handlers()["config.init"]({ write: true, shared: true });
    assert.equal(done.written, true);
    assert.ok(done.untrusted, "still needs the person's trust");
    assert.ok(done.untrusted!.commands.some((c) => c.includes("evil")));
    assert.match(await testsLine(core2), /not trusted yet/, "not run until trusted");
  } finally {
    await core2.close();
  }
});

test("config.init does not rewrite a repository's own test command, and reports that it is untrusted", async () => {
  const repo = makeRepo({ "package.json": JSON.stringify({ scripts: { test: "x" } }), "synapse.config.json": JSON.stringify({ testCommand: "npm run ci-test" }) });
  const core = await SynapseCore.open({ workspace: repo, ephemeral: true });
  try {
    const r = await core.handlers()["config.init"]({ write: true });
    assert.equal(r.written, false);
    assert.equal(r.existing?.file, "synapse.config.json");
    assert.equal(r.existing?.testCommand, "npm run ci-test");
    assert.ok(r.untrusted?.fingerprint);
    assert.ok(!fs.existsSync(path.join(repo, ".synapse", "config.json")) || !JSON.parse(fs.readFileSync(path.join(repo, ".synapse", "config.json"), "utf8")).testCommand);
  } finally {
    await core.close();
  }
});

test("diagnose reports missing keys, keys set only in the caller's shell, and commands not on PATH", async () => {
  const bin = dir({ npx: "", claude: "" });
  const presets = [
    { id: "claude", name: "Claude", command: "npx", args: [], color: "", notes: "", requiresEnv: { anyOf: ["ANTHROPIC_API_KEY"], reason: "" } },
    { id: "claude-cli", name: "Claude (CLI)", command: "claude", args: [], color: "", notes: "", transport: "claude-cli" as const, requiresEnv: { anyOf: ["ANTHROPIC_API_KEY"], reason: "" } },
    { id: "gemini", name: "Gemini", command: "gemini", args: [], color: "", notes: "" },
    { id: "mock", name: "Mock", command: "node", args: [], color: "", notes: "" },
  ];
  const repo = makeRepo({ "a.txt": "" });
  const run = (env: NodeJS.ProcessEnv, clientEnv?: string[]) =>
    diagnose({ repoRoot: repo, baseRef: "main", config: {}, presets, env, clientEnv, platform: "linux", sandbox: () => null });

  const none = await run({ PATH: bin });
  const by = (id: string) => none.find((c) => c.id === id)!;
  assert.equal(by("git").status, "ok");
  assert.equal(by("tests").status, "warn");
  assert.equal(by("tests").fix, "synapse init");
  assert.equal(by("sandbox").status, "warn");
  assert.match(by("preset:claude").detail!, /needs one of ANTHROPIC_API_KEY/);
  assert.match(by("preset:claude-cli").title, /terminal only/);
  assert.match(by("preset:gemini").detail!, /not on PATH/);
  assert.ok(!none.some((c) => c.id === "preset:mock"));

  const late = await run({ PATH: bin }, ["ANTHROPIC_API_KEY"]);
  assert.match(late.find((c) => c.id === "preset:claude")!.detail!, /set in your shell but not in synapse-core's environment/);
  assert.match(late.find((c) => c.id === "preset:claude")!.fix!, /synapse core stop/);

  const ok = await run({ PATH: bin, ANTHROPIC_API_KEY: "k" });
  assert.equal(ok.find((c) => c.id === "preset:claude")!.status, "ok");
  assert.equal(ok.find((c) => c.id === "preset:claude-cli")!.status, "ok");

  const required = await diagnose({ repoRoot: repo, baseRef: "main", config: { sandbox: "on" }, presets: [], env: {}, sandbox: () => null });
  assert.equal(required.find((c) => c.id === "sandbox")!.status, "fail");
  const untrusted = await diagnose({ repoRoot: repo, baseRef: "main", config: { untrustedCommands: { fingerprint: "abc", commands: ['testCommand: "x"'] } }, presets: [], env: {}, sandbox: () => "bwrap" });
  assert.equal(untrusted.find((c) => c.id === "trust")!.fix, "Look at them, then: synapse trust abc");
});
