#!/usr/bin/env node
// Experiment E6: how long the edit check takes. Every edit an agent asks to
// make waits for synapse-core's ClaimService.check (claims.ts): the line check
// (its own diff, then git's merge of the file when lines touch) and the
// signature check (parse, detectConflicts, and the repository-wide search
// for other types' methods of the same name). This times that function, as
// the app calls it, on real commits.
//
// For consecutive commits A then C on a repository's first-parent history,
// agent "alpha" holds A's change seen from A (A -> its parent P), as in the
// replay (E1), and agent "beta" edits each file C changes, one edit at a
// time, from A's version to C's. Alpha's work is analysed once per pair (in
// the app this happens in the background after each change); each of beta's
// edits is timed.
//
//   node bench/edit-latency/run.mjs <repo dir>... [--pairs 150] [--edits 20] [--out results.json]
//
// Needs `npm run build`.
import * as fs from "node:fs";
import * as path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const { ClaimService } = await import(path.join(root, "packages/core/dist/src/claims.js"));
const { analyzeSnapshot } = await import(path.join(root, "packages/core/dist/src/ownership.js"));
const { runGit } = await import(path.join(root, "packages/core/dist/src/git.js"));

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const maxPairs = Number(opt("pairs", "150"));
const maxEdits = Number(opt("edits", "20"));
const maxFiles = Number(opt("max-files", "200"));
const outFile = opt("out", undefined);
const repos = args;
if (!repos.length) {
  console.error("usage: node bench/edit-latency/run.mjs <repo dir>... [--pairs 150] [--edits 20] [--out results.json]");
  process.exit(2);
}

const git = (cwd, a) => runGit(cwd, a);
async function textAt(cwd, rev, file) {
  const r = await git(cwd, ["cat-file", "-p", `${rev}:${file}`]);
  return r.code === 0 ? r.stdout : null;
}

/** The smallest set of StateStore and OwnershipService that ClaimService reads. */
function fakes(repo, base, alpha) {
  const now = new Date().toISOString();
  const agent = (id) => ({ id, name: id[0].toUpperCase() + id.slice(1), status: "working", worktree: { path: repo, branch: `synapse/${id}`, baseRef: base, baseCommit: base }, toolCalls: [], createdAt: now, updatedAt: now });
  const agents = [agent("alpha"), agent("beta")];
  const own = { alpha: { agentId: "alpha", files: alpha.files, snapshot: "", updatedAt: now }, beta: { agentId: "beta", files: [], snapshot: "", updatedAt: now } };
  const details = { alpha: alpha.details, beta: new Map() };
  const store = {
    getAgent: (id) => agents.find((a) => a.id === id),
    listAgents: () => agents,
    getOwnership: (id) => own[id],
    getTask: () => undefined,
  };
  const ownership = { detailsFor: (id) => details[id] ?? new Map() };
  return { store, ownership };
}

const pct = (xs, p) => (xs.length ? xs[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))] : 0);
const summary = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const r = (v) => Math.round(v * 10) / 10;
  return { n: s.length, p50: r(pct(s, 50)), p90: r(pct(s, 90)), p99: r(pct(s, 99)), max: r(s[s.length - 1] ?? 0) };
};

async function run(repo) {
  const name = path.basename(repo);
  const list = (await git(repo, ["rev-list", "--first-parent", "--no-merges", "--parents", "-n", String(maxPairs * 4), "HEAD"])).stdout.trim().split("\n").map((l) => l.split(" "));
  const byId = new Map(list.map(([c, ...ps]) => [c, ps]));
  const all = [];
  const shared = [];
  const refused = [];
  let pairs = 0;
  for (const [c, ...ps] of list) {
    if (pairs >= maxPairs) break;
    if (ps.length !== 1) continue;
    const a = ps[0];
    const aps = byId.get(a);
    if (!aps || aps.length !== 1) continue;
    const p = aps[0];
    const changed = (await git(repo, ["diff", "--name-only", "--no-renames", a, c])).stdout.split("\n").filter(Boolean);
    const alphaFiles = (await git(repo, ["diff", "--name-only", "--no-renames", p, a])).stdout.split("\n").filter(Boolean);
    if (!changed.length || changed.length > maxFiles || alphaFiles.length > maxFiles) continue;
    pairs++;
    const alpha = await analyzeSnapshot(repo, a, p);
    const { store, ownership } = fakes(repo, a, alpha);
    const claims = new ClaimService(store, ownership, repo, () => "refuse");
    const held = new Set(alpha.files.map((f) => f.path));
    for (const f of changed.slice(0, maxEdits)) {
      const [before, after] = await Promise.all([textAt(repo, a, f), textAt(repo, c, f)]);
      if (after === null || after.includes("\0")) continue;
      const t0 = performance.now();
      const o = await claims.check("beta", { path: f, before, after });
      const ms = performance.now() - t0;
      all.push(ms);
      if (held.has(f)) shared.push(ms);
      if (o) refused.push(ms);
    }
    if (pairs % 25 === 0) console.error(`${name}: ${pairs} pairs`);
  }
  return { name, pairs, all: summary(all), sharedFile: summary(shared), refused: summary(refused) };
}

const results = [];
for (const repo of repos) {
  const r = await run(repo);
  results.push(r);
  const line = (label, s) => `  ${label.padEnd(12)} n=${String(s.n).padStart(5)}  p50 ${String(s.p50).padStart(6)} ms  p90 ${String(s.p90).padStart(6)} ms  p99 ${String(s.p99).padStart(7)} ms  max ${String(s.max).padStart(7)} ms`;
  console.log(`${r.name}: ${r.pairs} pairs`);
  console.log(line("every edit", r.all));
  console.log(line("shared file", r.sharedFile));
  console.log(line("refused", r.refused));
}
if (outFile) fs.writeFileSync(outFile, JSON.stringify({ maxPairs, maxEdits, results }, null, 1) + "\n");
