#!/usr/bin/env node
// Experiment E1: rules that would stop one agent's edit because another
// agent is changing the same code, measured on real commit history.
//
// Every pair of consecutive commits (A, then C) on a repository's
// first-parent history is replayed as two agents starting from the same
// base P (A's parent): agent 1 makes A's change, agent 2 makes C's change.
// Ground truth: whether git can apply C's change to P without A's
// (`git merge-tree --merge-base A P C`). When it cannot, the two edits
// collide; when it can, they could have been made side by side and merged.
//
// A rule that refuses agent 2's edit is judged on that truth:
//   needless: refused, but git merges the two edits cleanly;
//   missed:   not refused, but the edits collide.
//
// Rules:
//   file          both change a file
//   symbol        both change a function, method or class (Synapse's parser);
//                 files it cannot parse never refuse
//   symbol+file   symbol, and files it cannot parse refuse as file
//   line          changed lines overlap or touch (in A's version of the file)
//   line+symbol   line, or both change a symbol
//   line+merge    line (git's diff), confirmed by git's three-way merge of that
//                 one file (synapse-core's addsConflict); files git does not diff
//                 line by line (binary) go straight to the merge
//   synapse       exactly what the app runs on an edit: synapse-core's
//                 fileCollides on each file (its own line diff, then git's
//                 merge), following files moved as git's rename detection does
//
//   node bench/conflict-replay/replay.mjs <repo dir>... [--pairs 600] [--gap 1] [--out results.json]
//
// --merges replays merge commits instead (experiment E4): each joins two real
// branches, replayed as two agents from their merge base (pairs with several
// merge bases are left out; so are those where a side changes more than
// --max-files files, default 400). For merges git made cleanly, it also
// records whether the merge commit differs from git's merge, i.e. someone
// fixed something by hand while merging, and whether Synapse's
// signature-change rule fires.
//
// Needs `npm run build` (it uses synapse-core's parser and git helpers).
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const { analyzeSnapshot } = await import(path.join(root, "packages/core/dist/src/ownership.js"));
const { runGit } = await import(path.join(root, "packages/core/dist/src/git.js"));
const { addsConflict, fileCollides } = await import(path.join(root, "packages/core/dist/src/claims.js"));
const { detectConflictsChecked } = await import(path.join(root, "packages/core/dist/src/conflicts.js"));
const { languageFor } = await import(path.join(root, "packages/core/dist/src/symbols.js"));

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const maxPairs = Number(opt("pairs", "600"));
/** How close two changes may be before they count as touching: 1 = adjacent lines touch (git's rule), 0 = only overlap. */
const gap = Number(opt("gap", "1"));
const outFile = opt("out", undefined);
/** Replay merge commits (two real branches from their merge base) instead of consecutive commits. */
const merges = args.includes("--merges");
/** Only these merge commits (comma-separated prefixes), e.g. to re-check the ones a rule fired on. */
const only = (opt("only", "") ?? "").split(",").filter(Boolean);
if (merges) args.splice(args.indexOf("--merges"), 1);
/** Pairs where either side changes more files than this are skipped (and counted). */
const maxFiles = Number(opt("max-files", merges ? "400" : "Infinity"));
/** Write every pair the line+merge rule gets wrong, with both diffs, to this file. */
const dumpFile = opt("dump", undefined);
const dumped = [];
const repos = args;
if (!repos.length) {
  console.error("usage: node bench/conflict-replay/replay.mjs <repo dir>... [--pairs 600] [--out results.json]");
  process.exit(2);
}

const RULES = ["file", "symbol", "symbol+file", "line", "line+symbol", "line+merge", "synapse"];
const git = async (cwd, a) => {
  const r = await runGit(cwd, a);
  return r;
};

