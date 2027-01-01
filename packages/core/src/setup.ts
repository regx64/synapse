import * as fs from "node:fs";
import * as path from "node:path";
import type { DoctorCheck, PresetInfo } from "@synapse/protocol";
import type { SynapseConfig } from "./config.js";
import { runGit } from "./git.js";
import { sandboxAvailable, sandboxMissingReason } from "./sandbox.js";

/** The test and setup commands a repository's own files point to. */
export interface DetectedProject {
  testCommand?: string;
  setupCommand?: string;
  detectedFrom?: string;
}

const exists = (root: string, file: string) => fs.existsSync(path.join(root, file));
const read = (root: string, file: string): string | undefined => {
  try {
    return fs.readFileSync(path.join(root, file), "utf8");
  } catch {
    return undefined;
  }
};

/**
 * Finds how a repository runs its tests, from its manifest files only (no
 * command is run). The first ecosystem that matches wins: Node, Rust, Go,
 * Python, JVM, Deno, then a Makefile `test` target.
 */
export function detectProject(root: string, platform: NodeJS.Platform = process.platform): DetectedProject {
  const pkgText = read(root, "package.json");
  if (pkgText !== undefined) {
    let pkg: { scripts?: Record<string, string>; dependencies?: object; devDependencies?: object } = {};
    try {
      pkg = JSON.parse(pkgText);
    } catch {
      /* not valid JSON: treat as no scripts */
    }
    const test = pkg.scripts?.test;
    // npm init writes a test script that only fails.
    if (test && !/no test specified/.test(test)) {
      const hasDeps = Object.keys(pkg.dependencies ?? {}).length + Object.keys(pkg.devDependencies ?? {}).length > 0;
      const pm = exists(root, "pnpm-lock.yaml")
        ? { test: "pnpm test", setup: "pnpm install --frozen-lockfile", lock: "pnpm-lock.yaml" }
        : exists(root, "yarn.lock")
          ? { test: "yarn test", setup: "yarn install", lock: "yarn.lock" }
          : exists(root, "bun.lock") || exists(root, "bun.lockb")
            ? { test: "bun run test", setup: "bun install --frozen-lockfile", lock: exists(root, "bun.lock") ? "bun.lock" : "bun.lockb" }
            : exists(root, "package-lock.json")
              ? { test: "npm test", setup: "npm ci", lock: "package-lock.json" }
              : { test: "npm test", setup: "npm install", lock: undefined };
      return {
        testCommand: pm.test,
        setupCommand: hasDeps ? pm.setup : undefined,
        detectedFrom: ["package.json scripts.test", pm.lock].filter(Boolean).join(", "),
      };
    }
  }
  if (exists(root, "Cargo.toml")) return { testCommand: "cargo test", detectedFrom: "Cargo.toml" };
  if (exists(root, "go.mod")) return { testCommand: "go test ./...", detectedFrom: "go.mod" };

  const pyFiles = ["pyproject.toml", "setup.py", "setup.cfg", "requirements.txt", "pytest.ini", "tox.ini"].filter((f) => exists(root, f));
  const pyTests = safeList(root).some((f) => /^test_.*\.py$|_test\.py$/.test(f)) || exists(root, "tests") || exists(root, "conftest.py");
  if (pyFiles.length || pyTests) {
    const usesPytest = exists(root, "pytest.ini") || exists(root, "conftest.py") || pyFiles.some((f) => /pytest/.test(read(root, f) ?? ""));
    const python = platform === "win32" ? "python" : "python3";
    if (exists(root, "uv.lock")) return { testCommand: usesPytest ? "uv run pytest" : "uv run python -m unittest -q", setupCommand: "uv sync", detectedFrom: "uv.lock" };
    if (exists(root, "poetry.lock")) return { testCommand: usesPytest ? "poetry run pytest" : "poetry run python -m unittest -q", setupCommand: "poetry install", detectedFrom: "poetry.lock" };
    return { testCommand: usesPytest ? `${python} -m pytest -q` : `${python} -m unittest -q`, detectedFrom: [...pyFiles, pyTests && !pyFiles.length ? "test files" : ""].filter(Boolean).join(", ") };
  }

  if (exists(root, "build.gradle") || exists(root, "build.gradle.kts")) {
    const wrapper = exists(root, platform === "win32" ? "gradlew.bat" : "gradlew");
    return { testCommand: wrapper ? (platform === "win32" ? "gradlew.bat test" : "./gradlew test") : "gradle test", detectedFrom: exists(root, "build.gradle") ? "build.gradle" : "build.gradle.kts" };
  }
  if (exists(root, "pom.xml")) return { testCommand: "mvn -q test", detectedFrom: "pom.xml" };
  if (exists(root, "deno.json") || exists(root, "deno.jsonc")) return { testCommand: "deno test", detectedFrom: exists(root, "deno.json") ? "deno.json" : "deno.jsonc" };
  if (/^test\s*:/m.test(read(root, "Makefile") ?? "")) return { testCommand: "make test", detectedFrom: "Makefile" };
  return {};
}

function safeList(root: string): string[] {
  try {
    return fs.readdirSync(root);
  } catch {
    return [];
  }
}

