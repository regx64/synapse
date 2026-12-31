import type { AgentOwnership, AgentState, CallSite, Conflict } from "@synapse/protocol";
import { GitError, predictMergeConflicts, runGit } from "./git.js";
import type { FileDetail } from "./ownership.js";
import { posix } from "node:path";
import { languageFor, type CallRef, type ImportBinding, type ParsedFile } from "./symbols.js";
import { CONCURRENCY, mapLimit, nowIso, shortHash } from "./util.js";

/**
 * Finds conflicts between agents before anything is merged:
 *
 *  - same-symbol:      two agents change the same symbol;
 *  - signature-change: one agent changes (or removes) a function's signature
 *                      while another agent's new or changed code calls it.
 *                      This merges cleanly as text and still breaks;
 *  - text-conflict:    the agents' work would not merge cleanly as text;
 *  - same-file:        two agents edit different symbols of one file (info).
 */

export interface DetectInput {
  agents: AgentState[];
  ownership: AgentOwnership[];
  details: (agentId: string) => Map<string, FileDetail>;
  /** Paths that conflict textually, keyed by `pairKey(a, b)`. */
  textConflicts: Map<string, string[]>;
  /**
   * Methods ("path::Class.method") whose name other types define too (see
   * findAmbiguousMethods): a call through an object cannot be told apart
   * from a call to one of those, so it is not counted.
   */
  ambiguousMethods?: Set<string>;
}

export const pairKey = (a: string, b: string) => [a, b].sort().join("|");

const family = (p: string) => {
  const l = languageFor(p);
  return l === "typescript" || l === "tsx" || l === "javascript" ? "js" : l;
};

function conflictId(kind: string, agents: string[], path: string, symbol?: string): string {
  return `${kind}-${shortHash([kind, [...agents].sort().join(","), path, symbol ?? ""].join("|"), 10)}`;
}

