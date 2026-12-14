#!/usr/bin/env node
// Experiment E5: how well the signature rule (one agent changes or removes a
// function, another writes a call that no longer fits) tells breaks from
// non-breaks, on cases built from real code.
//
// For functions and methods sampled from a repository, each case is two
// agents' work from the same commit: agent 1 changes the definition, agent 2
// adds a NEW file next to it that calls it. The right answer is known by
// construction, at the level of argument counts:
//
//   break  required  agent 1 adds a required parameter; agent 2 calls with the old count
//   break  removed   agent 1 removes the function;      agent 2 calls it
//   fine   optional  agent 1 adds a parameter with a default (TS, JS, Python); old count
//   fine   fits      agent 1 adds a required parameter; agent 2 already passes it
//   fine   decoy     agent 2 calls its own function of the same name, not agent 1's
//   fine   decoy-m   (methods) agent 2 calls a method of that name on its own class, typed as such
//   break  untyped   (methods; TS, JS, Python) like required, but the receiver's type is not written
//                    down (`def f(obj): obj.m()`): found only when no other type has a method of that name
//
// Each case goes through synapse-core's detectConflictsChecked, the function
// the app runs at edit time (claims.ts) and after each turn (core.ts).
//
//   node bench/signature-cases/run.mjs <repo dir>... [--per-repo 40] [--files 900] [--out results.json] [--dump wrong.json]
//
// Needs `npm run build`.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const { parseSource, languageFor } = await import(path.join(root, "packages/core/dist/src/symbols.js"));
const { diffSymbols } = await import(path.join(root, "packages/core/dist/src/ownership.js"));
const { detectConflictsChecked } = await import(path.join(root, "packages/core/dist/src/conflicts.js"));

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const perRepo = Number(opt("per-repo", "40"));
const maxFiles = Number(opt("files", "900"));
const outFile = opt("out", undefined);
const dumpFile = opt("dump", undefined);
const repos = args;
if (!repos.length) {
  console.error("usage: node bench/signature-cases/run.mjs <repo dir>... [--per-repo 40] [--files 900] [--out results.json]");
  process.exit(2);
}

const git = (cwd, a) => execFileSync("git", a, { cwd, encoding: "utf8", maxBuffer: 1 << 28 });
const fam = (p) => {
  const l = languageFor(p);
  return l === "typescript" || l === "tsx" ? "ts" : l;
};
const EXT = { ts: ".ts", javascript: ".js", python: ".py", go: ".go", java: ".java", rust: ".rs" };
const skipPath = (p) => /(^|\/)(node_modules|vendor|third_party|dist|build|out|fixtures?|testdata|__snapshots__)\//.test(p) || /\.d\.ts$|\.min\.js$/.test(p);

/** Deterministic sample: every k-th path. */
function sample(list, n) {
  if (list.length <= n) return list;
  const k = list.length / n;
  return Array.from({ length: n }, (_, i) => list[Math.floor(i * k)]);
}

/** Byte offset of the parameter list's parentheses for a symbol, or undefined. */
function paramParens(text, sym) {
  const lines = text.split("\n");
  let off = 0;
  for (let i = 0; i < sym.range.startLine; i++) off += lines[i].length + 1;
  const end = off + (lines.slice(sym.range.startLine, sym.range.endLine + 1).join("\n").length);
  const body = text.slice(off, end);
  const at = body.indexOf(sym.shortName);
  if (at < 0) return undefined;
  let open = body.indexOf("(", at + sym.shortName.length);
  // Java/TS generics or Go receivers come before the name; the list follows the name.
  if (open < 0) return undefined;
  if (/[^\s<>,\w\[\].?]/.test(body.slice(at + sym.shortName.length, open))) return undefined;
  let depth = 0;
  for (let i = open; i < body.length; i++) {
    if (body[i] === "(") depth++;
    else if (body[i] === ")") {
      depth--;
      if (depth === 0) return { open: off + open, close: off + i, inner: body.slice(open + 1, i) };
    }
  }
  return undefined;
}

const PARAM = {
  ts: { req: "synapseExtra: number", opt: "synapseExtra?: number" },
  javascript: { req: "synapseExtra", opt: "synapseExtra = 0" },
  python: { req: "synapse_extra", opt: "synapse_extra=None" },
  go: { req: "synapseExtra int" },
  java: { req: "int synapseExtra" },
  rust: { req: "synapse_extra: i32" },
};

function withParam(text, parens, kind) {
  const f = parens.lang;
  const p = PARAM[f][kind];
  if (!p) return undefined;
  const inner = parens.inner.trim();
  // Python methods: `self` stays first; a parameter goes after the others.
  const sep = inner === "" ? "" : inner.endsWith(",") ? " " : ", ";
  return text.slice(0, parens.close) + sep + p + text.slice(parens.close);
}

