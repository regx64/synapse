# Experiments

Measurements behind Synapse's collaboration rules. Each says what was run,
on what, and what came out, so it can be run again and compared. Numbers are
from the runs listed, not estimates.

## E1: which rule should stop an edit (commit-history replay)

**Question.** When two agents work from the same base, which rule decides
best whether the second agent's edit should be stopped: same file, same
symbol (function, method, class), or same lines?

**Method.** `bench/conflict-replay/replay.mjs`. On a repository's
first-parent history, each pair of consecutive commits (A, then C) is
replayed as two agents starting from A's parent P: agent 1 makes A's change,
agent 2 makes C's change. Ground truth: whether git can apply C's change to
P without A's (`git merge-tree --merge-base A P C`). When it cannot, the two
edits **collide**; when it can, they could have been made side by side and
merged. A rule that stops agent 2's edit is judged on that truth:

- **needless**: stopped, but git merges the two edits cleanly;
- **missed**: not stopped, but the edits collide.

Rules: *file* (both change a file); *symbol* (both change a function,
method or class, with Synapse's tree-sitter parser; files it cannot parse
never stop anything); *symbol+file* (files it cannot parse stop as *file*);
*line* (the changed lines overlap or touch, in A's version of the file);
*line+symbol*; *line+merge* (what Synapse does now: *line*, then git's own
three-way merge of that one file decides; files git does not merge line by
line, such as images, go straight to the merge).

**Data.** The latest 600 commit pairs (fewer where the linear history is
shorter) of six repositories, cloned on 2026-12-14: psf/requests
(`76dfda3dbbe3`), pallets/click (`656c391b60c9`), encode/httpx
(`e347fb5e93b9`), sindresorhus/ky (`1feef4d0774c`), colinhacks/zod
(`6547554142c4`), expressjs/express (`43fca52d28a4`). Python, TypeScript
and JavaScript. Raw results: `bench/conflict-replay/results-e1.json`.

**Results.** 3,405 pairs; 1,257 change a common file; 485 collide.

| Rule | Stopped | Needless | Missed |
| --- | ---: | ---: | ---: |
| file | 1,257 | 772 | 0 |
| symbol | 176 | 77 | 386 |
| symbol+file | 1,007 | 567 | 45 |
| line | 509 | 26 | 2 |
| line+symbol | 574 | 91 | 2 |
| **line+merge** | **484** | **1** | **2** |

Per repository, the line rule stopped needlessly 7 (requests), 6 (click),
1 (httpx), 1 (ky), 9 (zod), 2 (express) times and missed 1 (requests) and 1
(zod) collision. *line+merge* stopped needlessly once (click) and missed 1
(click) and 1 (express).

- A file lock stops 61% of its refusals for nothing (772 of 1,257).
- Symbols alone miss most collisions (386 of 485): many changes are outside
  any function (imports, module-level code, Markdown, configuration), and
  CommonJS assignments (express) are not symbols to the parser.
- Lines are the right unit. "Touch" must include adjacent lines, as git
  does: counting only overlapping lines misses 181 collisions; half a line
  of slack, 36.
- The line rule's 26 needless stops: in 12, C undoes A outright, so both
  sides end with the same text and git takes it; the other 14 share part of
  the change (the same line deleted or moved on both sides) or add lines next
  to a changed line in a way git still merges. Its 2 misses were images
  (no lines to compare).
- *line+merge* gets all of those right. What is left (1 needless, 2 missed)
  are files moved to another folder, where git's rename detection decides;
  an agent's edit writes a file's content and never renames one, so this
  does not come up at edit time.
- How much this helps live depends on how often two agents make the same
  change, which in this replay comes mostly from history that undoes
  itself. The merge only runs when lines touch (about one pair in
  seven here), so it costs nothing on the rest.

**Decision.** Synapse stops an edit when it changes lines that overlap or
touch lines another agent has changed (in the base version of the file)
and git's three-way merge of that file then finds a conflict the edit adds:
the *line+merge* rule (until 2026-12-14, *line* alone). See
[the user guide](user-guide.md#overlapping-edits).

**Limits.** Pairs of consecutive commits stand in for two agents; real
agents' edits are spread over a turn and can be larger. Ground truth is
textual: a change that merges cleanly and still breaks (a changed signature
with a new caller) is not counted here; Synapse's signature-change check is
for that, and is measured separately.

Run it again:

```
npm run build
node bench/conflict-replay/replay.mjs <clone>... --pairs 600 --out results.json
```

## E2: two real agents on overlapping tasks (preliminary)

**Question.** With two real agents given tasks that change the same lines at
the same time, does stopping overlapping edits (`"claims": "refuse"`) get
both agents' work merged, where letting them through (`"off"`) does not?

**Method.** `bench/live-claims/run.mjs`. Two Gemini CLI 0.73 agents (Alpha on
gemini-3.5-flash-lite, Beta on gemini-3.1-flash-lite: separate free
quotas), each in its own worktree of a small Node project. Alpha: give
`applyDiscount` a `cap` parameter; Beta: make it throw a `RangeError` for
percents outside 0–100; both add assertions to `test.js`. Both start at
once. When both are idle, the merge queue merges whatever has changes; an
agent that was stopped is told when the lines are free, moved onto the
merged code and takes another turn, merged in the next round (up to four
rounds). Recorded per run: whose work merged, whether `node test.js` passes
on main, edits stopped. Raw results: `bench/live-claims/results-e2.json`.

**Results** (3 runs each, 2026-12-14):

| Mode | Both merged | Tests pass on main | Edits stopped | Median time |
| --- | ---: | ---: | ---: | ---: |
| refuse | 1 of 3 | 3 of 3 | 4 | 57 s |
| off | 0 of 3 | 3 of 3 | 0 | 60 s |

- **off**: in every run Beta's work could not be merged after Alpha's (it
  changed the same lines); it stays unmerged until someone redoes it.
- **refuse**: the agent that reached the lines second was stopped (4 times
  in all) and the other's work merged. In one run the stopped agent then
  finished on the merged code and both merged. In the other two, its
  follow-up turn ran into the free key's per-minute quota and ended with an
  error, so its work was not done: those runs say nothing about the rule.
- Main stayed green in all six runs: the merge queue only merges work whose
  tests pass.

**Limits.** Three runs per mode on a free key: the quota cut short two of
the three refuse runs, so this shows the mechanism working end to end, not
a rate. A paid key, more runs, and more pairs of tasks are needed for
numbers to compare with E1.

## E3: where start-up time goes

**Method.** `build/startup-bench.mjs` launches a built app (Linux x64, in a
4-core cloud container without a GPU, under Xvfb) on a small repository and
records, from launch: the window, the workbench, synapse-core serving the
repository, and the home tab drawn; medians of warm starts. Variants were
measured in alternating rounds on the same machine, since the machine's own
speed drifted between sessions by more than the effects measured.

**Results** (home tab drawn, median of 3 warm starts, two rounds each):

| Variant | Round 1 | Round 2 |
| --- | ---: | ---: |
| As shipped | 2.60 s | 2.67 s |
| Extension activated with the window (`"*"`) instead of after start-up | 2.83 s | 2.70 s |
| Without the github, merge-conflict and debug-auto-launch extensions | 2.52 s | 2.64 s |
| Also without git and git-base | 2.53 s | 2.29 s |

- The window shows at about 0.5 s and the workbench at about 1.8 s; the
  core serves about 0.4–0.5 s after the workbench and the home tab about
  0.35 s after that. Most of the time is the editor's own start.
- Activating Synapse with the window does not help (its views already
  activate it early), so it was not kept. Leaving out the optional
  extensions is within noise. Git costs 0.1–0.4 s, and Source Control needs
  it.
- What did change: while the core starts, the views draw the state from the
  last session and say "Starting Synapse…" instead of "not running".

**Staying running.** Since the editor's own start is most of the time,
Synapse can skip it: with `window.stayRunning` on (patch 0005), closing the
last window hides it and the app keeps running. `startup-bench.mjs
--reopen` closes the window that way, launches the app again as a launcher
does, and records when the window is back on screen; the same app built
with the patch applied by hand, measured right after a normal warm-start
run on the same machine:

| | Median of 5 |
| --- | ---: |
| Warm start, home tab drawn (stay running off) | 2.94 s |
| Launched again while running hidden, window back on screen | 0.37 s |
| Memory of the app's processes while closed | 1,669 MB (open: 1,665 MB) |

- Of the 0.37 s, almost all is the second launch starting up only to hand
  its request to the running app; clicking the dock icon on macOS skips
  that.
- The memory does not go down while the window is hidden: it is the cost
  of the mode, which is why it is off by default.
