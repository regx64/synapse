# Status against the plan

Last updated 2026-12-22 (first written 2026-11-23). "Done" means implemented
and covered by tests or a run recorded here; "not verified" means written but
not yet run end to end. What changed in each version: [CHANGELOG.md](../CHANGELOG.md).

## Where things stand

- **Built:** everything the plan lists for phases 1–4 that code can do, plus
  ten collaboration features (F1–F10), edit-time claims (overlapping lines,
  broken calls, moved files), stay-running mode, translation, and the
  security work below. The test suite passes on Linux, macOS and Windows.
- **Measured:** the edit check against git's merge on 7,742 real commit pairs
  and merges it was tuned on (0 wrong), and on 6,292 from nine repositories it
  had never seen (E7: 2 needless stops, 3 missed collisions; the signature
  rule caught one real break git merged cleanly and raised 3 false alarms),
  its latency on 12 repositories (E6), start-up on three
  OSes (E3), and real Gemini agents on overlapping tasks (E2, E2b: both tasks
  on main in 7 of 10 runs with the refusal-flow fixes). See
  [experiments.md](experiments.md).
- **Security:** a Claude Security scan and triage of the whole repository;
  every valid finding is fixed. A repository's own config can only make the
  agent policy stricter, its commands and its agent-CLI settings run only once
  the person trusts them, and the core's token is outside the repository.
  Eleven components were not read by the scan (it was cut short).
- **No gate passed yet.** G0 needs interviews; G1 has 6 core patches against
  its draft limit of 5 (the patch budget is now 60), and its upstream sync is
  overdue: the pin is six releases behind and the patches do not apply to the
  latest one (see phase 1); G2 needs runs with real Claude and Codex and
  outside testers; G3 comes after month 6. Besides the sync, what is left is
  mostly people, credentials and certificates, not code;
  [ROADMAP.md](../ROADMAP.md) lists the code that is.

## Phase 1: Fork foundation

| Item | State |
| --- | --- |
| Build repo: pinned upstream tag, patch-apply script, `product.json`, telemetry off, Open VSX | Done. Steps fetch → patch → prepare → branding check ran against Code - OSS 1.151.1 |
| Development builds for Linux, macOS, Windows in CI | Done: full Code - OSS 1.151.1 builds on Linux x64, macOS arm64 and Windows x64 (`dev-build.yml`); unsigned artifacts. Each build is then launched and checked (`build/smoke-app.mjs`): the workbench opens under the Synapse name, the built-in extension starts synapse-core, the agents list, home tab and agent column render, agent status shows in the title bar, the workbench uses Synapse Dark and Pretendard, the Korean language pack ships, no Copilot and no telemetry notice; a screenshot is kept |
| Built-in extension skeleton: board panel, commands, status bar | Done (beyond skeleton: markers, diagnostics, review panel). Smoke-tested in VS Code 1.151.1 (`npm run test:smoke -w extensions/synapse-collab`): activates, starts the core with the editor's runtime, shows a two-agent conflict in the Problems panel, registers its commands, and applies an agent policy edited as JSON. The board (all five tabs) and the review panel (blocked, clean and merged reviews) were rendered in Chromium from real core state and checked by eye. |
| synapse-core skeleton: separate process, local JSON-RPC API, state store, event stream | Done |
| Rehearse one upstream sync and measure it | Done 2026-12-31: 1.147.0 → 1.151.1, four minor versions at once and 12 days after its release. Patch 0002 was rewritten for the new build script, patch 0005 applied but had to change to compile, 0001, 0003, 0004 and 0006 applied unchanged; the builds passed on all three OSes. An agent did it in under an hour, builds included and next to other work, so there is still no figure for person-hours |

The license check on the built app (`build/check-output-licenses.mjs`) found that upstream's build left out the Copilot CLI's `LICENSE.md`, which its license requires to ship. The built-in GitHub Copilot is now removed altogether (core patch 0002), and the same check fails the build if any part of it ships.

G1 numbers so far: **6 core patches** (publisher and copyright from `product.json`; no built-in Copilot; the Synapse workbench; built-in language packs; stay running; Linux packages without the tunnel binary), against G1's draft limit of 5 and a patch budget of 60 (raised from 20 for the UI redesign; see `patches/series.json`); dev builds on 3 OSes pass (about 7 minutes on Linux and macOS, 12 on Windows); unsigned release builds run end to end on four platforms (2026-12-15); the first upstream sync took under an hour of agent time (person-hours not measured). After it the Korean UI still lacks 2,778 strings, all in the hidden AI features (chat, agent sessions, MCP).

## Phase 2: MVP