function withoutSymbol(text, sym) {
  const lines = text.split("\n");
  return [...lines.slice(0, sym.range.startLine), ...lines.slice(sym.range.endLine + 1)].join("\n");
}

const argsOf = (n) => Array.from({ length: n }, () => "0").join(", ");

/**
 * A new file next to the definition that calls it (or, for a decoy, its own
 * function of the same name). Undefined when the language or symbol does not fit.
 */
function probe(lang, defPath, defText, sym, n, decoy, decoyMethod, untyped) {
  const dir = path.posix.dirname(defPath);
  const base = path.posix.basename(defPath).replace(/\.[^.]+$/, "");
  const isMethod = sym.kind === "method";
  const cls = isMethod ? sym.name.slice(0, sym.name.lastIndexOf(".")).split(".").pop() : undefined;
  const name = sym.shortName;
  const call = isMethod ? undefined : `${name}(${argsOf(n)})`;
  if (untyped) {
    if (!isMethod) return undefined;
    if (lang === "ts" || lang === "javascript") {
      const ext = lang === "ts" ? ".ts" : ".js";
      return { file: path.posix.join(dir, `synapse_probe${ext}`), text: `import "./${base}";\n\nexport function synapseProbe(obj${lang === "ts" ? ": any" : ""}) {\n  return obj.${name}(${argsOf(n)});\n}\n` };
    }
    if (lang === "python") return { file: path.posix.join(dir, "synapse_probe.py"), text: `from . import ${base}  # noqa: F401\n\n\ndef synapse_probe(obj):\n    return obj.${name}(${argsOf(n)})\n` };
    return undefined;
  }
  if (decoyMethod) {
    if (!isMethod) return undefined;
    if (lang === "ts" || lang === "javascript") {
      const ext = lang === "ts" ? ".ts" : ".js";
      return { file: path.posix.join(dir, `synapse_probe${ext}`), text: `class SynapseOther {\n  ${name}(...a${lang === "ts" ? ": unknown[]" : ""}) { return a; }\n}\n\nexport function synapseProbe() {\n  const o${lang === "ts" ? ": SynapseOther" : ""} = new SynapseOther();\n  return o.${name}(${argsOf(n)});\n}\n` };
    }
    if (lang === "python") return { file: path.posix.join(dir, "synapse_probe.py"), text: `class SynapseOther:\n    def ${name}(self, *a):\n        return a\n\n\ndef synapse_probe(obj: SynapseOther):\n    return obj.${name}(${argsOf(n)})\n` };
    if (lang === "go") {
      const pkg = /^package\s+(\w+)/m.exec(defText)?.[1];
      if (!pkg) return undefined;
      return { file: path.posix.join(dir, "synapse_probe.go"), text: `package ${pkg}\n\ntype synapseOther struct{}\n\nfunc (o *synapseOther) ${name}(a ...int) {}\n\nfunc synapseProbe(x *synapseOther) {\n\tx.${name}(${argsOf(n)})\n}\n` };
    }
    if (lang === "java") {
      const pkg = /^package\s+([\w.]+)\s*;/m.exec(defText)?.[1];
      if (!pkg) return undefined;
      return { file: path.posix.join(dir, "SynapseProbe.java"), text: `package ${pkg};\n\nclass SynapseProbe {\n\tstatic class SynapseOther {\n\t\tvoid ${name}(int... a) {}\n\t}\n\n\tvoid probe(SynapseOther o) {\n\t\to.${name}(${argsOf(n)});\n\t}\n}\n` };
    }
    return undefined;
  }
  if (lang === "ts" || lang === "javascript") {
    const ext = lang === "ts" ? ".ts" : ".js";
    const file = path.posix.join(dir, `synapse_probe${ext}`);
    if (decoy) return { file, text: `function ${name}(...a${lang === "ts" ? ": unknown[]" : ""}) { return a; }\n\nexport function synapseProbe() {\n  return ${name}(${argsOf(n)});\n}\n` };
    const target = isMethod ? cls : name;
    if (!target || !new RegExp(`export\\s+(default\\s+)?(async\\s+)?(function\\*?|class|abstract\\s+class)\\s+${target}\\b`).test(defText)) return undefined;
    const imp = `import { ${target} } from "./${base}";\n\n`;
    const body = isMethod ? `return new ${cls}(${""}).${name}(${argsOf(n)});` : `return ${call};`;
    return { file, text: `${imp}export function synapseProbe() {\n  ${body}\n}\n` };
  }
  if (lang === "python") {
    const file = path.posix.join(dir, "synapse_probe.py");
    if (decoy) return { file, text: `def ${name}(*a):\n    return a\n\n\ndef synapse_probe():\n    return ${name}(${argsOf(n)})\n` };
    if (base === "__init__") return undefined;
    if (isMethod) {
      if (!cls || name.startsWith("__")) return undefined;
      return { file, text: `from .${base} import ${cls}\n\n\ndef synapse_probe(obj: ${cls}):\n    return obj.${name}(${argsOf(n)})\n` };
    }
    return { file, text: `from .${base} import ${name}\n\n\ndef synapse_probe():\n    return ${call}\n` };
  }
  if (lang === "go") {
    const pkg = /^package\s+(\w+)/m.exec(defText)?.[1];
    if (!pkg) return undefined;
    if (decoy) {
      const file = path.posix.join(dir, "synapseprobe", "probe.go");
      return { file, text: `package synapseprobe\n\nfunc ${name}(a ...int) int { return len(a) }\n\nfunc SynapseProbe() int {\n\treturn ${name}(${argsOf(n)})\n}\n` };
    }
    const file = path.posix.join(dir, "synapse_probe.go");
    if (isMethod) {
      if (!cls) return undefined;
      return { file, text: `package ${pkg}\n\nfunc synapseProbe(x *${cls}) {\n\tx.${name}(${argsOf(n)})\n}\n` };
    }
    return { file, text: `package ${pkg}\n\nfunc synapseProbe() {\n\t${call}\n}\n` };
  }
  if (lang === "java") {
    const pkg = /^package\s+([\w.]+)\s*;/m.exec(defText)?.[1];
    if (!pkg || decoy || !cls) return undefined;
    const file = path.posix.join(dir, "SynapseProbe.java");
    const isStatic = new RegExp(`static[^;{(]*\\b${name}\\s*\\(`).test(defText);
    const recv = isStatic ? cls : `((${cls}) null)`;
    return { file, text: `package ${pkg};\n\nclass SynapseProbe {\n\tvoid probe() {\n\t\t${recv}.${name}(${argsOf(n)});\n\t}\n}\n` };
  }
  return undefined;
}

