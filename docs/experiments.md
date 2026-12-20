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
| line+merge | 484 | 1 | 2 |
| **synapse** (the app's own check) | **485** | **0** | **0** |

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
  are files moved to another folder, where git's rename detection decides:
  one side moved a file the other deleted (git: conflict; per path, both
  sides deleted it), or one side moved a file the other changed (git carries
  the change to the new place; per path, it was changed and deleted).
- *synapse* is the check the app runs at each edit (`fileCollides` in
  `claims.ts`), replayed as it is: **485 stopped, 0 needless, 0 missed**. It
  is *line+merge* plus what got it there: Synapse's own line diff and git's
  can line up a change differently, so changes up to 3 lines apart go to
  git's merge (2 collisions were missed at 1 line); a file the other agent
  deleted goes straight to the merge; and files moved are followed as git
  does (a deleted file and an added one at least half alike are one file
  moved; a change to a file the other agent moved is merged where they moved
  it; moved by one and deleted, or moved to two places, by the other is a
  conflict).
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

### E2b: the same, with more runs and a no-tool arm (plan written before the runs; results below)

E2 was too small to tell the modes apart (3 runs each, 2 cut short by a free
key's quota). E2b runs it again with:

- **Three arms**, at least 10 runs each: `refuse` (Synapse stops overlapping
  edits), `off` (Synapse's worktrees and merge queue, nothing stopped), and
  `none` (no tool: each agent is Gemini CLI on its own, approving its own
  tool calls, both in one shared folder at the same time).
- **The same two tasks and agents** as E2 (`bench/live-claims/run.mjs`).
- **Hidden checks, fixed before the runs**: `bench/live-claims/checks.mjs`,
  never shown to the agents. Task A passes when `applyDiscount` takes at most
  `cap` off and nothing changes without one; task B when it throws a
  `RangeError` for percents below 0 or above 100 and still works for 0 and
  100. They run on the code that ends up on main (for `none`, in the shared
  folder).
- **The outcome that counts**: runs where both tasks pass the hidden checks
  on main. Also reported: each task alone, whether `node test.js` passes,
  edits stopped, the person asked, time, and tokens (as the agents report
  them; the free key costs nothing in money).
- A run that hits the key's quota is rested and run once more; if it hits it
  again, it is reported as cut short, not dropped.

**Results (stopped at 8 of 30 runs).** The runs were stopped after 8: on the
free key, two agents working at once keep hitting the per-minute quota, and
the session's background job ends after two hours. Raw results:
`bench/live-claims/results-e2b.json` (it now holds 14 runs; the table is
the first 8, and the 14 are summed up below).

| Arm | Runs | Both tasks on main | Task A | Task B | `node test.js` passes | Cut short by the quota |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| refuse | 3 | 0 | 0 | 3 | 3 | 2 |
| off | 3 | 0 | 3 | 0 | 3 | 0 |
| none | 2 | 1 | 2 | 1 | 2 | 1 |

- **off**: in all 3 runs both agents finished, Alpha's work merged, and
  Beta's work did not merge cleanly on top of it, so task B never reached
  main.
- **none**: in run 2 both agents ended without an error and the tests
  passed, but B's validation was not in the shared folder at the end; A's
  cap was. The runner did not keep the agents' messages for this arm, so
  whether A's write replaced B's or B's never stuck cannot be told; either
  way nothing reported the loss. In run 1 (cut short: A's last request hit
  the quota) both tasks were in the folder.
- **refuse**: in runs 2 and 3 Alpha stopped on the quota after one edit was
  refused, so task A never landed. In run 1, with no quota trouble, Alpha's
  edit was refused once; on its second turn Alpha reported checking the
  percent validation (Beta's task) and merged without the cap. The refusal
  sent Alpha off its own task instead of back to it. That is a fault in
  Synapse's refusal guidance, found here; it is not fixed yet.
- Time and tokens: refuse 50–249 s and 123k–571k tokens a run; off 68–71 s
  and 189k–223k; none 59–72 s and 101k–285k (as the agents report them).

**Why the refused agent left its task (found after the 8 runs).** Run
again to 14 (refuse 0 of 5 with both tasks, 3 cut short; off 0 of 5; none 1
of 4), the refuse arm failed the same way in both runs without quota
trouble. With the transcripts not kept, the flow was replayed with scripted
agents (`packages/core/test/refusal-flow.test.ts`) and checked against real
Gemini CLI turns:

- The message telling the agent its lines were free said only "Lines 1–2 of
  src/pricing.js, which Beta was changing, are free now. You can change
  them." It did not give the agent's task back or say Beta's change was now
  in its files.
- When the refused agent's turn ended, its task went to review, as if done;
  the lines-free message then came outside any task.
- The refusal reached the agent as "The person interrupted your turn to add
  guidance. Continue the same work…", and the only task it named was the
  other agent's.
- "Work on other parts of your task first" had nothing to point to: both
  tasks are entirely in the same lines.
- Gemini CLI forgets a turn that is interrupted before its first answer
  (asked for a code word from that prompt, it replied UNKNOWN; interrupted
  at a permission request, as a refusal is, it remembered).
- A "no" from the person to a repeated overlapping edit reached the agent
  with no reason (it did not happen in these runs).

All of these are fixed (see the user guide, "Overlapping edits"). The
experiment also had faults of its own: the faster model was always Beta, so
the agent stopped was always the same model, and the one with the smaller
quota; transcripts were not kept; the no-tool arm kept no messages; and
"merged" meant a queue merge in two arms and the hidden check in the third.
The runner now alternates the models between the agents (`--alternate`),
keeps transcripts (`--dump`), and records each run's models. The 14 runs
above are with the old messages.

**The refuse arm again, with the fixes (10 runs).** Same tasks, agents,
hidden checks and free key, with the refusal-flow fixes in place and the
models alternated between Alpha and Beta (`--alternate`: in odd runs Alpha is
`gemini-3.5-flash-lite`, in even runs Beta is). Raw results:
`bench/live-claims/results-e2b-fixed.json`.

| Arm | Runs | Both tasks on main | Task A | Task B | `node test.js` passes | Cut short by the quota |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| refuse, before the fixes | 5 | 0 | 0 | 5 | 5 | 3 |
| refuse, with the fixes | 10 | 7 | 8 | 9 | 10 | 2 |

- In every run one edit was stopped (two in run 7). In the 7 runs where both
  tasks landed, the stopped agent's own task passed the hidden checks on
  main and both agents' work merged through the queue; before the fixes,
  the stopped agent's task never landed.
- Runs 7 and 9 were cut short: Alpha (`gemini-3.5-flash-lite` both times)
  ran out of the key's quota after its edit was stopped, so task A never
  landed. Counting only the 8 runs the quota left alone, both tasks landed
  in 7.
- Run 5 is the one clean failure: both agents finished, but Beta's work did
  not merge cleanly on top of Alpha's in four queue rounds, and the person
  was asked 3 times. Beta's last message says it also added tests for the
  new `cap` signature, Alpha's task, in the same test lines.
- Time 48–435 s and 86k–617k tokens a run (as the agents report them); the
  two runs where the person was asked were the slowest (313 and 435 s).

**What this does and does not show.** Eight runs, five of them clean, are
too few to rank the arms, and the quota hits fall unevenly (two of three
refuse runs). Two failure modes showed up: without
stopping, the second agent's work does not merge (`off`, 3 of 3); and with
no tool, one task can go missing without any error (`none`, 1 of 2). The
first refuse runs showed the refusal flow sent the stopped agent off its
task; with that fixed, refuse got both tasks onto main in 7 of 10 runs (7 of
the 8 the quota left alone), against 0 of 5 before. The other arms were not
run again, so this shows the fix worked, not that refuse beats `off` or
`none`: that needs those arms rerun the same way, a paid key or one agent at
a time, and at least 10 runs each.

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

**On macOS and Windows.** The development builds now run both benchmarks
on every OS (`.github/workflows/dev-build.yml`), on GitHub's hosted runners
(macOS 15 on Apple silicon, Windows Server x64, Ubuntu x64 under Xvfb).
Medians of the 4 warm starts and of 5 reopens, one run each (raw:
`bench/startup/`):

| | macOS (arm64) | Windows (x64) | Linux (x64) |
| --- | ---: | ---: | ---: |
| Window on screen | 1.40 s | 0.36 s | 0.57 s |
| Workbench | 2.61 s | 1.19 s | 1.94 s |
| synapse-core serving | 3.75 s | 2.35 s | 2.58 s |
| Home tab drawn | 4.07 s | 2.57 s | 3.24 s |
| First start (fresh profile), home tab | 5.80 s | 4.48 s | 6.11 s |
| **Stay running: window back on screen** | **0.60 s** | **0.27 s** | **0.37 s** |
| Memory while closed (open) | 1,853 MB (1,817) | 1,587 MB (1,538) | 1,888 MB (1,793) |

- Stay running brings the window back in under 0.6 s on all three, against
  2.6–4.1 s for a warm start. On macOS this is the time for a second launch
  of the binary; clicking the dock icon does not start a second process.
- The second launch takes longer to exit than to hand over (1.5 s on macOS,
  2.2 s on Windows, 1.4 s on Linux); the window is already back by then.
- Hosted runners are shared virtual machines without a GPU, so absolute
  times on a real laptop will differ; the macOS runner was the slowest.
- The first two attempts never finished on macOS and Windows: Playwright's
  `close()` does not return there once the editor is running. The bench now
  ends the app's process tree when `close()` has not returned in 20 s, and
  every wait has a limit.

## E4: large repositories, and real parallel branches

**Question.** Do E1's results hold on large codebases, and on branches that
really were developed side by side rather than consecutive commits? And how
often does the signature rule (one agent changes a function's signature,
the other calls it) fire for nothing?

**Data.** Six large repositories, cloned on 2026-12-14: microsoft/vscode
(`9e3d39123a1e`, TypeScript), kubernetes/kubernetes (`b63bb470f728`, Go),
moby/moby (`b006e92f1dfd`, Go), numpy/numpy (`e3e07bf9b504`, Python and C),
spring-projects/spring-boot (`cdbfc33cddc8`, Java), git/git
(`effcdde351a5`, C). Raw results: `bench/conflict-replay/results-e4-*.json`.

**Method.** Two replays with `bench/conflict-replay/replay.mjs`:

- *Consecutive commits*, as in E1: the latest 600 pairs where the
  first-parent history is linear (fewer in kubernetes and moby, whose
  history is mostly merges).
- *Merges* (`--merges`): the latest 300 merge commits on the first-parent
  history, each replayed as two agents from the merge base: one makes the
  first parent's changes, the other the second parent's. Ground truth is
  git's merge of the two parents. Left out: merges with several merge bases,
  and those where a side changes more than 1,000 files (350 of them, 249 in
  spring-boot, whose forward merges from maintenance branches are large).

**Results, consecutive commits.** 2,904 pairs; 831 change a common file;
137 collide.

| Rule | Stopped | Needless | Missed |
| --- | ---: | ---: | ---: |
| file | 831 | 694 | 0 |
| symbol | 60 | 23 | 100 |
| symbol+file | 761 | 636 | 12 |
| line | 147 | 10 | 0 |
| line+symbol | 169 | 32 | 0 |
| line+merge | 139 | 2 | 0 |
| **synapse** (the app's own check) | **137** | **0** | **0** |

**Results, merges.** 1,433 merges; 451 change a common file; 28 collide (23
in git, 5 in spring-boot: the projects that merge by hand; GitHub only
merges pull requests that merge cleanly).

| Rule | Stopped | Needless | Missed |
| --- | ---: | ---: | ---: |
| file | 451 | 423 | 0 |
| symbol | 80 | 79 | 27 |
| symbol+file | 373 | 345 | 0 |
| line | 43 | 15 | 0 |
| line+symbol | 114 | 86 | 0 |
| line+merge | 28 | 0 | 0 |
| **synapse** (the app's own check) | **28** | **0** | **0** |

- The ranking is the same as in E1 at this scale: a file lock stops
  hundreds of edits for nothing; symbols alone miss most collisions;
  *line+merge* is right on all but 2 of 4,337 pairs, both files moved to
  another folder, as in E1. The app's own check, which follows moves, is
  right on all of them.
- The signature rule fired on 32 merges that went in cleanly (11 vscode,
  18 kubernetes, 3 moby). The ones looked at by hand were all false alarms,
  of three kinds: a call that was already in the base file counted as new
  because the function around it changed (the other side had updated that
  call, and the merge keeps its version); a removed or changed method with a
  common name (`Error`, `Stop`, `Name`, `DeepCopyInto`, `_register`)
  matched calls on other types; and a Go function moved to another file of
  its package counted as removed. After fixing those (only calls the agent
  wrote count; calls through an object are not attributed to a method other
  types also define; moves within a package are not removals), the same 32
  merges give **0** alarms.
- Rerun with the code after E5's fixes (bare calls, receiver types,
  imports, same-file ambiguity) and with files moved followed: still **0**
  signature alarms on all 1,433 merges. Over E1 and E4 together (7,742
  pairs, 650 collisions), the app's own edit-time check stops all 650
  collisions and nothing else.

**Limits.** No ground truth for code that merges cleanly and still breaks:
GitHub merge commits never differ from git's merge, and the 3 hand-edited
clean merges (spring-boot) changed no code. So E4 shows the signature rule
stopped firing for nothing, not how many real breaks it catches; the cases
it is for are covered by tests (`claims.test.ts`, `conflicts.test.ts`), and
breaks that need types or behaviour to see are left to the tests run on the
combined work.

Run it again:

```
node bench/conflict-replay/replay.mjs <clone>... --pairs 600
node bench/conflict-replay/replay.mjs <clone>... --merges --pairs 300 --max-files 1000
```

## E5: does the signature rule catch real breaks, and only those?

**Question.** E4 showed the signature rule (one agent changes or removes a
function, another writes a call that no longer fits) stopped firing for
nothing, but had no breaks to catch. How many real breaks does it catch, and
does it still stay quiet on calls that are fine?

**Method.** `bench/signature-cases/run.mjs`. From each repository, 40
functions and methods with a fixed number of parameters are sampled from up
to 900 source files. For each, two agents start from the same commit: agent
1 changes the definition, agent 2 adds a new file next to it that calls it.
The right answer is known by construction, at the level of argument counts:

| Case | Agent 1 | Agent 2 | Right answer |
| --- | --- | --- | --- |
| required | adds a required parameter | calls with the old count | stop |
| removed | removes the function | calls it | stop |
| optional | adds a parameter with a default (TS, JS, Python) | calls with the old count | allow |
| fits | adds a required parameter | already passes it | allow |
| decoy | changes the function | calls its own function of that name | allow |
| decoy-m | changes the method | calls a method of that name on its own class, typed | allow |
| untyped | adds a required parameter to a method | calls it on an object whose type is not written (`def f(obj): obj.m()`) | stop |

Each case goes through `detectConflictsChecked`, the function the app runs
at edit time and after each turn.

**Data.** The E1 clones of zod, ky, requests, httpx and click, and the E4
clones of moby and spring-boot (TypeScript, Python, Go, Java). 280 functions
sampled; 215 could be called from a new file next to them (in TypeScript,
only exported functions and classes). Raw results:
`bench/signature-cases/results-e5.json`.

**Results.**

| Case | Cases | Stopped |
| --- | ---: | ---: |
| required | 215 | **215** |
| removed | 215 | **215** |
| optional | 136 | **0** |
| fits | 215 | **0** |
| decoy | 240 | **0** |
| decoy-m | 168 | **0** |
| untyped | 100 | 76 |

- All 430 breaks with a typed or direct call are caught, and none of the 759
  fine calls is stopped.
- Before the fixes below, the first run caught 339 of 430, and a later one
  stopped 20 fine calls. The fixes:
  a call without an object (`pipe(0)`) was matched to a method of that name
  (only Java's static imports can do that); the receiver's type was not read
  when written in the code (`new Cls()`, a parameter or variable declared
  with the type, a cast); a side-effect import (`import "./x"`) and Python's
  `from . import module` did not make a module's names visible to the file.
- Of the untyped calls, 76 of 100 are caught: those whose method name no
  other type defines. The 24 left are names other types also define, in
  another file or the same one: common names (`pipe`, `default`, `close`,
  `run`, `convert`), overrides in a class hierarchy (`_parse`, `decode`,
  `to_info_dict`), test methods repeated across test classes. Without the
  receiver's type the call could be any of them, and stopping it would bring
  back the false alarms E4 removed; these are left to the tests run on the
  combined work. (Counting another type in the same file as ambiguous too,
  as for other files, took this from 83 to 76: those 7 were caught by luck.)

**Limits.** Truth is by argument count: a call with the right count and the
wrong types, or a change in behaviour, is not a case here. The calls are
written into a new file; a call added inside an existing function goes
through the same matching. Go and Java have no untyped case (receivers are
always typed there); Rust and plain C are not covered.

Run it again:

```
npm run build
node bench/signature-cases/run.mjs <clone>... --per-repo 40 --files 900 --out results.json
```

## E6: how long an edit waits for the check

**Question.** Every edit an agent asks to make waits for Synapse's edit
check (`ClaimService.check`: the line check, then the signature check).
How long is that wait on real repositories, and is it within a budget?

**Budget.** For every repository: median (p50) at most 20 ms, p99 at most
500 ms, and no single edit over 2 s. An agent's own edit takes seconds to
write, so 20 ms is not felt; half a second now and then is noticed but does
not break the flow. This budget was set after the first measurement below,
not before it.

**Method.** `bench/edit-latency/run.mjs`. For up to 150 pairs of
consecutive commits A then C on each repository's first-parent history,
agent "alpha" holds A's change (as in the replay, E1) and agent "beta"
edits each file C changes, one edit at a time, from A's version to C's (at
most 20 edits per pair). Alpha's work is analysed once per pair, as the app
does in the background; each of beta's edits is timed through the same
function the app calls. Times are on this cloud machine (one run, cold
caches at the start of each pair).

**Data.** The E1 and E4 clones: requests, click, httpx, ky, zod, express,
vscode, kubernetes, moby, numpy, spring-boot, git. 5,040 timed edits. Raw
results: `bench/edit-latency/results-e6.json` (and `results-e6-before.json`
for the first run).

**Results.** Every edit, in ms:

| Repository | Edits | p50 | p90 | p99 | max | first run: p99 / max |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| requests | 281 | 3.7 | 8.4 | 17 | 151 | 52 / 280 |
| click | 372 | 6.4 | 14.7 | 27 | 56 | 69 / 277 |
| httpx | 413 | 5.2 | 7.9 | 15 | 28 | 15 / 24 |
| ky | 734 | 7.7 | 16.4 | 48 | 94 | 43 / 189 |
| zod | 596 | 8.6 | 27.6 | 68 | 106 | 21 / 27 |
| express | 294 | 0.1 | 8.4 | 19 | 21 | 19 / 22 |
| vscode | 1,160 | 12.5 | 29.6 | **383** | **1,464** | 2,196 / 15,813 |
| kubernetes | 208 | 0 | 32.7 | 232 | 415 | 242 / 1,040 |
| moby | 228 | 11.2 | 23.3 | 42 | 334 | 61 / 1,666 |
| numpy | 454 | 0 | 32.7 | 340 | 530 | 76 / 326 |
| spring-boot | 197 | 10.5 | 13.7 | 19 | 22 | 38 / 46 |
| git | 103 | 0 | 9.3 | 18 | 19 | 49 / 115 |

- All twelve repositories are within the budget. The slowest is vscode:
  p99 383 ms, one edit at 1.5 s.
- The first run was not: vscode had p99 2.2 s and one edit at 15.8 s.
  Profiling showed the time going to matching each call's module against
  every import, to one `git grep` per method name (the search for other
  types' methods of the same name), and to parsing files of 2 MB and more.
  The fixes: module matches and import lookups are remembered; the search is
  one `git grep` per language for all names; files over 1 MB are not parsed
  for signatures (the same cap ownership analysis already used); and the
  signature check is skipped when the edit mentions none of the names, files
  or callees another agent is changing.
- The decisions did not change: the same edits are refused in both runs
  (208 in all), and E5 run again after the fixes gives the same results
  (430 of 430 breaks caught, 0 of 759 fine calls stopped, 76 of 100 untyped).
- p50 of 0 ms (express, kubernetes, numpy, git) means most of beta's edits
  there are to files alpha does not touch and call nothing alpha changes:
  the check ends at the first test.

**Limits.** One machine, one run; times on a laptop will differ. Numbers
are for the check alone, not for the round trip through the agent's
protocol. A file over 1 MB gets the line check but not the signature check.
The 1.5 s edit in vscode is a large file in a large repository; a check that
size is still possible there.

Run it again:

```
npm run build
node bench/edit-latency/run.mjs <clone>... --pairs 150 --edits 20 --out results.json
```

## E7: held-out repositories (plan written before the runs)

**Question.** E1 and E4 shaped the edit-time check: misses found there were
fixed and the same pairs measured again, so their "0 needless, 0 missed" is
measured on the data the check was tuned on. Does the check hold on
repositories it has never seen?

**Plan, fixed before any run.**

- **Code frozen** at commit `0001afe` (synapse-core's `claims.ts`,
  `conflicts.ts`, `symbols.ts` and `linediff.ts` as they are there). Whatever
  E7 finds is reported as found; a fix made afterwards is measured on new
  repositories, not on these.
- **Repositories**, none in E1 or E4, cloned on 2026-12-20, two per language
  the parser supports (one for Java): pallets/flask (`49943b5a9441`),
  psf/black (`c518f0f3ee40`), axios/axios (`d0b4227ce75f`), vuejs/core
  (`f6d7e14af7f5`), spf13/cobra (`7e347144575b`), gin-gonic/gin
  (`fb80bbdcf8d2`), BurntSushi/ripgrep (`3e85c6c148fd`), tokio-rs/axum
  (`b04b2988591c`), google/gson (`e44a74aa3147`).
- **Method**: `bench/conflict-replay/replay.mjs` as in E1 (the latest 600
  consecutive pairs each) and E4 (`--merges`, the latest 300 merges each,
  `--max-files 1000`).
- **Reported**: the same table as E1 and E4 for each mode, and every pair the
  app's own check (*synapse*) gets wrong, with the reason.
- **Pass**: the *synapse* check stops no more than 1% of the pairs git merges
  cleanly needlessly, and misses no more than 1% of the collisions. Above
  that, the E1/E4 numbers are not to be quoted without E7's next to them.

**Results, consecutive commits** (run 2026-12-20, code at `0001afe`). 5,400
pairs; 1,545 change a common file; 465 collide. Raw results:
`bench/conflict-replay/results-e7-pairs.json`.

| Rule | Stopped | Needless | Missed |
| --- | ---: | ---: | ---: |
| file | 1,545 | 1,080 | 0 |
| symbol | 214 | 77 | 328 |
| symbol+file | 1,290 | 867 | 42 |
| line | 494 | 30 | 1 |
| line+symbol | 563 | 98 | 0 |
| line+merge | 467 | 5 | 3 |
| **synapse** (the app's own check) | **463** | **1** | **3** |

**Results, merges.** 892 merges (black and axum merge little by hand: 2 and
13); 254 change a common file; 91 collide. Raw results:
`bench/conflict-replay/results-e7-merges.json`.

| Rule | Stopped | Needless | Missed |
| --- | ---: | ---: | ---: |
| file | 254 | 163 | 0 |
| symbol | 76 | 29 | 44 |
| symbol+file | 193 | 104 | 2 |
| line | 116 | 25 | 0 |
| line+symbol | 132 | 41 | 0 |
| line+merge | 92 | 1 | 0 |
| **synapse** (the app's own check) | **92** | **1** | **0** |

- **Pass, but not zero.** Over both modes the app's check stopped 2 of 5,736
  clean pairs needlessly (0.03%) and missed 3 of 556 collisions (0.5%), inside
  the 1% the plan allowed. E1 and E4's "0 needless, 0 missed" did not carry
  over exactly to code the check had not seen; quote them with these.
- **The 3 misses** (vuejs/core 1, spf13/cobra 2) are all one shape: the
  second commit changes lines the first commit *added* (it removes struct
  fields the first added, adds the final newline to the last line the first
  wrote, inserts into a block the first added). The check compares changed
  lines in the base version, where those lines do not exist. Two agents that
  start from the same base cannot edit lines only the other has written, so
  this is mostly how consecutive-commit replay works rather than something
  agents in separate worktrees do; it can happen after one agent takes over
  or merges another's work.
- **The 2 needless stops**: axios `package-lock.json`, where both sides delete
  blocks of neighbouring lines and git still merges them; and a flask merge
  across two Python files and two docs pages.
- **The signature rule** fired on 4 of the 889 merges git made cleanly. One
  is a real break git did not see: in gin-gonic/gin `4892650ef8c0`, one side
  removed `createTestContext` and the other added calls to it
  (`context_test.go:242`, `:249`); the merged code does not compile until a
  later commit, "Fix exported test function" (`fe49f0b`). The other 3 are
  false alarms: a function moved to another file (vuejs/core `track`, to
  `dep.ts`), a generated bundle (axios `dist/axios.js`, where `isDate` is
  still defined), and an overloaded constructor matched against a call with
  no arguments (gson `new Gson()`). E4's "0 alarms" after its fixes was
  measured on its own data; on new data the rule is right 1 time in 4.
- Nothing was changed after these runs; fixes for the misses and the false
  alarms are to be measured on further repositories.

## E8: real Claude agents on overlapping tasks (plan written before the runs)

**Question.** The core hypothesis: with two agents working on overlapping
tasks at the same time, does Synapse get both agents' work onto main more
often than the same agents without it? E2b asked this with free-tier Gemini
agents and was cut short by their quota. E8 asks it with Claude.

**Plan, fixed before any run.**

- **Agents**: two Claude agents, both `claude-sonnet-5-5`, on the person's
  own `ANTHROPIC_API_KEY` (a paid key, so no per-minute quota cuts runs short).
  In the Synapse arms, the Claude preset (its ACP adapter); in `none`, the
  Claude CLI (`claude -p --dangerously-skip-permissions`), both in one folder.
- **Tasks, checks and arms**: as E2b (`bench/live-claims/run.mjs`,
  `checks.mjs`), with `--agent claude`: `refuse`, `off` and `none`, **10 runs
  each**. The merge queue runs the tests before it merges (the bench now
  trusts the repository it wrote; until 2026-12-20 its `testCommand` could go
  untrusted and the queue then merged without running it).
- **Outcome that counts**: runs where both tasks pass the hidden checks on
  main. Also: each task alone, `node test.js` on main, edits stopped, time,
  tokens.
- **Hypothesis holds** if `refuse` has both tasks on main in at least 7 of 10
  runs, and in at least 3 more runs than `off` and than `none`. A run that
  ends in an API error is run once more; if it fails again it is reported as
  failed, not dropped.

Run it:

```
npm run build
ANTHROPIC_API_KEY=… node bench/live-claims/run.mjs --agent claude --runs 10 --modes refuse,off,none --out bench/live-claims/results-e8.json --resume
```