| Item | State |
| --- | --- |
| Two ACP adapters (Claude, Codex CLI); start, stop, restart | Done for the ACP client and lifecycle; presets pinned. Tested end to end with the scripted ACP agent; real adapters checked by `scripts/acp-compat.mjs` (handshake only, no prompts) |
| Per-agent worktree creation and cleanup | Done |
| Ownership tracking down to the symbol with tree-sitter | Done for TypeScript/TSX, JavaScript, Python, Go, Rust, Java |
| Conflict detection: same symbol; signature change with callers in another worktree | Done, plus textual-conflict prediction and same-file info. Arity-aware: a new call that already fits the new signature is not flagged |
| Collaboration UI and editor markers | Done (extension): redesigned as three columns (agents, a pinned home tab, the selected agent's conversation, plan and changes), Synapse Dark, Pretendard/JetBrains Mono, English and Korean; see docs/ui-style.md. `build/ui-shots.mjs` captures it with four demo agents |
| Combined review: diff of the merged result, test run, merge | Done (core, CLI, extension panel with per-file diff editor) |

ACP compatibility run on 2026-11-23 (`node scripts/acp-compat.mjs claude codex mock`):

| Adapter | initialize | session/new |
| --- | --- | --- |
| `@agentclientprotocol/claude-agent-acp@0.109.1` | ok, protocol v1 | ok |
| `@agentclientprotocol/codex-acp@2.9.0` (replaces the deprecated `@zed-industries/codex-acp`) | ok, protocol v1; auth methods `api-key`, `chat-gpt` | auth required (no credentials on the test machine), as expected |
| scripted mock agent | ok | ok |

No prompts have been sent to real Claude or Codex agents yet: a full turn
with them inside Synapse is still to be run with credentials. Real Gemini CLI
agents have run full tasks (plan first, goal split, reviewer, the E2 and E2b
experiments). Since 2026-12-17 the Codex preset needs an OpenAI API key and
runs with a Codex home of its own (checked against codex-acp 2.9.0: the
session opens with the API key as its only sign-in).

The phase 2 criterion, "signature change plus new caller flagged before merge
in at least 9 of 10 runs", is met deterministically with scripted agents
(`packages/core/test/conflicts.test.ts`, `packages/cli/test/e2e.test.ts`,
`npm run demo`). It still has to be measured with real agents, whose edits
vary from run to run, and with two weeks of internal use.

## Phase 3: Collaboration features

| Item | State |
| --- | --- |
| Task graph: split a goal into subtasks, assign, dependencies | Done: tasks with assignee, dependencies (cycles rejected), scope, auto-start; board tab and CLI |
| Team mode | MVP: teammates' agents shared through the git remote (`refs/synapse/team/…`, no server), part of conflict detection and shown read-only; off by default. Tested with a bare remote and two clones (`packages/core/test/team.test.ts`). Continuing a teammate's agent's work (`team.adopt`) with a claim that alerts its owner, and editor/viewer roles from the shared config. Not yet: presence finer than the sync interval; roles are a coordination aid, not access control |
| Overview (home tab) | Done: the home tab opens on what needs the person (alerts computed in the core, `computeAlerts`, with one-click actions) and every agent at a glance; `synapse alerts`. Tested in `packages/core/test/alerts.test.ts`; rendered from real core state and checked by eye |
| Live diff and comments | Done: an agent's changes refresh with every snapshot; comments on lines follow their code, and become guidance, a task, or a note. Tested in `packages/core/test/comments.test.ts`; the panel was rendered from real core state and checked by eye |
| Steering and takeover | Done: guidance for a working agent (after the turn or interrupting it; the task stays in progress) and handing unfinished work, task and context to another agent. Tested with scripted agents (`packages/core/test/steer.test.ts`) |
| Handoffs and messages in a structured format (C2) | Done: typed messages with files and symbols; automatic handoffs on "done" use ownership facts; delivered as labeled data; flagged messages held for the person |
| Shared decision log | Done: propose / accept / supersede; accepted decisions in every task prompt; Markdown file. Decisions can be pinned to files and symbols: flagged when that code changes on the base branch, and a `decision` warning when an agent changes it before merge |
| Permission model with human approval | Done for everything that goes through Synapse: per-agent file, command and network rules, approvals, audit log, warnings for risky commands run unasked. Agents' own tools confined by an OS sandbox on Linux and macOS (`packages/core/test/sandbox.test.ts`); none on Windows (see Known limits) |
| Agent-side tools | Synapse MCP server per agent session, with a restricted per-agent-token API |

Tested with scripted agents (`packages/cli/test/phase3.test.ts`, `packages/core/test/policy.test.ts`). The closest evidence on the done criterion so far is E2b: with real Gemini agents on overlapping tasks, both tasks reached main in 7 of 10 runs with Synapse stopping the overlap, and the second agent's work never merged without it (3 of 3, before the fixes). The plan's done criterion (fewer manual merges and fixes on the same tasks) needs real agents and a before/after comparison.

## Phase 4: Public beta

| Item | State |
| --- | --- |
| macOS signing and notarization, Windows signing, auto-update | Scaffolding: `release.yml` (signing steps run when secrets exist), update feed generator and a no-dependency update server implementing the Code - OSS update protocol (tested). The unsigned release builds run end to end on all four platforms (15 Dec 2026, by hand, not published). Not run: signing (needs certificates) and an update host |
| Docs, onboarding, example repos | Done: getting started, user guide, privacy and data flow, release guide; in-editor walkthrough; `examples/shop-js`, `examples/inventory-py` (their tests pass) |
| Telemetry and crash reports | Decided: no telemetry at all (removed 2026-11-23). Crash reports are redacted and stay on the user's machine. Upstream's collection endpoints are kept out by `build/check-branding.mjs` |
| GitHub issues, contribution guide, public roadmap | Done: issue and PR templates, CONTRIBUTING, ROADMAP, SECURITY, CODE_OF_CONDUCT |

Done criteria (50 beta users, retention measurement) are outside what code can do.

## Known limits

- **Call matching.** Calls are resolved through imports in every supported
  language: JavaScript/TypeScript and Python imports, Go import paths and
  packages (folders), Java class and static imports and packages, Rust `use`
  declarations and `crate::` paths. A method call (`obj.add()`) counts only
  where the calling file can see the defining file, package or class. What
  remains approximate: the type of `obj` is not inferred, so in a file that
  does see the class, a same-named method of another class can still raise a
  warning; JavaScript workspace-package imports are matched by package folder
  name, not by `package.json` resolution; Rust `super::` paths are matched by
  module name.
- **Agents' own tools.** Agents such as Claude Code edit files and run
  commands with their own tools. On Linux (bubblewrap) and macOS (Seatbelt)
  each agent is confined by the OS: its own tools write only inside its
  worktree and its CLI's own folders, and cannot read the core's token. The
  sandbox does not stop reads elsewhere or network use. On Windows, and on
  Linux without bubblewrap, agents run unconfined, as before.
- **Upstream branding in the UI.** The build renames "VS Code" to Synapse in UI text (`build/rebrand.mjs`). Left: phrases naming Microsoft's real products, "Microsoft" for its own services, and help links to Microsoft's documentation; see [branding-audit.md](branding-audit.md).
- **No built-in AI chat.** The built-in GitHub Copilot is removed (patch 0002) and the editor's own AI features (chat, Agents window) are off by default (`chat.disableAIFeatures`). Synapse's agents work through its own views, not that chat.
- **Same-user processes.** The core's full-access token is kept outside the
  repository, in `~/.synapse/run` (mode 0700), and agent commands that name
  that folder are refused; it used to be in `.synapse/core.json`, two folders
  up from every worktree. An agent's own code that runs without asking (its
  shell, or a test it wrote and the person allowed) runs as the person and can
  still reach it. Only OS-level isolation (containers, separate users) closes
  that.