async function detect(repo, rev, defPath, oldText, newText, probeFile) {
  const [oldParsed, newParsed, probeParsed] = await Promise.all([parseSource(defPath, oldText), newText === null ? null : parseSource(defPath, newText), parseSource(probeFile.file, probeFile.text)]);
  if (!oldParsed || (newText !== null && !newParsed) || !probeParsed) return undefined;
  const symA = diffSymbols(oldParsed, newParsed);
  const symB = diffSymbols(null, probeParsed);
  const dA = new Map([[defPath, { path: defPath, status: "modified", oldText, newText, oldParsed, newParsed, changedSymbols: new Set(symA.filter((s) => s.change !== "removed").map((s) => s.name)) }]]);
  const dB = new Map([[probeFile.file, { path: probeFile.file, status: "added", oldText: null, newText: probeFile.text, oldParsed: null, newParsed: probeParsed, changedSymbols: new Set(symB.map((s) => s.name)) }]]);
  const conflicts = await detectConflictsChecked(
    {
      agents: [{ id: "a", name: "a" }, { id: "b", name: "b" }],
      ownership: [
        { agentId: "a", files: [{ path: defPath, status: "modified", parsed: true, symbols: symA, linesAdded: 0, linesRemoved: 0 }] },
        { agentId: "b", files: [{ path: probeFile.file, status: "added", parsed: true, symbols: symB, linesAdded: 0, linesRemoved: 0 }] },
      ],
      details: (id) => (id === "a" ? dA : dB),
      textConflicts: new Map(),
    },
    repo,
    rev,
  );
  return conflicts.filter((c) => c.kind === "signature-change");
}

const KINDS = ["required", "removed", "optional", "fits", "decoy", "decoy-m", "untyped"];
const TRUTH = { required: true, removed: true, optional: false, fits: false, decoy: false, "decoy-m": false, untyped: true };
const dumped = [];