/** The path of `command` on PATH (with PATHEXT on Windows), without running it. */
export function findOnPath(command: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | undefined {
  if (path.isAbsolute(command)) return fs.existsSync(command) ? command : undefined;
  const dirs = (env.PATH ?? env.Path ?? "").split(path.delimiter).filter(Boolean);
  const exts = platform === "win32" ? ["", ...(env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)] : [""];
  for (const dir of dirs) {
    for (const ext of exts) {
      const p = path.join(dir, command + ext);
      try {
        if (fs.statSync(p).isFile()) return p;
      } catch {
        /* not here */
      }
    }
  }
  return undefined;
}

export interface DiagnoseDeps {
  repoRoot: string;
  baseRef: string;
  config: SynapseConfig;
  presets: PresetInfo[];
  /** Variable names set in the caller's environment (never values). */
  clientEnv?: string[];
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  sandbox?: () => "bwrap" | "seatbelt" | null;
}

const MIN_GIT: [number, number] = [2, 38];

/** What Synapse needs on this machine, checked from the core's side. */
export async function diagnose(d: DiagnoseDeps): Promise<DoctorCheck[]> {
  const env = d.env ?? process.env;
  const platform = d.platform ?? process.platform;
  const checks: DoctorCheck[] = [];

  const gv = await runGit(d.repoRoot, ["--version"]);
  const m = /(\d+)\.(\d+)/.exec(gv.stdout);
  const gitOk = !!m && (Number(m[1]) > MIN_GIT[0] || (Number(m[1]) === MIN_GIT[0] && Number(m[2]) >= MIN_GIT[1]));
  checks.push({
    id: "git",
    status: gitOk ? "ok" : "fail",
    title: `git ${m ? `${m[1]}.${m[2]}` : "(version unknown)"}`,
    detail: gitOk ? undefined : `Synapse needs git ${MIN_GIT.join(".")} or later (for merge-tree).`,
    fix: gitOk ? undefined : "Update git (https://git-scm.com/downloads).",
  });
  checks.push({ id: "base", status: "ok", title: `base branch: ${d.baseRef}` });

  const c = d.config;
  if (c.untrustedCommands) {
    checks.push({
      id: "trust",
      status: "warn",
      title: "the repository's commands are not trusted yet, so they do not run",
      detail: c.untrustedCommands.commands.join("\n"),
      fix: `Look at them, then: synapse trust ${c.untrustedCommands.fingerprint}`,
    });
  } else if (!c.testCommand) {
    checks.push({
      id: "tests",
      status: "warn",
      title: "no test command: reviews cannot test the merged result",
      fix: "synapse init",
    });
  } else {
    checks.push({ id: "tests", status: "ok", title: `test command: ${c.testCommand}${c.setupCommand ? ` (setup: ${c.setupCommand})` : ""}` });
  }
  if (c.policyIgnored?.length) {
    checks.push({
      id: "policy",
      status: "warn",
      title: "the repository's config asks for wider agent permissions, which are not applied",
      detail: c.policyIgnored.join("\n"),
      fix: 'To accept them, put them in .synapse/config.json, or set "trustRepoPolicy": true there.',
    });
  }

  const mode = c.sandbox ?? "auto";
  if (mode === "off") {
    checks.push({ id: "sandbox", status: "warn", title: "agent sandbox: off (your .synapse/config.json)" });
  } else {
    const kind = (d.sandbox ?? sandboxAvailable)();
    checks.push(
      kind
        ? { id: "sandbox", status: "ok", title: `agent sandbox: ${kind === "bwrap" ? "bubblewrap" : "Seatbelt"}` }
        : {
            id: "sandbox",
            status: mode === "on" ? "fail" : "warn",
            title: mode === "on" ? "agent sandbox: required, but there is none here, so agents do not start" : "agent sandbox: none, agents' own tools run unconfined",
            detail: sandboxMissingReason(),
          },
    );
  }

  const client = new Set(d.clientEnv ?? []);
  for (const p of d.presets) {
    if (p.id === "mock") continue;
    const cmd = findOnPath(p.command, env, platform);
    const keyOk = !p.requiresEnv || p.requiresEnv.anyOf.some((k) => env[k]);
    const late = p.requiresEnv && !keyOk ? p.requiresEnv.anyOf.filter((k) => client.has(k)) : [];
    const problems: string[] = [];
    const fixes: string[] = [];
    if (!cmd) {
      problems.push(`\`${p.command}\` is not on PATH`);
      fixes.push(installHint(p, platform));
    }
    if (!keyOk) {
      if (late.length) {
        problems.push(`${late.join(" / ")} is set in your shell but not in synapse-core's environment (it started before you set it)`);
        fixes.push("synapse core stop, then run your command again");
      } else {
        problems.push(`needs one of ${p.requiresEnv!.anyOf.join(", ")}`);
        fixes.push(p.transport === "claude-cli" ? "Set ANTHROPIC_API_KEY, or use your own CLI sign-in: synapse agent terminal <id>" : `Set ${p.requiresEnv!.anyOf[0]}`);
      }
    }
    // claude-cli in a terminal uses the CLI's own sign-in, so a missing key only limits the chat panel.
    const terminalOnly = p.transport === "claude-cli" && cmd && !keyOk && !late.length;
    checks.push({
      id: `preset:${p.id}`,
      status: problems.length === 0 ? "ok" : "warn",
      title: `${p.name} (${p.id}): ${problems.length === 0 ? "ready" : terminalOnly ? "terminal only (your CLI sign-in)" : "not ready"}`,
      detail: problems.join("; ") || undefined,
      fix: fixes.join("; ") || undefined,
    });
  }
  return checks;
}

function installHint(p: PresetInfo, platform: NodeJS.Platform): string {
  if (p.command === "npx") return "Install Node.js 22 or later (https://nodejs.org), which brings npx.";
  if (p.command === "claude") return platform === "win32" ? "irm https://claude.ai/install.ps1 | iex" : "curl -fsSL https://claude.ai/install.sh | bash";
  if (p.command === "gemini") return "npm install -g @google/gemini-cli";
  return `Install ${p.command}, or set presets.${p.id}.command in .synapse/config.json.`;
}