- **Instruction screening is heuristic.** It catches common injection
  phrasing, not every attack; agent text is always labeled as data as the
  main defense.
- **Ownership speed (risk T5).** Ownership uses file watching and refreshes
  150 ms after an agent's last change, or once a second while its files keep
  changing (`ownershipDebounceMs`); the conflict check follows 100 ms after a
  refresh, at most 500 ms while refreshes keep coming. `npm run bench` measures
  the work itself; on a 2,000-file TypeScript repository with 4 agents each
  editing 200 files, one agent's refresh after a one-file edit takes about
  50 ms, a refresh with no new changes about 15 ms per agent, and a full
  conflict check about 50 ms (2026-11-23, Linux container). Before the caching
  below: 1.8 s and 1.2 s. Snapshots keep a private git index per
  worktree, so git re-hashes only changed files, and while an agent edits, only
  the paths file watching reported are looked at; a look at the whole worktree
  follows 2 s after the last of them, at the latest after 10 s, and before
  every review and merge; unchanged snapshots skip the
  refresh; file contents are read in one batched `git cat-file` and cached by
  blob id; files whose before and after blobs did not change keep their
  analysis; merge predictions are cached per pair of snapshots.

## First two weeks checklist

| Item | State |
| --- | --- |
| Settle team size and weekly hours | Open: a decision for the team |
| Trademark search on "Synapse", three alternative names (L3) | Open, due before the public beta. Skipped on 2026-11-23 as "not needed for a non-profit project", which does not hold: trademark conflict does not depend on making money, and Azure Synapse Analytics, Razer Synapse and Matrix Synapse are software products. Search Korea (KIPRIS), the US (USPTO) and the EU (EUIPO) in classes 9 and 42. Identity stays centralized in `product.json` and package names, so a rename remains cheap |
| Interview 10 developers (S4) | Open |
| Use the VS Code 1.147 Agents window, write down gaps (S1) | Open |
| Spike: Claude and Codex CLI over ACP | Done in code; `scripts/acp-compat.mjs` checks both adapters; running both at once is covered by the e2e test with scripted agents |
| Read VSCodium's build scripts, settle the build repo layout (T1) | Done (`build/`, `patches/`, `product.json`) |
| Read the agent CLI terms (L5) | Done 2026-11-23, re-read 2026-12-17 with Gemini added: [agent-terms.md](agent-terms.md). Claude and Codex need API keys (Anthropic forbids subscription login in tools built on its Agent SDK; OpenAI's terms do not cover a third-party app using a ChatGPT sign-in through Codex). Gemini CLI is being replaced by Antigravity CLI; Gemini API users in the EEA, Switzerland and the UK need a paid key |
| Draft the core ↔ extension API (T7) | Done: [core-api.md](core-api.md) |
| Record the G0 decision | Open |