/** Changed line ranges from `git diff -U0`: for `side` "new", in the new version; "old", in the old one. */
async function hunks(cwd, from, to, file, side) {
  const r = await git(cwd, ["diff", "-U0", "--no-color", "--no-renames", "--no-ext-diff", from, to, "--", file]);
  const out = [];
  for (const m of r.stdout.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    const [start, count] = side === "new" ? [Number(m[3]), m[4] === undefined ? 1 : Number(m[4])] : [Number(m[1]), m[2] === undefined ? 1 : Number(m[2])];
    // A pure insertion or deletion is a point between lines (start, start + 1).
    out.push(count === 0 ? [start + 0.5, start + 0.5] : [start, start + count - 1]);
  }
  return out;
}

/** A file's text at a commit (null: not there). Binary content stays as is, NUL bytes included. */
async function textAt(cwd, rev, file) {
  const r = await git(cwd, ["cat-file", "-p", `${rev}:${file}`]);
  return r.code === 0 ? r.stdout : null;
}

/** Ranges that overlap or touch (git conflicts on adjacent changes too). */
const touching = (a, b) => a.some(([s1, e1]) => b.some(([s2, e2]) => s1 <= e2 + gap && s2 <= e1 + gap));

/** Pairs of changes to replay, each as two agents' work from one base. */
async function pairsOf(repo) {
  const pairs = [];
  if (merges) {
    // Real parallel work: each merge commit on the first-parent history joins
    // two branches. Agent 1 makes the first parent's changes since the merge
    // base, agent 2 the second parent's.
    const list = (await git(repo, ["rev-list", "--first-parent", "--merges", "--parents", "-n", String(maxPairs), "HEAD"])).stdout.trim().split("\n").map((l) => l.split(" "));
    for (const [m, x, y, ...more] of list) {
      if (!y || more.length) continue; // octopus merges
      if (only.length && !only.some((o) => m.startsWith(o))) continue;
      const mb = await git(repo, ["merge-base", "--all", x, y]);
      const bases = mb.stdout.trim().split("\n").filter(Boolean);
      if (mb.code !== 0 || bases.length !== 1) continue; // no base, or several (criss-cross)
      const b = bases[0];
      pairs.push({ id: m, base: b, x, y, hx: [b, x, "old"], hy: [b, y, "old"], dx: [b, x], dy: [b, y], truth: ["merge-tree", "--write-tree", "--no-messages", "--merge-base", b, x, y], merge: m });
    }
    return pairs;
  }
  const list = (await git(repo, ["rev-list", "--first-parent", "--no-merges", "--parents", "HEAD"])).stdout.trim().split("\n").map((l) => l.split(" "));
  // Consecutive commits whose parent chain is linear: C's parent is A, A's parent is P.
  const byId = new Map(list.map(([c, ...ps]) => [c, ps]));
  for (const [c, ...ps] of list) {
    if (ps.length !== 1) continue;
    const a = ps[0];
    const aps = byId.get(a);
    if (!aps || aps.length !== 1) continue;
    const p = aps[0];
    // In A's version of the files: agent 1 holds A->P (A's change, seen from A), agent 2 edits A into C.
    pairs.push({ id: `${a} ${c}`, base: a, x: p, y: c, hx: [p, a, "new"], hy: [a, c, "old"], dx: [p, a], dy: [a, c], truth: ["merge-tree", "--write-tree", "--no-messages", "--merge-base", a, p, c] });
    if (pairs.length >= maxPairs) break;
  }
  return pairs;
}

