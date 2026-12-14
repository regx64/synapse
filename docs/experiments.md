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
*line+symbol*.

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
| **line** | **509** | **26** | **2** |
| line+symbol | 574 | 91 | 2 |

Per repository, the line rule stopped needlessly 7 (requests), 6 (click),
1 (httpx), 1 (ky), 9 (zod), 2 (express) times and missed 1 (requests) and 1
(zod) collision.

- A file lock stops 61% of its refusals for nothing (772 of 1,257).
- Symbols alone miss most collisions (386 of 485): many changes are outside
  any function (imports, module-level code, Markdown, configuration), and
  CommonJS assignments (express) are not symbols to the parser.
- Lines are the right unit. "Touch" must include adjacent lines, as git
  does: counting only overlapping lines misses 181 collisions; half a line
  of slack, 36.
- Several of the line rule's "needless" stops are edits git merges only by
  coincidence: in one, C deletes a line A had just added, and both sides
  "delete" it. Stopping those is right.

**Decision.** Synapse stops an edit when it changes lines that overlap or
touch lines another agent has changed (in the base version of the file):
the *line* rule. See [the user guide](user-guide.md#overlapping-edits).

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