async function run(repo) {
  const name = path.basename(repo);
  const rev = git(repo, ["rev-parse", "HEAD"]).trim();
  const all = git(repo, ["ls-files"]).split("\n").filter((p) => p && fam(p) && !skipPath(p) && !/(^|\/)synapse_?probe/i.test(p));
  const files = sample(all.sort(), maxFiles);
  const cands = [];
  for (const p of files) {
    let text;
    try {
      text = git(repo, ["show", `${rev}:${p}`]);
    } catch {
      continue;
    }
    if (text.length > 200_000) continue;
    const parsed = await parseSource(p, text).catch(() => null);
    if (!parsed) continue;
    for (const s of parsed.symbols) {
      if ((s.kind !== "function" && s.kind !== "method") || !s.params || s.params.max === Infinity || s.params.min !== s.params.max) continue;
      if (s.name.includes("~") || !/^[A-Za-z_$][\w$]*$/.test(s.shortName) || /^(constructor|__init__|init|main|new|New)$/.test(s.shortName) || /^__\w+__$/.test(s.shortName) || s.shortName.length < 3) continue;
      const parens = paramParens(text, s);
      if (!parens || /[*=]|\.\.\./.test(parens.inner)) continue;
      cands.push({ path: p, text, sym: s, parens: { ...parens, lang: fam(p) }, n: s.params.min });
    }
  }
  const picked = sample(cands, perRepo);
  const score = Object.fromEntries(KINDS.map((k) => [k, { cases: 0, flagged: 0 }]));
  for (const c of picked) {
    const lang = c.parens.lang;
    for (const kind of KINDS) {
      let newText;
      let n = c.n;
      if (kind === "required" || kind === "fits" || kind === "untyped") newText = withParam(c.text, c.parens, "req");
      else if (kind === "optional") newText = PARAM[lang].opt ? withParam(c.text, c.parens, "opt") : undefined;
      else if (kind === "removed") newText = withoutSymbol(c.text, c.sym);
      else newText = withParam(c.text, c.parens, "req");
      if (newText === undefined) continue;
      if (kind === "fits") n = c.n + 1;
      const pf = probe(lang, c.path, c.text, c.sym, n, kind === "decoy", kind === "decoy-m", kind === "untyped");
      if (!pf) continue;
      const found = await detect(repo, rev, c.path, c.text, newText, pf);
      if (!found) continue;
      // An overloaded function is reported under one of its declarations (`name~2`).
      const flagged = found.some((f) => f.symbol?.replace(/~\d+$/, "") === c.sym.name);
      score[kind].cases++;
      if (flagged) score[kind].flagged++;
      if (flagged !== TRUTH[kind] && dumped.length < 400) dumped.push({ repo: name, kind, lang, path: c.path, symbol: c.sym.name, params: c.sym.params, flagged, found: found.map((f) => f.message), probe: pf.text, def: c.sym.signature });
    }
  }
  const tp = score.required.flagged + score.removed.flagged;
  const fn = score.required.cases - score.required.flagged + (score.removed.cases - score.removed.flagged);
  // Breaks with an unwritten receiver type are reported apart: how often the name alone is enough.
  const fp = score.optional.flagged + score.fits.flagged + score.decoy.flagged + score["decoy-m"].flagged;
  return { name, candidates: cands.length, functions: picked.length, score, tp, fn, fp };
}

const results = [];
for (const repo of repos) {
  const r = await run(path.resolve(repo));
  results.push(r);
  console.log(`${r.name}: ${r.functions} functions (of ${r.candidates})  caught ${r.tp}/${r.tp + r.fn} breaks, ${r.fp} false alarms; untyped receiver ${r.score.untyped.flagged}/${r.score.untyped.cases}`);
  for (const k of KINDS) console.log(`  ${k.padEnd(9)} ${String(r.score[k].flagged).padStart(4)} flagged of ${String(r.score[k].cases).padStart(4)}`);
}
const t = { tp: 0, fn: 0, fp: 0, fine: 0, untyped: 0, untypedCases: 0 };
for (const r of results) {
  t.tp += r.tp;
  t.fn += r.fn;
  t.fp += r.fp;
  t.untyped += r.score.untyped.flagged;
  t.untypedCases += r.score.untyped.cases;
  t.fine += r.score.optional.cases + r.score.fits.cases + r.score.decoy.cases + r.score["decoy-m"].cases;
}
console.log(`all: untyped receivers caught ${t.untyped}/${t.untypedCases}`);
console.log(`all: caught ${t.tp}/${t.tp + t.fn} breaks (recall ${((100 * t.tp) / Math.max(1, t.tp + t.fn)).toFixed(1)}%), false alarms ${t.fp}/${t.fine} fine cases (precision ${((100 * t.tp) / Math.max(1, t.tp + t.fp)).toFixed(1)}%)`);
if (outFile) fs.writeFileSync(outFile, JSON.stringify({ repos: results, total: t, perRepo, maxFiles }, null, 2) + "\n");
if (dumpFile) fs.writeFileSync(dumpFile, JSON.stringify(dumped, null, 1) + "\n");
