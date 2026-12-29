import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export interface Launch {
  command: string;
  args: string[];
  /** PATH with the package's own programs first, as npx sets it. */
  env: Record<string, string>;
}

/** `name@1.2.3`: npx may only be skipped when the version leaves nothing for npm to decide. */
const EXACT_SPEC = /^((?:@\w[\w.-]*\/)?\w[\w.-]*)@(\d+\.\d+\.\d+(?:-[\w.-]+)?)$/;

/**
 * For `npx -y <package>@<exact version> …`: the same program run with node
 * directly, when npx has already fetched it. npx loads npm on every start only
 * to find that out, which costs most of an agent's start-up time.
 *
 * Synapse does not install or ship anything here (docs/agent-terms.md): the
 * first start is npx's, and so is every start where the copy in npm's cache is
 * not surely the package asked for (undefined).
 */
export function installedNpxLaunch(command: string, args: string[], env: NodeJS.ProcessEnv): Launch | undefined {
  if (command !== "npx" || (args[0] !== "-y" && args[0] !== "--yes")) return undefined;
  const [, name, version] = EXACT_SPEC.exec(args[1] ?? "") ?? [];
  if (!name || !version) return undefined;
  const node = nodeOnPath(env);
  if (!node) return undefined;
  const root = path.join(npmCacheDir(env), "_npx");
  // A relative cache folder is relative to where npx runs, not to here.
  if (!path.isAbsolute(root)) return undefined;
  let installs: string[];
  try {
    installs = fs.readdirSync(root);
  } catch {
    return undefined;
  }
  for (const install of installs) {
    const modules = path.join(root, install, "node_modules");
    const program = programOf(modules, name, version);
    if (!program) continue;
    const key = keyOf(env, "PATH") ?? "PATH";
    return { command: node, args: [program, ...args.slice(2)], env: { [key]: `${path.join(modules, ".bin")}${path.delimiter}${env[key]}` } };
  }
  return undefined;
}

/** The node program npx would run for the package, if it is completely installed in `modules`. */
function programOf(modules: string, name: string, version: string): string | undefined {
  try {
    const dir = path.join(modules, name);
    const pkg = readJson(path.join(dir, "package.json")) as { name?: string; version?: string; bin?: string | Record<string, string> };
    if (pkg.name !== name || pkg.version !== version) return undefined;
    // npm writes this record last: without it the install did not finish.
    const record = readJson(path.join(modules, ".package-lock.json")) as { packages?: Record<string, { version?: string }> };
    if (record.packages?.[`node_modules/${name}`]?.version !== version) return undefined;
    // As npx picks it: the only program, or the one named like the package.
    const bins = typeof pkg.bin === "string" ? [pkg.bin] : [...new Set(Object.values(pkg.bin ?? {}))];
    const bin = bins.length === 1 ? bins[0] : (pkg.bin as Record<string, string> | undefined)?.[name.replace(/^.*\//, "")];
    if (typeof bin !== "string") return undefined;
    const program = path.join(dir, bin);
    if (!program.startsWith(dir + path.sep)) return undefined;
    return /^#!.*\bnode\b/.test(fs.readFileSync(program, "utf8")) ? program : undefined;
  } catch {
    return undefined;
  }
}

const readJson = (file: string): unknown => JSON.parse(fs.readFileSync(file, "utf8"));

/** npm's cache folder: npm_config_cache, or npm's default. One set only in an .npmrc is not looked up; npx runs then. */
function npmCacheDir(env: NodeJS.ProcessEnv): string {
  const set = variable(env, "npm_config_cache");
  if (set) return set;
  if (process.platform === "win32") return path.join(variable(env, "LOCALAPPDATA") ?? path.join(os.homedir(), "AppData", "Local"), "npm-cache");
  return path.join(os.homedir(), ".npm");
}

/** The node npx would use. Not process.execPath: inside the IDE that is Electron. */
function nodeOnPath(env: NodeJS.ProcessEnv): string | undefined {
  const exe = process.platform === "win32" ? "node.exe" : "node";
  for (const dir of (variable(env, "PATH") ?? "").split(path.delimiter)) {
    // A relative entry would be looked up in the agent's worktree.
    if (!path.isAbsolute(dir)) continue;
    const file = path.join(dir, exe);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return file;
    } catch {
      /* not here */
    }
  }
  return undefined;
}

/** Windows writes `Path`, and npm reads its settings in any case. */
function keyOf(env: NodeJS.ProcessEnv, name: string): string | undefined {
  return env[name] ? name : Object.keys(env).find((k) => env[k] && k.toLowerCase() === name.toLowerCase());
}

function variable(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const key = keyOf(env, name);
  return key ? env[key] : undefined;
}