async function replay(repo) {
  const name = path.basename(repo);
  const pairs = await pairsOf(repo);
  const counts = { pairs: 0, sharedFile: 0, collide: 0, skippedLarge: 0 };
  const score = Object.fromEntries(RULES.map((r) => [r, { refused: 0, needless: 0, missed: 0 }]));
  const examples = { missed: {}, needless: {} };
  // Merges only: clean as text, and still fixed by hand in the merge commit (the result differs from git's merge).
  const semantic = { clean: 0, fixedInMerge: 0, fixedInMergeCode: 0, signature: 0, signatureAndFixed: 0, fixed: [], signatureOnly: [] };
  let done = 0;
  for (const pair of pairs) {
    if (++done % 25 === 0) console.error(`${name}: ${done} of ${pairs.length}`);
    const [nx, ny] = await Promise.all([pair.dx, pair.dy].map(async ([f, t]) => (await git(repo, ["diff", "--name-only", "--no-renames", f, t])).stdout.split("\n").filter(Boolean).length));
    if (nx > maxFiles || ny > maxFiles) {
      counts.skippedLarge++;
      continue;
    }
    const [da, dc] = await Promise.all([analyzeSnapshot(repo, ...pair.dx), analyzeSnapshot(repo, ...pair.dy)]);
    const truthRun = await git(repo, pair.truth);
    if (truthRun.code > 1) continue; // git could not judge
    counts.pairs++;
    const collide = truthRun.code === 1;
    const aFiles = new Map(da.files.map((f) => [f.path, f]));
    const shared = dc.files.filter((f) => aFiles.has(f.path));
    if (collide) counts.collide++;
    if (shared.length) counts.sharedFile++;
    const decide = {};
    decide.file = shared.length > 0;
    let symbol = false;
    let unparsed = false;
    let line = false;
    let merge = false;
    let synapse = false;
    let movesX;
    for (const f of shared) {
      const fa = aFiles.get(f.path);
      if (!f.parsed || !fa.parsed) unparsed = true;
      else {
        const names = new Set(fa.symbols.map((s) => s.name));
        if (f.symbols.some((s) => names.has(s.name))) symbol = true;
      }
      const [ra, rc] = await Promise.all([hunks(repo, pair.hx[0], pair.hx[1], f.path, pair.hx[2]), hunks(repo, pair.hy[0], pair.hy[1], f.path, pair.hy[2])]);
      const touches = touching(ra, rc);
      if (touches) line = true;
      if (!synapse) {
        // Agent 1's change as seen from the base (for consecutive commits, A -> P), for the files it moved.
        movesX ??= merges ? da.details : (await analyzeSnapshot(repo, pair.base, pair.x)).details;
        const [tb, tx, ty] = await Promise.all([textAt(repo, pair.base, f.path), textAt(repo, pair.x, f.path), textAt(repo, pair.y, f.path)]);
        const side = async (details, rev, text) => {
          const d = details.get(f.path);
          return { before: tb, text, movedTo: d?.movedTo, movedText: d?.movedTo ? await textAt(repo, rev, d.movedTo) : undefined, movedFrom: d?.movedFrom };
        };
        if (await fileCollides(tb, await side(dc.details, pair.y, ty), await side(movesX, pair.x, tx))) synapse = true;
      }
      // Binary files have no hunks: only the merge can tell.
      if (!merge && (touches || (!ra.length && !rc.length))) {
        const [tb, tx, ty] = await Promise.all([textAt(repo, pair.base, f.path), textAt(repo, pair.x, f.path), textAt(repo, pair.y, f.path)]);
        if (await addsConflict(tb, tx, tb, ty)) merge = true;
      }
    }
    decide.symbol = symbol;
    decide["symbol+file"] = symbol || unparsed;
    decide.line = line;
    decide["line+symbol"] = line || symbol;
    decide["line+merge"] = merge;
    decide.synapse = synapse;
    if (merges && !collide) {
      // Synapse's signature-change rule, both ways.
      const ownership = [{ agentId: "x", files: da.files }, { agentId: "y", files: dc.files }];
      const sig = (
        await detectConflictsChecked(
          {
            agents: [{ id: "x", name: "x" }, { id: "y", name: "y" }],
            ownership,
            details: (id) => (id === "x" ? da.details : dc.details),
            textConflicts: new Map(),
          },
          repo,
          pair.base,
        )
      ).filter((c) => c.kind === "signature-change");
      const tree = truthRun.stdout.split("\n")[0].trim();
      const fixedFiles = (await git(repo, ["diff", "--name-only", "--no-renames", tree, pair.merge])).stdout.split("\n").filter(Boolean);
      const fixedCode = fixedFiles.filter((p) => languageFor(p));
      semantic.clean++;
      if (fixedFiles.length) semantic.fixedInMerge++;
      if (fixedCode.length) semantic.fixedInMergeCode++;
      if (sig.length) semantic.signature++;
      if (sig.length && fixedCode.length) semantic.signatureAndFixed++;
      if (fixedCode.length) semantic.fixed.push({ merge: pair.merge.slice(0, 12), files: fixedCode.slice(0, 5), signature: sig.map((c) => c.message).slice(0, 2) });
      else if (sig.length) semantic.signatureOnly.push({ merge: pair.merge.slice(0, 12), signature: sig.map((c) => c.message).slice(0, 2) });
    }
    if (dumpFile && decide.synapse !== collide) {
      const diffOf = async (x, y) => (await git(repo, ["diff", "-U1", "--no-color", "--no-renames", x, y, "--", ...shared.map((f) => f.path)])).stdout;
      dumped.push({ repo: name, pair: pair.id, kind: decide.synapse ? "needless" : "missed", files: shared.map((f) => f.path), diffA: await diffOf(...pair.dx), diffC: await diffOf(...pair.dy) });
    }
    for (const r of RULES) {
      const s = score[r];
      if (decide[r]) s.refused++;
      if (decide[r] && !collide) {
        s.needless++;
        (examples.needless[r] ??= []).length < 3 && examples.needless[r].push(pair.id.split(" ").map((x) => x.slice(0, 10)).join(" "));
      }
      if (!decide[r] && collide) {
        s.missed++;
        (examples.missed[r] ??= []).length < 3 && examples.missed[r].push(pair.id.split(" ").map((x) => x.slice(0, 10)).join(" "));
      }
    }
  }
  return { name, ...counts, score, examples, ...(merges ? { semantic } : {}) };
}