export function detectConflicts(input: DetectInput): Conflict[] {
  const names = new Map(input.agents.map((a) => [a.id, a.name]));
  const nameOf = (id: string) => names.get(id) ?? id;
  const now = nowIso();
  const conflicts: Conflict[] = [];
  const own = input.ownership.filter((o) => names.has(o.agentId));

  // --- same-symbol and same-file -------------------------------------------
  const bySymbol = new Map<string, { path: string; symbol: string; agents: Map<string, string> }>();
  const byFile = new Map<string, Set<string>>();
  for (const o of own) {
    for (const f of o.files) {
      if (!byFile.has(f.path)) byFile.set(f.path, new Set());
      byFile.get(f.path)!.add(o.agentId);
      for (const s of f.symbols) {
        const key = `${f.path}::${s.name}`;
        if (!bySymbol.has(key)) bySymbol.set(key, { path: f.path, symbol: s.name, agents: new Map() });
        bySymbol.get(key)!.agents.set(o.agentId, s.change);
      }
    }
  }
  const pathsWithSymbolConflict = new Set<string>();
  for (const { path, symbol, agents } of bySymbol.values()) {
    if (agents.size < 2) continue;
    const ids = [...agents.keys()].sort();
    pathsWithSymbolConflict.add(path);
    const parts = ids.map((id) => `${nameOf(id)} (${agents.get(id)})`).join(" and ");
    conflicts.push({
      id: conflictId("same-symbol", ids, path, symbol),
      kind: "same-symbol",
      severity: "error",
      agents: ids,
      path,
      symbol,
      message: `${parts} are both changing \`${symbol}\` in ${path}.`,
      firstSeen: now,
    });
  }

  // --- signature-change ------------------------------------------------------
  for (const owner of own) {
    for (const file of owner.files) {
      for (const sym of file.symbols) {
        const breaking = (sym.signatureChanged || sym.change === "removed") && (sym.kind === "function" || sym.kind === "method");
        if (!breaking) continue;
        const shortName = shortNameOf(sym.name);
        // Moved, not removed: the same agent adds it to another file of the same package (Go, Java), where callers need no change.
        const samePackage = (p: string) => (family(p) === "go" || family(p) === "java") && posix.dirname(p) === posix.dirname(file.path);
        if (
          sym.change === "removed" &&
          owner.files.some((f) => f.path !== file.path && samePackage(f.path) && f.symbols.some((x) => x.change === "added" && x.kind === sym.kind && x.name === sym.name))
        )
          continue;
        const ownerOf = (name: string) => name.slice(0, Math.max(0, name.lastIndexOf(".")));
        const fileDetail = input.details(owner.agentId).get(file.path);
        const ambiguous =
          sym.kind === "method" &&
          (!!input.ambiguousMethods?.has(`${file.path}::${sym.name}`) ||
            // Another type in the same file has a method of that name.
            [fileDetail?.oldParsed, fileDetail?.newParsed].some((p) =>
              p?.symbols.some((x) => x.kind === "method" && ownerOf(x.name) !== ownerOf(sym.name) && shortNameOf(x.name) === shortName),
            ));
        for (const other of own) {
          if (other.agentId === owner.agentId) continue;
          const newParams =
            sym.change === "removed" ? undefined : input.details(owner.agentId).get(file.path)?.newParsed?.symbols.find((s) => s.name === sym.name)?.params;
          const className = sym.kind === "method" && sym.name.includes(".") ? sym.name.slice(0, sym.name.lastIndexOf(".")).split(".").pop() : undefined;
          // The calling agent's own work may define a method of that name on another type.
          const shared =
            ambiguous ||
            (sym.kind === "method" &&
              [...input.details(other.agentId).values()].some((d) => d.newParsed?.symbols.some((x) => x.kind === "method" && x.name !== sym.name && shortNameOf(x.name) === shortName)));
          const sites = findCallSites(other.agentId, input.details(other.agentId), shortName, file.path, sym.kind === "method", className).filter(
            (c) =>
              !shared ||
              !c.member ||
              (c.object !== undefined && (c.object === className || (c.path === file.path && /^(this|self)$/.test(c.object)))) ||
              (className !== undefined && receiverIs(className, shortName, c.text, input.details(other.agentId).get(c.path)?.newText ?? "", family(c.path))),
          );
          // A call that already fits the new signature is not a problem.
          const newSites = sites.filter((s) => s.isNew && !(sym.change !== "removed" && fits(s.argCount, newParams))).map(({ member: _m, object: _o, ...site }) => site);
          if (newSites.length === 0) continue;
          const ids = [owner.agentId, other.agentId];
          const what = sym.change === "removed" ? `removed \`${sym.name}\`` : `changed the signature of \`${sym.name}\` from \`${sym.oldSignature ?? "?"}\` to \`${sym.newSignature ?? "?"}\``;
          const where = newSites
            .slice(0, 3)
            .map((s) => `${s.path}:${s.line + 1}`)
            .join(", ");
          conflicts.push({
            id: conflictId("signature-change", ids, file.path, sym.name),
            kind: "signature-change",
            severity: "error",
            agents: ids,
            path: file.path,
            symbol: sym.name,
            message: `${nameOf(owner.agentId)} ${what} in ${file.path}, but ${nameOf(other.agentId)}'s work calls it (${where}${newSites.length > 3 ? ", …" : ""}). The merge may be clean as text and still break.`,
            signature: { owner: owner.agentId, old: sym.oldSignature, new: sym.newSignature },
            callSites: newSites,
            firstSeen: now,
          });
        }
      }
    }
  }

  // --- text-conflict ---------------------------------------------------------
  for (const [key, paths] of input.textConflicts) {
    const ids = key.split("|");
    for (const p of paths) {
      conflicts.push({
        id: conflictId("text-conflict", ids, p),
        kind: "text-conflict",
        severity: "error",
        agents: ids,
        path: p,
        message: `${ids.map(nameOf).join(" and ")} have changes to ${p} that will not merge cleanly.`,
        firstSeen: now,
      });
    }
  }

  // --- same-file (informational) ---------------------------------------------
  const textConflictPaths = new Set([...input.textConflicts.values()].flat());
  for (const [p, agents] of byFile) {
    if (agents.size < 2 || pathsWithSymbolConflict.has(p) || textConflictPaths.has(p)) continue;
    const ids = [...agents].sort();
    conflicts.push({
      id: conflictId("same-file", ids, p),
      kind: "same-file",
      severity: "info",
      agents: ids,
      path: p,
      message: `${ids.map(nameOf).join(" and ")} are editing different parts of ${p}.`,
      firstSeen: now,
    });
  }

  const order = { error: 0, warning: 1, info: 2 } as const;
  return conflicts.sort((a, b) => order[a.severity] - order[b.severity] || a.path.localeCompare(b.path));
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether the calling code states that a method call's receiver is an
 * instance of `cls`: `new Cls().m()`, a cast `((Cls) x).m()`, or a receiver
 * variable declared or annotated with that type in the calling file
 * (`x: Cls`, `x *Cls`, `Cls x`, `x = Cls(…)`, `x = new Cls(…)`, `x := &Cls{…}`).
 * Lets a call to a method whose name other types share count when the type
 * is written down.
 */
export function receiverIs(cls: string, method: string, callText: string, fileText: string, fam: string | undefined): boolean {
  const at = callText.lastIndexOf(`.${method}`);
  if (at <= 0) return false;
  // The call text can hold the whole statement (`return obj.close()`): look at what ends right before `.method`.
  const before = callText.slice(0, at).trimEnd();
  const C = escapeRe(cls);
  const G = "(<[^<>]*>)?";
  if (
    new RegExp(`new\\s+${C}\\s*${G}\\s*\\([^()]*\\)$`).test(before) ||
    new RegExp(`\\(\\s*\\(\\s*${C}\\s*${G}\\s*\\)\\s*[\\w$.]*\\s*\\)$`).test(before) ||
    new RegExp(`(^|[^\\w$.])${C}\\s*\\([^()]*\\)$`).test(before) ||
    new RegExp(`(^|[^\\w$.])&?${C}\\s*\\{[^{}]*\\}$`).test(before)
  )
    return true;
  const m = /(^|[^\w$.])([A-Za-z_$][\w$]*)$/.exec(before);
  if (!m) return false;
  const x = escapeRe(m[2]!);
  const typed: string[] = [];
  if (fam === "js") typed.push(`\\b${x}\\s*[?!]?:\\s*(Readonly<)?${C}\\b`, `\\b${x}\\s*=\\s*new\\s+${C}\\b`);
  else if (fam === "python") typed.push(`\\b${x}\\s*:\\s*(Optional\\[|["'])?${C}\\b`, `\\b${x}\\s*=\\s*${C}\\s*\\(`);
  else if (fam === "go") typed.push(`\\b${x}\\s+\\*?${C}\\b`, `\\b${x}\\s*:?=\\s*&?${C}\\s*\\{`, `\\bvar\\s+${x}\\s+\\*?${C}\\b`);
  else if (fam === "java") typed.push(`\\b${C}${G}\\s+${x}\\b`);
  else if (fam === "rust") typed.push(`\\b${x}\\s*:\\s*&?(mut\\s+)?${C}\\b`, `\\b${x}\\s*=\\s*${C}::`);
  return typed.some((t) => new RegExp(t).test(fileText));
}

const shortNameOf = (name: string) => (name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : name).replace(/~\d+$/, "");

function fits(argCount: number | undefined, params: { min: number; max: number } | undefined): boolean {
  if (argCount === undefined || !params) return false;
  return argCount >= params.min && argCount <= params.max;
}

/** Each parsed file's named and default imports by local name (the first one, as a lookup in order would find). */
const importIndex = new WeakMap<ParsedFile, Map<string, ImportBinding>>();
function namedImports(parsed: ParsedFile): Map<string, ImportBinding> {
  let m = importIndex.get(parsed);
  if (!m) {
    m = new Map();
    for (const b of parsed.imports) if ((b.kind === "named" || b.kind === "default") && !m.has(b.local)) m.set(b.local, b);
    importIndex.set(parsed, m);
  }
  return m;
}

function findCallSites(agentId: string, details: Map<string, FileDetail>, shortName: string, defPath: string, isMethod: boolean, className?: string): (CallSite & { member: boolean; object?: string })[] {
  const fam = family(defPath);
  const sites: (CallSite & { member: boolean; object?: string })[] = [];
  for (const d of details.values()) {
    const parsed = d.newParsed;
    if (!parsed || family(d.path) !== fam) continue;
    const imports = namedImports(parsed);
    for (const call of parsed.calls) {
      const binding = imports.get(call.callee);
      const name = binding?.kind === "named" ? binding.imported : call.callee;
      if (name !== shortName && !(binding?.kind === "default")) continue;
      if (binding?.kind === "default" && call.callee !== shortName && !moduleMatches(d.path, binding.source, defPath)) continue;
      if (!refersTo(d.path, parsed, call, binding, defPath, isMethod, { className, text: d.newText ?? undefined })) continue;
      // Written by this agent: in a new file or function, or a call that is not in the file it started from.
      // A call that was already there is merged with whatever the other agent did to it (it may have updated it).
      const isNew =
        d.status === "added" ||
        (call.inSymbol !== undefined && d.changedSymbols.has(call.inSymbol) && !d.oldParsed?.symbols.some((x) => x.name === call.inSymbol)) ||
        !(d.oldText ?? "").includes(call.text);
      sites.push({ agentId, path: d.path, inSymbol: call.inSymbol, line: call.line, text: call.text, isNew, argCount: call.argCount, member: call.member, object: call.object });
    }
  }
  return sites;
}

/**
 * Whether a call in `callPath` can refer to the function or method defined
 * in `defPath`, resolved through imports:
 *
 *  - a call through a module, package or class (`pricing.apply()`, Go
 *    `pkg.F()`, Java `Pricing.apply()`, Rust `crate::pricing::apply()`)
 *    refers to it only if that name resolves to `defPath`;
 *  - a method call (`obj.add()`) refers to it only if the calling file can
 *    see where it is defined: it imports that file or package, mentions the
 *    class, or (Go, Java) is in the same package;
 *  - a plain call: JavaScript/TypeScript and Python follow imports; Go sees
 *    its own package (folder) and dot imports; Java its own package and
 *    static imports; Rust `use` declarations.
 *
 * Files without imports (scripts) stay a possible match, so real conflicts
 * are not missed.
 */
export function refersTo(
  callPath: string,
  parsed: ParsedFile,
  call: CallRef,
  binding: ImportBinding | undefined,
  defPath: string,
  isMethod: boolean,
  opts: { className?: string; text?: string } = {},
): boolean {
  if (callPath === defPath) return true;
  const fam = family(callPath);
  const sameDir = posix.dirname(callPath) === posix.dirname(defPath);
  const resolves = (b: ImportBinding) =>
    moduleMatches(callPath, b.source, defPath) ||
    (fam === "rust" && b.kind === "named" && moduleMatches(callPath, `${b.source}::${b.imported}`, defPath)) ||
    // Python `from . import models` / `from pkg import models`: the name can be a module of the package.
    (fam === "python" && b.kind === "named" && moduleMatches(callPath, b.source.endsWith(".") ? `${b.source}${b.imported}` : `${b.source}.${b.imported}`, defPath));
  const wildcard = () => parsed.imports.some((b) => b.kind === "wildcard" && resolves(b));

  // Through a module, package or class name.
  if (call.member && call.object) {
    if (fam === "rust" && /^(crate|super|self)(::|$)/.test(call.object)) return moduleMatches(callPath, call.object, defPath);
    const head = fam === "rust" ? call.object.split("::")[0]! : call.object;
    const ns = parsed.imports.find((b) => b.local === head && b.kind !== "wildcard");
    if (ns && (ns.kind === "namespace" || fam === "java" || fam === "rust")) {
      if (fam === "rust" && call.object.includes("::")) {
        const rest = call.object.split("::").slice(1).join("::");
        return moduleMatches(callPath, `${ns.source}::${ns.imported}::${rest}`, defPath) || moduleMatches(callPath, `${ns.source}::${rest}`, defPath);
      }
      return resolves(ns);
    }
  }

  // A method is only reached through an object or class (`x.m()`, `this.m()`, `Cls.m()`); a bare
  // `m()` in another file is a function of that name, never the method. Except Java's static
  // imports (`import static pkg.Cls.m;` or `.*`), which bring a static method in by its bare name.
  if (isMethod && !call.member && !(fam === "java" && (binding ? resolves(binding) : wildcard()))) return false;

  // A method, or a call through an object: the calling file must be able to see the definition.
  if (call.member || isMethod) {
    if ((fam === "go" || fam === "java") && sameDir) return true;
    if (seesFile(parsed, callPath, defPath, () => parsed.imports.some(resolves))) return true;
    if (opts.className && opts.text && new RegExp(`\\b${opts.className.replace(/[^\w$]/g, "")}\\b`).test(opts.text)) return true;
    return !parsed.hasImports && fam !== "go" && fam !== "java" && fam !== "rust";
  }

  // Plain calls.
  if (fam === "go") return sameDir || wildcard();
  if (fam === "java") return sameDir || (binding ? resolves(binding) : wildcard());
  if (fam === "rust") return binding ? resolves(binding) : wildcard();
  if (fam !== "js" && fam !== "python") return true;
  if (binding) return resolves(binding);
  if (wildcard()) return true;
  // A function of that name defined in the calling file shadows the other one.
  if (parsed.symbols.some((s) => s.name === call.callee && (s.kind === "function" || s.kind === "class"))) return false;
  // In a module, a free name that is neither imported nor defined is not another file's function.
  return !parsed.hasImports;
}

/** Whether a parsed file imports the file that defines something: the same for every call in it, so asked once. */
const sees = new WeakMap<ParsedFile, Map<string, boolean>>();
function seesFile(parsed: ParsedFile, callPath: string, defPath: string, compute: () => boolean): boolean {
  let m = sees.get(parsed);
  if (!m) sees.set(parsed, (m = new Map()));
  const key = `${callPath}\0${defPath}`;
  let v = m.get(key);
  if (v === undefined) m.set(key, (v = compute()));
  return v;
}

const JS_EXTS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

/** moduleMatches results: a pure function of three strings, asked over and over in large repositories. */
const moduleMatchCache = new Map<string, boolean>();

/** Whether an import specifier written in `fromPath` resolves to `targetPath` (repo-relative, `/`-separated). */
export function moduleMatches(fromPath: string, source: string, targetPath: string): boolean {
  const key = `${fromPath}\0${source}\0${targetPath}`;
  let v = moduleMatchCache.get(key);
  if (v === undefined) {
    v = moduleMatchesUncached(fromPath, source, targetPath);
    if (moduleMatchCache.size > 100_000) moduleMatchCache.clear();
    moduleMatchCache.set(key, v);
  }
  return v;
}

function moduleMatchesUncached(fromPath: string, source: string, targetPath: string): boolean {
  const fam = family(fromPath);
  if (fam === "js") {
    if (source.startsWith(".")) {
      const base = posix.normalize(posix.join(posix.dirname(fromPath), source));
      const stems = [base, base.replace(/\.(m|c)?jsx?$/, "")];
      const candidates = new Set<string>([base]);
      for (const stem of stems) {
        for (const ext of JS_EXTS) candidates.add(stem + ext);
        for (const ext of JS_EXTS) candidates.add(`${stem}/index${ext}`);
      }
      return candidates.has(targetPath);
    }
    // Path aliases (@/lib/x, ~/lib/x, #lib/x): match on the path after the alias.
    const alias = /^(@|~|#)\//.exec(source);
    if (alias) {
      const rest = source.slice(alias[0].length).replace(/\.(m|c)?jsx?$/, "");
      const noExt = targetPath.replace(/\.[^./]+$/, "");
      return noExt === rest || noExt.endsWith(`/${rest}`) || noExt.endsWith(`/${rest}/index`);
    }
    // Bare package names: only a workspace package in this repository can contain the target.
    const pkg = source.startsWith("@") ? source.split("/")[1] : source.split("/")[0];
    return !!pkg && targetPath.split("/").includes(pkg);
  }
  if (fam === "python") {
    let dir: string;
    let mod: string;
    const rel = /^(\.+)(.*)$/.exec(source);
    if (rel) {
      dir = posix.dirname(fromPath);
      for (let i = 1; i < rel[1]!.length; i++) dir = posix.dirname(dir);
      mod = rel[2]!;
      const p = mod ? posix.join(dir === "." ? "" : dir, mod.split(".").join("/")) : dir;
      return targetPath === `${p}.py` || targetPath === `${p}/__init__.py`;
    }
    mod = source.split(".").join("/");
    return [`${mod}.py`, `${mod}/__init__.py`].some((c) => targetPath === c || targetPath.endsWith(`/${c}`));
  }
  if (fam === "go") {
    // An import path names a package: a folder, matched on its trailing segments.
    const dir = posix.dirname(targetPath);
    return dir !== "." && (source === dir || source.endsWith(`/${dir}`));
  }
  if (fam === "java") {
    // a.b.Pricing (a class) or a.b (a package, from a wildcard import).
    const asPath = source.split(".").join("/");
    if (targetPath === `${asPath}.java` || targetPath.endsWith(`/${asPath}.java`)) return true;
    const dir = posix.dirname(targetPath);
    return dir === asPath || dir.endsWith(`/${asPath}`);
  }
  if (fam === "rust") {
    // crate::a::b, super::a, self::a: a module file a/b.rs or a/b/mod.rs (or the crate root).
    const segs = source.split("::").filter((x) => x && x !== "crate" && x !== "self" && x !== "super");
    const noExt = targetPath.replace(/\.rs$/, "").replace(/\/mod$/, "");
    if (!segs.length) return /(^|\/)(lib|main)\.rs$/.test(targetPath) || noExt === posix.dirname(targetPath);
    const mod = segs.join("/");
    return noExt === mod || noExt.endsWith(`/${mod}`);
  }
  return true;
}

// Snapshots are deterministic commits, so a pair of them always merges the same way.
const mergeCache = new Map<string, { clean: boolean; paths: string[] } | null>();
const MERGE_CACHE_LIMIT = 500;

async function predictCached(repoRoot: string, a: string, b: string): Promise<{ clean: boolean; paths: string[] } | null> {
  const key = a < b ? `${a}|${b}` : `${b}|${a}`;
  if (mergeCache.has(key)) return mergeCache.get(key)!;
  let r: { clean: boolean; paths: string[] } | null;
  try {
    r = await predictMergeConflicts(repoRoot, a, b);
  } catch (err) {
    // Unrelated histories, or a git without merge-tree --write-tree (exit code 129): always so.
    // Anything else (no process to be had, a damaged object) may go well at the next check.
    if (!(err instanceof GitError) || !(err.code === 129 || /unrelated histories/.test(err.stderr))) return null;
    r = null;
  }
  mergeCache.set(key, r);
  if (mergeCache.size > MERGE_CACHE_LIMIT) mergeCache.delete(mergeCache.keys().next().value!);
  return r;
}

/** Predicts textual merge conflicts for every pair of agents that touch a common file. */
export async function computeTextConflicts(repoRoot: string, ownership: AgentOwnership[]): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>();
  const pairs: [AgentOwnership, AgentOwnership][] = [];
  for (const [i, a] of ownership.entries()) {
    if (!a.snapshot) continue;
    const aPaths = new Set(a.files.map((f) => f.path));
    for (const b of ownership.slice(i + 1)) if (b.snapshot && b.files.some((f) => aPaths.has(f.path))) pairs.push([a, b]);
  }
  const merges = await mapLimit(pairs, CONCURRENCY, ([a, b]) => predictCached(repoRoot, a.snapshot!, b.snapshot!));
  for (const [i, [a, b]] of pairs.entries()) {
    const r = merges[i];
    if (r && !r.clean) result.set(pairKey(a.agentId, b.agentId), r.paths);
  }
  return result;
}

const DEF_PATTERNS: Record<string, (name: string) => string> = {
  go: (n) => `func[[:space:]]*\\([^)]*\\)[[:space:]]*${n}[[:space:]]*[([]`,
  js: (n) => `^[[:space:]]*((public|private|protected|static|async|readonly|override|abstract|get|set)[[:space:]]+)*${n}[[:space:]]*(<[^>]*>)?\\(`,
  python: (n) => `^[[:space:]]*(async[[:space:]]+)?def[[:space:]]+${n}[[:space:]]*\\(`,
  java: (n) => `^[[:space:]]*[A-Za-z_][A-Za-z0-9_<>,.?[:space:]]*[[:space:]]${n}[[:space:]]*\\(`,
  rust: (n) => `fn[[:space:]]+${n}[[:space:]]*[(<]`,
};
const GLOBS: Record<string, string[]> = {
  go: ["*.go"],
  js: JS_EXTS.map((e) => `*${e}`),
  python: ["*.py"],
  java: ["*.java"],
  rust: ["*.rs"],
};

/**
 * Changed or removed methods whose name is also defined in another file at
 * `rev` (another type's method of that name, or an interface): calls through
 * an object cannot be attributed to one of them without types. Keys are
 * "path::Class.method", as DetectInput.ambiguousMethods expects.
 */
export async function findAmbiguousMethods(cwd: string, rev: string, ownership: AgentOwnership[], cache = new Map<string, boolean>(), only?: Set<string>): Promise<Set<string>> {
  const out = new Set<string>();
  const wanted = ownership.some((o) => o.files.some((f) => f.symbols.some((x) => x.kind === "method" && (x.signatureChanged || x.change === "removed") && (!only || only.has(`${f.path}::${x.name}`)))));
  if (!wanted) return out;
  // A branch name moves on: look it up, so the cache is per commit.
  const resolved = (await runGit(cwd, ["rev-parse", "--verify", "-q", `${rev}^{commit}`]).catch(() => undefined))?.stdout.trim();
  if (!resolved) return out;
  rev = resolved;
  // Every method to look up, then one repository search per language for all of them.
  const wantedMethods: { key: string; out: string; short: string; fam: string; path: string }[] = [];
  for (const o of ownership) {
    for (const f of o.files) {
      for (const sym of f.symbols) {
        if (sym.kind !== "method" || !(sym.signatureChanged || sym.change === "removed")) continue;
        if (only && !only.has(`${f.path}::${sym.name}`)) continue;
        const fam = family(f.path) ?? "";
        if (!DEF_PATTERNS[fam]) continue;
        const short = shortNameOf(sym.name);
        wantedMethods.push({ key: `${rev}:${fam}:${short}:${f.path}`, out: `${f.path}::${sym.name}`, short, fam, path: f.path });
      }
    }
  }
  const missing = wantedMethods.filter((w) => !cache.has(w.key));
  for (const fam of new Set(missing.map((w) => w.fam))) {
    const pattern = DEF_PATTERNS[fam]!;
    const names = [...new Set(missing.filter((w) => w.fam === fam).map((w) => w.short))];
    const ere = (n: string) => pattern(n.replace(/\$/g, "\\$"));
    // git grep speaks POSIX classes; the same patterns in JavaScript tell the names apart in its output.
    const js = new Map(names.map((n) => [n, new RegExp(ere(n).replace(/\[:space:\]/g, "\\s"))]));
    const r = await runGit(cwd, ["grep", "-z", "-E", names.map((n) => `(${ere(n)})`).join("|"), rev, "--", ...GLOBS[fam]!]).catch(() => undefined);
    const files = new Map<string, Set<string>>(names.map((n) => [n, new Set<string>()]));
    for (const line of (r?.stdout ?? "").split("\n")) {
      const at = line.indexOf("\0");
      if (at < 0) continue;
      const file = line.slice(rev.length + 1, at);
      const text = line.slice(at + 1);
      for (const [n, re] of js) if (re.test(text)) files.get(n)!.add(file);
    }
    for (const w of missing.filter((x) => x.fam === fam)) cache.set(w.key, [...files.get(w.short)!].some((p) => p !== w.path));
  }
  for (const w of wantedMethods) if (cache.get(w.key)) out.add(w.out);
  return out;
}

/**
 * detectConflicts, with methods other types also define left out of
 * signature-change conflicts (findAmbiguousMethods). The repository is only
 * searched for the methods a first pass flags.
 */
export async function detectConflictsChecked(input: DetectInput, cwd: string, rev: string, cache?: Map<string, boolean>): Promise<Conflict[]> {
  const first = detectConflicts(input);
  const flagged = new Set(first.filter((c) => c.kind === "signature-change" && c.path && c.symbol?.includes(".")).map((c) => `${c.path}::${c.symbol}`));
  if (!flagged.size) return first;
  const ambiguousMethods = await findAmbiguousMethods(cwd, rev, input.ownership, cache, flagged);
  return ambiguousMethods.size ? detectConflicts({ ...input, ambiguousMethods }) : first;
}
