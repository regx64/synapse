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
//   line+merge    what Synapse does: line, confirmed by git's three-way merge of
//                 that one file (synapse-core's addsConflict); files git does not
//                 diff line by line (binary) go straight to the merge
//
//   node bench/conflict-replay/replay.mjs <repo dir>... [--pairs 600] [--gap 1] [--out results.json]
//
// Needs `npm run build` (it uses synapse-core's parser and git helpers).
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const { analyzeSnapshot } = await import(path.join(root, "packages/core/dist/src/ownership.js"));
const { runGit } = await import(path.join(root, "packages/core/dist/src/git.js"));
const { addsConflict } = await import(path.join(root, "packages/core/dist/src/claims.js"));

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
/** Write every pair the line+merge rule gets wrong, with both diffs, to this file. */
const dumpFile = opt("dump", undefined);
const dumped = [];
const repos = args;
if (!repos.length) {
  console.error("usage: node bench/conflict-replay/replay.mjs <repo dir>... [--pairs 600] [--out results.json]");
  process.exit(2);
}

const RULES = ["file", "symbol", "symbol+file", "line", "line+symbol", "line+merge"];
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

async function replay(repo) {
  const name = path.basename(repo);
  const list = (await git(repo, ["rev-list", "--first-parent", "--no-merges", "--parents", "HEAD"])).stdout.trim().split("\n").map((l) => l.split(" "));
  // Consecutive commits whose parent chain is linear: C's parent is A, A's parent is P.
  const byId = new Map(list.map(([c, ...ps]) => [c, ps]));
  const pairs = [];
  for (const [c, ...ps] of list) {
    if (ps.length !== 1) continue;
    const a = ps[0];
    const aps = byId.get(a);
    if (!aps || aps.length !== 1) continue;
    pairs.push({ p: aps[0], a, c });
    if (pairs.length >= maxPairs) break;
  }
  const counts = { pairs: 0, sharedFile: 0, collide: 0 };
  const score = Object.fromEntries(RULES.map((r) => [r, { refused: 0, needless: 0, missed: 0 }]));
  const examples = { missed: {}, needless: {} };
  for (const { p, a, c } of pairs) {
    const [da, dc] = await Promise.all([analyzeSnapshot(repo, p, a), analyzeSnapshot(repo, a, c)]);
    counts.pairs++;
    const aFiles = new Map(da.files.map((f) => [f.path, f]));
    const shared = dc.files.filter((f) => aFiles.has(f.path));
    const truthRun = await git(repo, ["merge-tree", "--write-tree", "--no-messages", "--merge-base", a, p, c]);
    const collide = truthRun.code === 1;
    if (truthRun.code > 1) continue; // git could not judge
    if (collide) counts.collide++;
    if (shared.length) counts.sharedFile++;
    const decide = {};
    decide.file = shared.length > 0;
    let symbol = false;
    let unparsed = false;
    let line = false;
    let merge = false;
    for (const f of shared) {
      const fa = aFiles.get(f.path);
      if (!f.parsed || !fa.parsed) unparsed = true;
      else {
        const names = new Set(fa.symbols.map((s) => s.name));
        if (f.symbols.some((s) => names.has(s.name))) symbol = true;
      }
      const [ra, rc] = await Promise.all([hunks(repo, p, a, f.path, "new"), hunks(repo, a, c, f.path, "old")]);
      const touches = touching(ra, rc);
      if (touches) line = true;
      // Binary files have no hunks: only the merge can tell.
      if (!merge && (touches || (!ra.length && !rc.length))) {
        const [tp, ta, tc] = await Promise.all([textAt(repo, p, f.path), textAt(repo, a, f.path), textAt(repo, c, f.path)]);
        // Truth merges P and C from base A: agent 1 holds A→P, agent 2 edits A into C.
        if (await addsConflict(ta, tp, ta, tc)) merge = true;
      }
    }
    decide.symbol = symbol;
    decide["symbol+file"] = symbol || unparsed;
    decide.line = line;
    decide["line+symbol"] = line || symbol;
    decide["line+merge"] = merge;
    if (dumpFile && decide["line+merge"] !== collide) {
      const diffOf = async (x, y) => (await git(repo, ["diff", "-U1", "--no-color", "--no-renames", x, y, "--", ...shared.map((f) => f.path)])).stdout;
      dumped.push({ repo: name, a, c, kind: decide["line+merge"] ? "needless" : "missed", files: shared.map((f) => f.path), diffA: await diffOf(p, a), diffC: await diffOf(a, c) });
    }
    for (const r of RULES) {
      const s = score[r];
      if (decide[r]) s.refused++;
      if (decide[r] && !collide) {
        s.needless++;
        (examples.needless[r] ??= []).length < 3 && examples.needless[r].push(`${a.slice(0, 10)} ${c.slice(0, 10)}`);
      }
      if (!decide[r] && collide) {
        s.missed++;
        (examples.missed[r] ??= []).length < 3 && examples.missed[r].push(`${a.slice(0, 10)} ${c.slice(0, 10)}`);
      }
    }
  }
  return { name, ...counts, score, examples };
}

const results = [];
for (const repo of repos) {
  const t0 = Date.now();
  const r = await replay(path.resolve(repo));
  r.seconds = Math.round((Date.now() - t0) / 1000);
  results.push(r);
  console.log(`${r.name}: ${r.pairs} pairs, ${r.sharedFile} share a file, ${r.collide} collide (${r.seconds}s)`);
  for (const rule of RULES) console.log(`  ${rule.padEnd(12)} refused ${String(r.score[rule].refused).padStart(5)}  needless ${String(r.score[rule].needless).padStart(5)}  missed ${String(r.score[rule].missed).padStart(4)}`);
}
const total = { pairs: 0, sharedFile: 0, collide: 0, score: Object.fromEntries(RULES.map((r) => [r, { refused: 0, needless: 0, missed: 0 }])) };
for (const r of results) {
  for (const k of ["pairs", "sharedFile", "collide"]) total[k] += r[k];
  for (const rule of RULES) for (const k of ["refused", "needless", "missed"]) total.score[rule][k] += r.score[rule][k];
}
console.log(`all: ${total.pairs} pairs, ${total.sharedFile} share a file, ${total.collide} collide`);
for (const rule of RULES) console.log(`  ${rule.padEnd(12)} refused ${String(total.score[rule].refused).padStart(5)}  needless ${String(total.score[rule].needless).padStart(5)}  missed ${String(total.score[rule].missed).padStart(4)}`);
if (dumpFile) fs.writeFileSync(dumpFile, JSON.stringify(dumped, null, 1) + "\n");
if (outFile) fs.writeFileSync(outFile, JSON.stringify({ repos: results, total, rules: RULES, maxPairs }, null, 2) + "\n");
