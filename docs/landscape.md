# Landscape: Interlock and Amoeba

Read on 2026-12-14 from their public sites (Interlock: 12 pages under
team-pj-lab.github.io/interlock and /apps; Amoeba: 21 pages of
useamoeba.com). What they claim, what holds up, and what Synapse should
take from them. Claims are theirs; Synapse's own numbers are in
[experiments.md](experiments.md).

## Interlock (Team PJ)

**What it is.** A coordination layer for coding agents, pre-release.
Claude Code is the only agent tested live; Codex and Cursor hooks are
"built" but not run with live agents. It claims functions (since V2; V1
locked files) and checks edits from a Claude Code edit hook, a git
pre-commit hook and a GitHub App check. Three layers: text overlap with
peers' unmerged branches (a rule matching git's merge), declared
signatures plus "effect contracts" (record keys, exceptions, return
shape), and, when an agent stops, tests on its work merged with peers'.
An overlap is refused once and the retry passes; a signature mismatch is
refused every time. Edit check about 3–6 ms at the median.

**Their experiments, in short.** E1: an agent given four tasks calling a
`login` whose signature a teammate changed: 0/20 calls fit without
Interlock, 20/20 with it. E2: same-line edits conflicted 8/8 without,
0/8 with (the second agent refused 8/8), 4 runs per cell. E4: 5,352
consecutive commit pairs, 0 needless blocks, 2 missed. E8–E12: against
other tools (Shepherd, Foremerge), a shared note and no tool, with
hidden checks; headline 60/60 against 37/60 (E11 set P).

**What holds up.** The mechanism works as shown: edit-time refusal ends
same-line conflicts (E2), and a notice alone does not change what an
agent writes (E8: a shared note read 12/12 times, 0/12 fitting calls).
Their method has good habits: a no-tool arm, code-judged verdicts,
needless and missed counted apart, confidence intervals, sets written
down before measuring.

**What does not.**
- Tuned on the test set. E1 was debugged (12 defects fixed) and re-run on
  the same four tasks for its 20/20; E12's definition of a conflict was
  changed after round 21.
- The replay headline is close to a tautology, and ours is too: a rule
  that is git's merge agrees with git's merge. Worse, their 1,817
  "dependent" pairs are counted as conflicts without merging them, so
  "missed 2" is not measured. (Synapse's E1 and E4 merge every pair.)
- Baselines they built (their own file and function locks), or set up
  (Foremerge's wording, Shepherd's heartbeat cut from 60 s to 5 s), with
  no one from those tools involved.
- Hidden checks written by the authors and not published; source,
  harness and per-run data private. Nothing can be reproduced.
- Small samples: 3–6 runs per cell in E1, E2, E6, E8b, E9; E10's 3/12
  against 1/12 is reported without a test. More than 17 sets in E11, and
  the landing page quotes the best one; on Sonnet (set S) the gap is 4
  points with a confidence interval starting at 0.
- Landing-page mix-ups: a 12/12 from E8 shown in E10's row; a latency
  attributed to the wrong version. Cost is up (+36% to +78% per run) and
  left out of the headline. "Cross-machine" runs share one machine.

## Amoeba (useamoeba.com)

**What it is.** "A multiplayer IDE for your team and the coding agents it
runs", free in early access, Delaware company. Claude Code and Codex run
locally under each member's own login; a hosted "Brain" keeps
coordination data and encrypted transcripts; code moves through git
"shadow refs" on the team's remote. Mission Control board of session
cards, lanes per participant, approval cards, prompt-time overlap
warnings (advisory), plans with step owners, anchored comments,
takeover, steering, subagents in worktrees, shared memory pinned to code,
roles, per-turn cost.

**Worth taking.**
- Who pays, on every dispatch ("Uses your Claude account"), and a cost
  receipt per turn.
- Handing work off when an agent hits its usage limit, showing how old
  the last snapshot is before someone takes it over.
- Never retrying an interrupted side effect (push, deploy) on its own:
  show what was sent and let the person record what happened.
- Plan steps with owners; steps not started can be taken by another.
- Comments that stay attached, labelled, when the code they point at
  moves, and that can become a plan step.

**What does not hold up.**
- "Zero data retention" on the home page; transcripts kept 90 days by
  default in the docs, and their own blog says worktrees do not mean zero
  retention.
- "Entirely local" and "your code stays on your machines", while
  transcripts, plans, memories and comments live on a hosted server whose
  keys Amoeba holds ("not end-to-end encryption", in their words).
- "Overlapping edits are caught before they happen … you never collide":
  the warnings are advisory, at prompt time, and fail open ("If the local
  hook or the Brain is unavailable, the prompt continues"). Nothing stops
  an edit.
- Agents can "safely mess up", yet a worktree "is not a container or
  security boundary" (their docs).
- Prompt content goes to Anthropic for overlap checks even for people who
  bring their own account; managed prompts route through a sub-processor
  that appears only in a table.
- Default permission mode: "request permission" in the docs, "Sessions
  open on Full" in release 0.1.50. A safety default changed without the
  docs.
- One vendor-run benchmark chart for their own model router, no method.
  Pricing contradicts itself (no subscription; then Free, Pro, Max;
  credits). A logo wall (Google, Samsung, MIT…) with no case study.

## For Synapse

What Synapse already does that neither does: stop edits at edit time for
every agent it runs (Amoeba only warns; Interlock only Claude Code), a
merge queue, a reviewer agent, a decision log pinned to code,
translation, and replays that merge every pair. What to take, in order:

1. **Handoff on usage limits.** When an agent stops on a quota or rate
   limit (our own E2 was cut short this way), offer to hand its work to
   another agent, with the age of its last snapshot.
2. **Cost and payer.** Show whose account a turn uses and what it cost.
3. **Tell before refusing.** When an agent reads a file whose functions
   another agent changed, give it the new signatures then (Interlock E1:
   refusals mostly disappear when the agent sees the signature first).
4. **Measure the check.** Latency of the edit check at the median and
   99th percentile, with a budget, as Interlock does.
5. **A fair live experiment.** E2 again with 10+ runs per arm, a no-tool
   arm, tasks and checks written down before running, hidden checks
   published afterwards, and cost reported next to the result.

The same criticism applies to us: Synapse's replay results show that its
rule matches git's merge, not that agents finish more work; only a live
experiment like item 5 can show that.
