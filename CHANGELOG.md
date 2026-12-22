# Changelog

Every pull request merged into `main`, newest first, with the commits in it. The versions (`v0.1.0` … `v0.25.0`) number those merges in this file; there are no git tags for them yet, and the packages themselves are still versioned 0.1.0. Tests are the number passing in `npm test` at merge; core patches are patches to Code - OSS (budget 60, 20 until the UI redesign). A Korean version with a sentence on each change: [CHANGELOG.ko.md](CHANGELOG.ko.md).

## v0.25.0

2026-12-18 · [#30](https://github.com/regx64/synapse/pull/30) Website: the Claude CLI preset on the home, features and install pages · 1 commit, 4 files, +87 −4 · tests: 175 · core patches: 6

- `d6c2c1d` Website: the Claude CLI preset on the home, features and install pages (4 files, +87 −4)

## v0.24.0

2026-12-18 · [#29](https://github.com/regx64/synapse/pull/29) Claude CLI preset: the user's own claude, followed through hooks · 1 commit, 21 files, +1,345 −44 · tests: 175 · core patches: 6

- `375c34a` Claude CLI preset: the user's own `claude`, followed through hooks (21 files, +1,345 −44)

## v0.23.0

2026-12-18 · [#28](https://github.com/regx64/synapse/pull/28) Website: framed dither hero, ruled sections, pixel diagrams · 2 commits, 11 files, +438 −254 · tests: 166 · core patches: 6

- `9fd57ac` Website: framed dither hero, ruled sections, pixel diagrams (7 files, +411 −227)
- `660a8ea` Website: smaller type scale (7 files, +31 −31)

## v0.22.0

2026-12-18 · [#27](https://github.com/regx64/synapse/pull/27) Website: new promotional site in web/ · 1 commit, 42 files, +6,356 −675 · tests: 166 · core patches: 6

- `409c614` Website: new promotional site in web/, old site/ removed (42 files, +6,356 −675)

## v0.21.0

2026-12-18 · [#26](https://github.com/regx64/synapse/pull/26) Docs up to date; Gemini's move to Antigravity CLI; picker titled Agents · 1 commit, 6 files, +102 −34 · tests: 166 · core patches: 6

- `ebb17e5` Docs brought up to date; Gemini's move to Antigravity CLI; picker titled "Agents" (6 files, +102 −34)

## v0.20.0

2026-12-18 · [#25](https://github.com/regx64/synapse/pull/25) Agent vendors' terms re-read; Codex preset API-key-only · 2 commits, 9 files, +292 −64 · tests: 166 · core patches: 6

- `1f76acc` Agent vendors' terms re-read: Claude, Codex and Gemini (4 files, +207 −56)
- `e5a6660` Codex preset: API key only, in a Codex home of its own (8 files, +95 −18)

## v0.19.0

2026-12-17 · [#24](https://github.com/regx64/synapse/pull/24) Remove getdesign.md's DESIGN.md; the trademark search is still due · 1 commit, 9 files, +17 −161 · tests: 165 · core patches: 6

- `00afca8` Remove getdesign.md's DESIGN.md; the trademark search is still due (9 files, +17 −161)

## v0.18.0

2026-12-17 · [#23](https://github.com/regx64/synapse/pull/23) Keep the core's full-access token out of agents' reach; changelog · 2 commits, 21 files, +656 −74 · tests: 165 · core patches: 6

- `5444811` Keep the core's full-access token out of agents' reach (17 files, +172 −72)
- `3cdb4a0` Changelog: every merged pull request as a version, in English and Korean (4 files, +484 −2)

## v0.17.0

2026-12-17 · [#21](https://github.com/regx64/synapse/pull/21) Landscape follow-ups: read notices, usage-limit handoff, cost, latency, E2 rerun, releases · 32 commits, 77 files, +4,833 −272 · tests: 167 · core patches: 6

- `857c139` Claims: tell an agent the new signature when it reads a file that uses it (6 files, +141)
- `b59da11` Agents: a turn that ends on a usage limit offers to hand the work over (8 files, +114 −6)
- `fd4a6a9` Agents: whose account pays for a turn, and what it cost (8 files, +188 −11)
- `85d30ad` E2b: plan and hidden checks, written before the runs (3 files, +133 −12)
- `8374e89` E2b: two more tries after longer rests when a run hits the quota; keep and mark it otherwise (1 file, +6 −4)
- `4c6f6c1` Patches: stay-running imports FocusMode from where it is exported (1 file, +4 −4)
- `8bd7633` Dev builds: measure start-up and stay-running reopen on every OS (1 file, +24)
- `2a03d72` Claims: a faster signature check in large repositories (3 files, +110 −13)
- `96fb23e` Release: Linux packages on Ubuntu 22.04, Intel macOS on macos-15-intel (1 file, +4 −2)
- `011e236` E6: benchmark how long the edit check takes on real commits (1 file, +125)
- `03b4448` E6 results with a latency budget; E2b runner can resume after a restart (5 files, +698 −9)
- `5bfbc36` Linux packages: do not expect the tunnel binary (patch 0006) (3 files, +45 −1)
- `044489a` Start-up bench: bound every wait so a hung app cannot hold a CI job (2 files, +48 −10)
- `4f3d2f0` E3 on macOS and Windows: start-up and stay-running reopen (8 files, +416 −1)
- `daaf037` Release docs: the unsigned builds run on all four platforms; Linux needs glibc 2.34 (2 files, +14 −3)
- `022c6ff` E2b: results of the 8 runs, stopped early (3 files, +298 −2)
- `6f8d5d8` E2b runner: --dump keeps each run's transcripts, audit, approvals and queue (1 file, +18)
- `9f2dbff` A refused agent keeps its task (14 files, +504 −56)
- `290155f` Fix four core bugs found in an audit (7 files, +170 −18)
- `38339ab` Docs: commands split on & too; output to a file asks (2 files, +7 −4)
- `4c02ce7` Test-failure feedback is shown as Synapse's message, not the person's (2 files, +3 −1)
- `09ee47e` Refusal-flow test: single-line edits (Windows checks files out with CRLF) (1 file, +5 −3)
- `dc3a141` Enable Claude Code workflows for sessions in this repository (1 file, +3)
- `3a182c5` Fix nine security findings from the triage (18 files, +483 −67)
- `6e5ba6f` Fix scan findings S-F1 to S-F4 (6 files, +191 −22)
- `01acf92` A repository's own config can only make the agent policy stricter (4 files, +159 −6)
- `f6f026d` Policy: a git object path or URL is not resolved as a local file (1 file, +8 −2)
- `d315614` Policy: compare paths against the worktree resolved the same way (2 files, +8 −4)
- `21804b5` Run the repository's own commands only once the person trusts them (18 files, +284 −18)
- `a15c8a5` Fix F8, F12, F13 from the triage (9 files, +91 −20)
- `49187aa` Agent CLIs' settings in a repository apply only once the person trusts them (9 files, +159 −8)
- `835ff02` E2b: the refuse arm rerun with the refusal-flow fixes, in docs and on the site (3 files, +414 −7)

## v0.16.0

2026-12-15 · [#20](https://github.com/regx64/synapse/pull/20) Site: Apple-style showcase, one message per tile · 2 commits, 5 files, +542 −1,176 · tests: 132 · core patches: 5

- `3e8d093` Site: Apple-style showcase (getdesign.md apple DESIGN.md) (5 files, +535 −1,175)
- `d9b07ae` Site: black and white instead of Apple's blue (1 file, +14 −8)

## v0.15.0

2026-12-15 · [#19](https://github.com/regx64/synapse/pull/19) Site and docs: 0 wrong calls on all 7,742 replayed pairs · 1 commit, 4 files, +560 −525 · tests: 132 · core patches: 5

- `381d123` Site and docs: E4 merges rerun, 0 wrong calls on all 7,742 pairs (4 files, +560 −525)

## v0.14.0

2026-12-14 · [#18](https://github.com/regx64/synapse/pull/18) Edit check follows files moved (0 wrong on E1/E4 pairs); site in v0's design · 4 commits, 15 files, +1,572 −316 · tests: 132 · core patches: 5

- `9ee9d32` Claims: follow files moved, as git's merge does (5 files, +191 −18)
- `6d41172` Site: renewal (3 files, +465 −199)
- `82ee3ce` Docs: E1 and E4 consecutive commits with the move-aware check: 0 needless, 0 missed (4 files, +52 −59)
- `43ae891` Site: v0's design language (getdesign.md DESIGN.md) (6 files, +1,142 −318)

## v0.13.0

2026-12-14 · [#17](https://github.com/regx64/synapse/pull/17) Project page on Vercel; blocking accuracy (E5, edit-time check matches line+merge) · 15 commits, 22 files, +1,855 −738 · tests: 130 · core patches: 5

- `31a701d` Site: project page in the repo, ready for Vercel (6 files, +365)
- `c839c0a` Claims: one collision function for app and replay; bare calls never reach methods (4 files, +316 −18)
- `179c140` Signature rule: count calls whose receiver type is written down (3 files, +79 −7)
- `07982f1` Signature rule: find the receiver in a call text that holds the whole statement (2 files, +18 −5)
- `40cc2dc` E5: a break case whose receiver type is not written down; overloads match by name (1 file, +24 −8)
- `18770c9` Claims: changes up to 3 lines apart go to git's merge (3 files, +8 −5)
- `02c26d5` Team: a sync asked for during another one fetches again afterwards (2 files, +29 −1)
- `8f0827e` Calls: side-effect imports and Python submodule imports make a module visible (2 files, +6 −1)
- `65dc472` Calls: a method name another type in the same file defines is ambiguous too (2 files, +32 −1)
- `69379ca` Docs: E5, the signature rule on cases built from real functions (1 file, +74)
- `218ca32` Docs: E5 numbers after the same-file ambiguity fix; raw results (2 files, +290 −8)
- `370ea41` Docs: E1 replays the app's own edit-time check (2 files, +65 −7)
- `bff0c8b` Docs: E4 consecutive pairs with the app's own check; raw results (2 files, +52 −10)
- `9ed34e2` Site and user guide: signature check numbers (E5) (2 files, +7 −1)
- `dbe8004` Docs: E4 merges rerun with the current signature rule and the app's own check (2 files, +520 −696)

## v0.12.0

2026-12-14 · [#16](https://github.com/regx64/synapse/pull/16) UI: black and white, with per-agent color and icon · 3 commits, 27 files, +472 −63 · tests: 126 · core patches: 5

- `1a180a1` UI: black and white (8 files, +75 −33)
- `cb88912` Agents get the color and icon the person picks (23 files, +276 −35)
- `1e865f3` Landscape: what Interlock and Amoeba claim, what holds up, what to take (1 file, +126)

## v0.11.0

2026-12-14 · [#15](https://github.com/regx64/synapse/pull/15) Stop edits that break calls; experiment E4 on large repositories · 4 commits, 11 files, +1,729 −44 · tests: 124 · core patches: 5

- `7e15576` Claims: stop edits that break another agent's calls or signatures (6 files, +266 −28)
- `80c8910` Replay: report progress every 25 pairs (1 file, +2)
- `007551b` Signature check: fewer false alarms on large codebases (5 files, +207 −33)
- `0ac10ff` Experiment E4: large repositories and real parallel branches (3 files, +1,271)

## v0.10.0

2026-12-14 · [#14](https://github.com/regx64/synapse/pull/14) Claims decided by git's merge; stay-running mode · 3 commits, 11 files, +438 −37 · tests: 119 · core patches: 5

- `2fe9f49` Claims: let git's three-way merge decide when lines touch (6 files, +194 −31)
- `c08ff26` Stay running: keep the app alive after its last window closes (7 files, +238 −6)
- `027ac0f` Claims: compare line endings as git stores them (2 files, +6)

## v0.9.0

2026-12-14 · [#13](https://github.com/regx64/synapse/pull/13) Stop colliding edits (measured on real commits and real agents); tested together before merge · 11 commits, 34 files, +2,223 −36 · tests: 117 · core patches: 4

- `1e3f602` Experiment E1: which rule should stop an edit, on 3,405 real commit pairs (5 files, +918)
- `7a303b9` Edits that would collide are stopped before they happen (line claims) (8 files, +442 −7)
- `7365924` Agents' work is tested together before merge; waiting agents move onto merged work (15 files, +302 −21)
- `70e10ab` Experiment E2 harness: two real agents on overlapping tasks, with and without claims (1 file, +142)
- `8428756` E2: merge whichever agent has changes, then follow-up turns (1 file, +25 −26)
- `5077619` Agents in conflict no longer hold each other's merge back (4 files, +40 −5)
- `7eb11a6` E2: rest between runs and retry a run that hit the free quota (1 file, +12 −2)
- `e017242` Experiment E2 (preliminary): two real agents on overlapping tasks (2 files, +210)
- `f771280` Start faster: the core starts first, views draw the last state at once (9 files, +145 −19)
- `cc26170` Back to activating after startup: "*" measured no faster (1 file, +1 −1)
- `0e33328` Experiment E3: where start-up time goes (1 file, +31)

## v0.8.0

2026-12-14 · [#12](https://github.com/regx64/synapse/pull/12) Real agents fixes (Gemini preset, Synapse tools, paragraphs) and English for agents with translation · 6 commits, 31 files, +2,199 −97 · tests: 110 · core patches: 4

- `63d0eba` Gemini preset runs current Gemini CLI; agent text keeps its paragraphs across tool calls (4 files, +37 −5)
- `d26adfb` Agent card previews read as plain text (1 file, +4 −2)
- `efe5373` Synapse tools return JSON objects: Gemini CLI rejected the task and decision lists (2 files, +14 −5)
- `2720dc5` Agents get English, the person sees their own language (translation) (23 files, +2,094 −82)
- `e1f2e84` Translations show while a field has focus; translation documented (7 files, +50 −6)
- `0640e93` Known translations show at once; the person's own prompt titles the agent (2 files, +6 −3)

## v0.7.0

2026-12-14 · [#11](https://github.com/regx64/synapse/pull/11) Agents' turns named in Korean, plans not treated as finished, and the whole editor in Korean · 2 commits, 28 files, +2,784 −39 · tests: 104 · core patches: 4

- `e9c91fb` Name agents' turns in the person's language; plans are not finished work (18 files, +183 −28)
- `e37699c` Korean for the whole editor: language pack 1.148 and Synapse's own translations of the rest (10 files, +2,601 −11)

## v0.6.0

2026-12-14 · [#6](https://github.com/regx64/synapse/pull/6) New Synapse UI (three columns, Synapse Dark, Korean), ten collaboration features, launch-tested builds, smarter call matching, team adopt and roles · 27 commits, 106 files, +8,181 −1,309 · tests: 99 · core patches: 4

- `7dbc5fd` CI: move actions to versions that run on Node 24 (5 files, +18 −18)
- `f19c917` Resolve calls through imports in Go, Java and Rust, and method calls everywhere (4 files, +266 −18)
- `c6fef7a` Team mode: continue a teammate's agent's work, and editor/viewer roles (19 files, +307 −23)
- `19ffdb6` Launch every dev build and check it works as a product (6 files, +175 −3)
- `616b5d5` Fix the extension's typecheck: a takeover result may have no 'from' agent (1 file, +1 −1)
- `94d32f6` Refresh the upstream index before each patch (1 file, +4)
- `cf623df` Smoke test: check the app name through Electron; macOS titles omit it (1 file, +5 −1)
- `d64236f` Apply upstream patches with LF line endings on every OS (2 files, +9 −1)
- `70597e2` Smoke test: end the app's process tree on Windows; retry moving the build (2 files, +19 −1)
- `90760c6` Core: keep each agent's conversation for the agent-detail view (5 files, +258 −5)
- `c396975` New Synapse UI: agents, home tab and agent detail in three columns (46 files, +3,888 −1,087)
- `4c38f9c` Workbench side of the new UI, Korean built in, review panel restyled (28 files, +991 −166)
- `2a04fd1` Docs: the new three-column UI, its style guide, and where conversations are kept (7 files, +128 −17)
- `7401052` Unzip the language pack with Windows' tar (Expand-Archive failed on the runner) (1 file, +2 −4)
- `be76704` Call Windows' own tar.exe by path (Git Bash puts GNU tar first) (1 file, +3 −1)
- `77f293a` Transcript test: keep the worktree when removing the agent (Windows held it busy) (1 file, +2 −1)
- `5aa5b8e` Read the extension's own Korean bundle (built-in extensions get none from the editor) (2 files, +29 −2)
- `43d4670` Tell an agent about a conflict in one click; conflicts read in the person's language (13 files, +242 −8)
- `1a30e90` Agent keyboard shortcuts: Ctrl/Cmd+Alt+1…9, next/previous, guidance box, home (9 files, +161 −5)
- `1c79ef9` Checkpoints before every turn; rewind an agent to before any recent turn (10 files, +121 −8)
- `1450fd7` A cancel during a turn's checkpoint stops the turn before it reaches the agent (1 file, +12 −1)
- `67b4395` Tests in each agent's worktree after its turns; failures on the agent and, optionally, back to it (15 files, +271 −12)
- `00de53e` Plan first: the agent proposes a plan and waits for approval before changing code (11 files, +232 −14)
- `b88f827` Split a goal into tasks with an agent (13 files, +440 −3)
- `d329a39` Merge queue: agents' work merged one at a time, only when its tests pass (11 files, +341 −5)
- `c142f26` Reviewer agent: one agent reviews another's changes and leaves line comments (18 files, +302 −8)
- `23b397d` Agent column as a drawer in narrow windows (patch 0003) (4 files, +72 −14)

## v0.5.0

2026-11-24 · [#5](https://github.com/regx64/synapse/pull/5) Live diff with comments, overview board, team mode · 3 commits, 26 files, +1,573 −54 · tests: 78 · core patches: 2

- `057263a` Live diff of an agent's changes, with comments that follow the code (17 files, +704 −3)
- `9e516ef` Overview board: what needs the person, and every agent at a glance (12 files, +309 −3)
- `53ff7db` Team mode: teammates' agents through the git remote, part of conflict detection (18 files, +567 −55)

## v0.4.0

2026-11-24 · [#4](https://github.com/regx64/synapse/pull/4) Steer a working agent, and hand unfinished work to another agent · 3 commits, 18 files, +541 −17 · tests: 69 · core patches: 2

- `243a8aa` Steer a working agent, and hand unfinished work to another agent (18 files, +538 −17)
- `acd9710` Wait for the task to reach review in the takeover test (1 file, +3 −2)
- `ca1deeb` Compare moved files without line-ending differences in the takeover test (1 file, +4 −2)

## v0.3.0

2026-11-24 · [#3](https://github.com/regx64/synapse/pull/3) Remove built-in Copilot and telemetry, rename VS Code in the UI, follow agent terms, pin decisions to code, faster ownership · 6 commits, 54 files, +1,644 −608 · tests: 63 · core patches: 2

- `9bedafa` Remove the built-in GitHub Copilot (core patch 0002) (8 files, +160 −246)
- `539be6f` Rename VS Code to Synapse in the UI text of the built app (7 files, +252 −94)
- `f00ce93` Remove telemetry: Synapse collects nothing about its users (16 files, +134 −170)
- `62bb3f3` Follow the agent vendors' terms; trademark search not needed (11 files, +211 −67)
- `1464897` Pin decisions to code and flag them when that code changes (19 files, +648 −29)
- `d89aee9` Make ownership refresh and conflict checks fast on large worktrees (7 files, +269 −32)

## v0.2.0

2026-11-23 · [#2](https://github.com/regx64/synapse/pull/2) IDE dev builds on all three OSes; publisher patch; licenses in what ships · 11 commits, 29 files, +997 −49 · tests: all pass · core patches: 1

- `bff6dc3` Run each scheduled workflow at most once per branch at a time (3 files, +15)
- `5654d3a` Fix the Windows build: run git without a shell (3 files, +49 −6)
- `ffb7f08` Build Code - OSS outside the Synapse repository (8 files, +47 −22)
- `1b0bdd1` Leave quality out of product.json until auto-update is set up (2 files, +9 −4)
- `125c333` Find signtool for Windows packaging (1 file, +19 −3)
- `0cd732b` Record the first successful 3-OS development builds in the status (1 file, +3 −3)
- `1a09d05` Add core patch 0001: publisher and copyright from product.json (9 files, +113 −9)
- `0d37db7` Ship third-party notices, check licenses in the built app, audit branding (16 files, +724 −5)
- `83988fb` Give the IDE build a GitHub token for upstream's binary downloads (2 files, +8)
- `e2b86e6` Find the app folder inside a macOS bundle in the license check (2 files, +13 −5)
- `1de9bff` Record that the built app was missing the Copilot CLI license (2 files, +6 −1)

## v0.1.0

2026-11-23 · [#1](https://github.com/regx64/synapse/pull/1) Synapse: core, CLI, built-in extension and fork build, phases 1–4 · 12 commits, 216 files, +14,019 −0 · tests: 38 · core patches: 0

- `263862f` Add synapse-core, protocol, client, CLI and mock ACP agent (45 files, +5,263)
- `8044e5a` Add the built-in VS Code extension (synapse-collab) (16 files, +1,861 −15)
- `29eecc4` Add fork build scripts, CI, demo, ACP compat check and docs (28 files, +1,238 −7)
- `42caac7` Add an extension smoke test that runs in VS Code 1.147.0 (9 files, +575 −3)
- `f29e923` Add phase 3: permission model, task graph, handoffs, decision log (32 files, +2,867 −40)
- `3081a5f` Add phase 4: release and update scaffolding, onboarding, examples, community files (37 files, +1,339 −24)
- `4b9af3d` Fix ownership markers and policy checks for non-canonical paths (4 files, +41 −15)
- `fd0fd29` Resolve imports when matching callers of a changed function (7 files, +240 −13)
- `5b4f63b` Explain blocked merges in the review panel; add a Korean README (5 files, +237 −65)
- `30b3a2b` Add the Synapse icon and replace every upstream icon (97 files, +557 −8)
- `71c3d29` Switch the Synapse icon to the hub design on black (89 files, +72 −81)