const results = [];
for (const repo of repos) {
  const t0 = Date.now();
  const r = await replay(path.resolve(repo));
  r.seconds = Math.round((Date.now() - t0) / 1000);
  results.push(r);
  console.log(`${r.name}: ${r.pairs} pairs, ${r.sharedFile} share a file, ${r.collide} collide${r.skippedLarge ? `, ${r.skippedLarge} skipped (over ${maxFiles} files)` : ""} (${r.seconds}s)`);
  for (const rule of RULES) console.log(`  ${rule.padEnd(12)} refused ${String(r.score[rule].refused).padStart(5)}  needless ${String(r.score[rule].needless).padStart(5)}  missed ${String(r.score[rule].missed).padStart(4)}`);
  if (r.semantic) {
    const m = r.semantic;
    console.log(`  clean merges ${m.clean}: changed by hand in the merge ${m.fixedInMerge} (code ${m.fixedInMergeCode}); signature rule fires ${m.signature}, of them changed by hand ${m.signatureAndFixed}`);
  }
}
const total = { pairs: 0, sharedFile: 0, collide: 0, skippedLarge: 0, score: Object.fromEntries(RULES.map((r) => [r, { refused: 0, needless: 0, missed: 0 }])) };
for (const r of results) {
  for (const k of ["pairs", "sharedFile", "collide", "skippedLarge"]) total[k] += r[k];
  for (const rule of RULES) for (const k of ["refused", "needless", "missed"]) total.score[rule][k] += r.score[rule][k];
}
console.log(`all: ${total.pairs} pairs, ${total.sharedFile} share a file, ${total.collide} collide`);
for (const rule of RULES) console.log(`  ${rule.padEnd(12)} refused ${String(total.score[rule].refused).padStart(5)}  needless ${String(total.score[rule].needless).padStart(5)}  missed ${String(total.score[rule].missed).padStart(4)}`);
if (dumpFile) fs.writeFileSync(dumpFile, JSON.stringify(dumped, null, 1) + "\n");
if (outFile) fs.writeFileSync(outFile, JSON.stringify({ repos: results, total, rules: RULES, maxPairs }, null, 2) + "\n");
