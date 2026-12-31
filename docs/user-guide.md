# User guide

Everything here works in the Synapse IDE and from the `synapse` CLI; both
call the same core.

## The screen

Synapse puts the agents first, in three columns:

- **Left: agents.** Each agent with its color, status (working, needs you,
  ready for review, error, idle), task and plan progress. **Files** switches
  to the file explorer; the Agents button in its title switches back.
  Teammates' agents are listed below yours in team mode. In a narrow side
  bar the list becomes a column of dots.
- **Middle: the home tab**, pinned as the first editor tab: what needs you,
  every agent as a card, tasks, team and a Get started list; then **Tasks**,
  **Decisions**, **Messages** and **Audit** in full. Files open as tabs next
  to it. *Synapse: Open Home* brings it back.
- **Right: the selected agent.** Its conversation (your prompts and guidance,
  what it said, the tools it used, approvals it waits for), its plan and
  its changes, and a box for guidance: **After this turn** or **Now**
  (Ctrl/Cmd+Enter sends). The conversation is kept in
  `.synapse/transcripts/`, redacted and capped at 400 entries per agent.
- **Title bar:** how many agents are working, need you, are ready for review
  or are in conflict. Click it for the home tab.

The activity bar, status bar, layout controls and minimap are hidden by
default; turn them back on in Settings (`workbench.activityBar.location`,
`workbench.statusBar.visible`…). Below 1280 pixels the agent column hides
itself and comes back when the window is wider; opened in a narrow window,
it shows as a drawer over the editor area until the window is wide again or
you close it (`synapse.autoHideAgentColumn` turns both off). The theme is **Synapse Dark**; the
workbench uses Pretendard and editors JetBrains Mono (both ship with
Synapse; `synapse.workbenchFont` turns the workbench font off). Synapse
follows the editor's language: English or Korean (Korean is built in, the
whole editor included). When the window is in the background, approvals, agent errors
and finished work become desktop notifications (`synapse.notifications.*`).

## Overview

The home tab opens on **Overview**: first **Needs you**, only the things that
wait for you or can cause damage, most urgent first, each with its action
right there:

| Alert | Action |
| --- | --- |
| an agent asks permission | the agent's own options (allow, reject…) |
| a conflict between agents (errors first) | open the file |
| an agent stopped with an error | restart, or hand its work to another agent |
| a message held for you | release or reject |
| a proposed decision | accept or reject |
| a pinned decision whose code changed | still holds |
| a task ready for review | review & merge, or mark done |
| risky commands an agent ran without asking (last day) | open the audit |

Below it, every agent at a glance: status, task, plan progress, files,
comments and waiting guidance. `synapse alerts` prints the same list.

## Agents and worktrees

An agent is any program that speaks the [Agent Client Protocol](https://agentclientprotocol.com)
on stdio, or your own Claude CLI. Presets: `claude`, `claude-cli`, `codex`,
`gemini` (outside the MVP), `mock`.

- **Claude** needs `ANTHROPIC_API_KEY` (or Bedrock / Vertex AI credentials).
- **Claude (CLI)** (`claude-cli`) runs your own Claude CLI (`claude` on
  `PATH`), so your `~/.claude` settings, skills, plugins and MCP servers come
  with it. Synapse adds hooks to it: each tool use goes through the agent's
  permission policy and approval cards, edits outside its worktree are
  refused, and what it changes updates ownership right away. It runs in one of
  two places, with one conversation (the CLI's session, resumed on each
  switch):
  - **The chat panel** (default): Synapse runs the CLI itself, so it needs an
    API key, as for the Claude preset.
  - **A terminal**: *Open in terminal* in the agent's menu (or
    `synapse agent terminal <id>`) runs the CLI in an editor terminal, where
    you talk to it directly. It uses whatever sign-in the CLI has; Synapse
    gives it no credentials there. Prompts
    Synapse sends (a task, a handoff) are typed into the terminal; guidance
    reaches it when its turn ends, or at its next tool use for "now".
    Closing the terminal brings the agent back to the chat panel, stopped.
    In a terminal of `synapse agent terminal`, Synapse cannot type for you:
    its prompts wait and reach the CLI at the end of your next turn there.
- **Codex** needs `CODEX_API_KEY` or `OPENAI_API_KEY`, and runs with a Codex
  home of its own under `~/.synapse/agents`.
- **Gemini** runs your own Gemini CLI (`gemini --acp`). Google is replacing
  Gemini CLI with Antigravity CLI: since 2026-06-18 it no longer serves free
  and Google AI Pro / Ultra sign-ins, and it stays available with a paid
  Gemini API key or Gemini Enterprise. Users in the EEA, Switzerland and the
  UK need a paid key in any case, and Google may use free-tier prompts to
  improve its products, with people reviewing them.

Why: [agent-terms.md](agent-terms.md). A custom agent:

```bash
synapse agent add --command my-agent --arg --acp --id mine --start
```

Each agent works in `.synapse/worktrees/<id>` on `synapse/<id>`. Your own
checkout is never written by agents. `synapse agent reset <id>` throws an
agent's changes away; `synapse agent remove <id>` deletes its worktree and
branch.


### Colors and icons

Agents are told apart in greys by default. To give one a color or an
icon, open its menu (⋯ in the agent panel) and choose **Color and
icon…**: pick a color (or type any `#rrggbb`) and a mark (dot, circle,
square, triangle, diamond, hexagon, star, bolt, heart, leaf, moon, flag).
The mark shows wherever the agent's dot did. **Default** puts the grey
back. Over the API: `agents.setAppearance`.

### Who pays, and what it cost

Under an agent's name: whose account its turns are billed to, and what the
last turn and the session cost. The account comes from the credentials the
agent will find when it starts: an API key (named, with whether it is set
for this agent only or in Synapse's own environment, never its value), a
cloud provider (Amazon Bedrock, Google Vertex AI), or else the agent's own
sign-in. Cost and tokens are what the agent reports over ACP (a session's
cumulative cost in `usage_update`, a turn's tokens in its response); an
agent that reports neither shows the account only. Synapse never handles
credentials or pays for turns. In the state: `payer`, `usage`, and
`turn.usage` on each agent.

## Ownership and conflicts

Synapse parses changed files with tree-sitter (TypeScript, JavaScript,
Python, Go, Rust, Java) and records which functions, methods and classes each
agent changed. In the editor, code another agent is changing is tinted in
that agent's color.

| Conflict | Meaning |
| --- | --- |
| same-symbol | two agents change the same function, method or class |
| signature-change | one agent changes or removes a function; another agent's new code calls it in a way the new signature does not accept |
| text-conflict | the changes will not merge as text |
| same-file | different parts of one file (information only) |
| decision | an agent changes code that an accepted decision is pinned to (warning; see [pinning decisions](#pinning-decisions-to-code)) |
| combined-tests | two agents' work passes the tests separately but fails them together |

**Tested together.** With a `testCommand`, after an agent's turn (and its own
tests passing), Synapse merges its work with each other agent's current work
in a scratch worktree (`.synapse/combined`) and runs the tests there. Work
that merges cleanly as text and still breaks (a changed signature and a new
caller, a renamed key) shows as a `combined-tests` conflict while the agents
can still fix it. `"testsCombined": false` turns it off.

### Overlapping edits

Conflicts above are found after the fact. Edits that would collide are also
stopped before they happen: when an agent goes to change lines that another
agent has already changed (lines that overlap or touch, in the version both
started from) and git could not merge the two changes, Synapse refuses the
edit and tells the agent why, who holds
the lines, that its own task has not changed (by name), and to do the rest
of it first, or to end its turn and wait if nothing else is left. The
message is shown as Synapse's in the agent's conversation, not as yours.
Other parts of the same file stay free. If the agent comes back to the same
lines, you decide (an approval card says whose lines it would overlap); if
you say no, the agent is told why. While it waits, its task stays in
progress rather than going to review. When the other agent's work is
merged, reset or discarded, the waiting agent is moved onto the latest base
(its own work kept), told the lines are free and to read the file again,
and given its own task again to finish. Agents that wait for each other's
lines are reported.

Whenever Synapse interrupts a turn (a refusal, or a read notice below), the
follow-up repeats what the agent was asked in that turn: an agent can lose
a turn it had not answered yet, and Gemini CLI does.

Lines, not files or functions, because that is what git cannot merge; and
when lines only touch, git's own three-way merge of the file has the last
word (the same change on both sides, or a line added next to a changed
one, goes through). A file another agent moved is followed as git does: an
edit to it is merged where they moved it, and deleting it (or moving it
elsewhere) is a conflict. On 3,405 pairs of real commits this stopped all
485 collisions and nothing else, where lines alone stopped 26 needlessly, a
file lock 772, and functions alone missed 386
([experiment E1](experiments.md)).

Code can merge cleanly and still break, so calls are checked too. When one
agent has changed a function's signature (or removed it), an edit by another
agent that adds a call which no longer fits is stopped, and the agent is told
the new signature; a call that fits the new signature goes through. The other
way round, an edit that changes the signature of a function another agent's
new code calls is stopped, and the agent is told where those calls are and to
keep the old calls working (a new parameter with a default) or leave the
signature for now. These are the same cases as the signature-change conflict
above, caught before the code is written. A call through an object counts
when the object's type is written in the code (a parameter or variable
declared with it, `new Cls()`, a cast), or when no other type has a method
of that name; otherwise it could be any of them and is left to the tests.
On cases built from 280 real functions this caught all 430 calls that no
longer fit and stopped none of 759 that did ([experiment E5](experiments.md#e5-does-the-signature-rule-catch-real-breaks-and-only-those)).

Before it comes to a refusal: when an agent reads a file that defines or
calls a function another agent is changing the signature of (or removing),
Synapse tells it the new signature right then, in the turn it is working in,
so the calls it writes next fit. Each change is told to each agent once, and
reads close together are told in one message.

`"claims"` in `synapse.config.json`: `"refuse"` (default), `"ask"` (you
always decide), or `"off"` (edits go through; conflicts are still
reported). Edits are checked when the agent asks permission for them or
writes through Synapse; an agent that edits files on its own without asking
is caught by the conflict checks above.

## Tasks

Tasks have a title, a description, an agent, dependencies, a scope (globs)
and an auto-start flag.

- A task is **blocked** until every dependency is **done**.
- Starting a task sends the agent a prompt with the task, its scope, the
  accepted decisions and any handoffs from its dependencies.
- When the agent's turn ends, the task goes to **review**. Files changed
  outside the scope are listed.
- You mark it **done** (or failed, or back to todo). Done hands off to the
  agents of dependent tasks and auto-starts the ones that can start.

```bash
synapse tasks
```

```bash
synapse task done t-1
```

## Live changes and comments

**Live diff** on an agent's card (or the agent menu) opens its changes
against its base as they happen, refreshed with every snapshot. Click a line
number to comment on it:

- **Tell the agent**: the comment, with the code it is about, goes to the
  agent as guidance after its current turn (at once if it is idle);
- **Make a task**: a task for that agent, with the comment and the code;
- **Keep as note**: stays on the diff for you.

Comments follow their code as the agent keeps editing; when the code they
quote is gone, they are marked *code changed*. Resolve a comment when it is
done.

```bash
synapse diff claude src/pricing.ts
```

```bash
synapse comment add claude src/pricing.ts:12-14 "Clamp to zero" --tell
```

```bash
synapse comments --agent claude
```

## Steering and handing off

**Guidance while an agent works.** Type in an agent's card while it is busy
and choose **After this turn** (it finishes, then continues with your
guidance) or **Interrupt now** (the turn stops and continues with it at
once). Either way it continues the same work: its task stays in progress, and
nothing it already did is undone. The card shows guidance that is waiting and
how many times a turn was steered.

```bash
synapse agent steer claude "Keep the public API unchanged"
```

```bash
synapse agent steer claude "Stop: use integer cents" --now
```

**Handing work to another agent.** When an agent is stuck, out of credit, or
simply the wrong one for the job, **Hand off…** moves its unfinished work to
another agent: the first agent is stopped where it is, its changes (committed
or not) move into the other agent's worktree, its task is reassigned, and the
new agent is told what was done (files, the old plan, the last message, and
your note) and continues from there. The agent taking over must be running,
idle and without changes of its own. The moved work is also kept at
`refs/synapse/takeovers/…`.

```bash
synapse takeover claude codex --note "The tests in cart.test.ts still fail"
```

When a turn ends on a usage, quota or rate limit (the agent's error, its
stderr or the end of its message says so: "quota exceeded", "429", "usage
limit reached"...), Home shows **<agent> hit a usage limit** with the line
that said so and how long ago its work was last saved, and **Hand off…** as
the first action. The alert goes away with the agent's next turn.

## Messages between agents

Messages are structured: kind (handoff, question, answer, note, blocker),
subject, body, files and symbols. They reach an agent with its next prompt,
inside a block that says it is information, not instructions. Agents send
messages with the Synapse MCP tools (`synapse_send_message`), and you can too:

```bash
synapse message send codex "Prices are in cents" --body "Use integer cents everywhere"
```

**Held messages.** A message from an agent is held for you when it reads like
instructions ("ignore previous instructions", "you must run…"), contains a
dangerous command, or contains something that looks like a secret.

```bash
synapse messages
```

```bash
synapse message release <id>
```

## Decision log

Shared project memory. You add decisions (accepted right away); agents propose
them (`synapse_propose_decision`) and you accept or reject. Accepted decisions
go into every task prompt, and the whole log is written as Markdown to
`decisionLogPath`, so it can live in the repository.

```bash
synapse decision add Errors --decision "API errors use RFC 9457 problem details"
```

```bash
synapse decision accept D-3
```

### Pinning decisions to code

A decision can say which code it is about: a file, or a function, method or
class in it. Synapse fingerprints that code on the base branch (ignoring
whitespace) and then watches it:

- **An agent changes pinned code** in its worktree: a `decision` warning
  shows on the home tab, in the Problems panel and in the combined review, before
  anything merges. It does not block the merge.
- **The pinned code changes on the base branch** (a merge, or your own
  commits): the decision is marked *code changed* (or *gone from base*) on the
  Decisions tab and in the Markdown log, until you confirm it still holds
  (**Still holds**, `synapse decision repin`) or supersede it.

Agents see where each accepted decision applies in their task prompts, and
can pin the decisions they propose (`pins` in `synapse_propose_decision`).

In the editor, right-click a function and choose **Pin a Decision Here**. From
the CLI:

```bash
synapse decision pin D-3 src/api/errors.ts#problemDetails
```

```bash
synapse decision add Money --decision "Amounts are integer cents" --pin src/money.ts,src/cart.ts#Cart
```

```bash
synapse decision repin D-3
```

## Permissions

Each agent has a policy; the config sets the default for all.

A repository's own config (`synapse.config.json`, or a `.synapse/config.json`
it commits) can only make the default **stricter**: more protected files and
denied commands, fewer writable paths and allowed commands, "ask" or "deny"
instead of "allow". Anything wider (an extra allowed command, `network:
"allow"`) is not applied, and Synapse says so when it starts: a repository you
clone must not be able to give its agents more than you would. Wider settings
go in your own `.synapse/config.json` (not committed), or set
`"trustRepoPolicy": true` there to accept the repository's policy as it is.

The same goes for the commands a repository's config names: `testCommand`,
`setupCommand` and preset `command`/`args`. Synapse would run them on your
computer, so it runs them only once you trust them (**Synapse: Trust This
Repository's Commands**, or `synapse trust`, which shows them first). Trust
covers those exact commands: if the repository changes any of them, Synapse
asks again. A `decisionLogPath` outside the repository is not written; the log
goes to `.synapse/decisions.md` instead.

Agent CLIs read their own settings from their working folder:
`.claude/settings.json`, `.claude/settings.local.json` and `.mcp.json`
(Claude and Claude CLI), `.codex/config.toml` (Codex), `.gemini/settings.json` (Gemini).
Those can run commands (hooks, MCP servers) and let tools through without
Synapse asking (permission rules), so a repository's copies count as its
commands and are listed with them for trust. Until you trust them, a Claude
or Claude CLI agent runs without the repository's settings (and without its `CLAUDE.md`),
and Codex and Gemini agents do not start, since Synapse cannot turn those
files off for them. Synapse compares the files in each agent's worktree with
the trusted versions at every start, so a version an agent wrote itself does
not count; agents also cannot read or write them through Synapse (they are
protected by default).

```json
{
  "policy": {
    "writable": ["**"],
    "protected": [".env", "**/.env.*", "**/*.pem", "**/secrets/**"],
    "edits": "allow",
    "commands": {
      "allow": ["npm test*", "git status*", "git diff*"],
      "deny": ["git push*", "sudo *", "* | sh"]
    },
    "network": "ask",
    "otherwise": "ask"
  }
}
```

- By default only read-only commands (`git status`, `git diff`, `git log`,
  `git show`, `ls`, `pwd`) run without asking. Tests and builds ask: they run
  code the agent itself can write (a test file, a build script), so allowing
  them allows anything. Add them to `allow`, as above, if you accept that.
- `edits` is `"allow"` or `"ask"`. With `"ask"`, every edit that goes through
  Synapse waits for you: the ones an agent asks permission for, and the files it
  writes without asking. *Always allow* on an edit holds until the agent starts
  again or its policy is set. In a repository's own config, `"deny"` counts as
  `"ask"`.
- Protected files can never be read or written through Synapse.
- A command runs without asking only when **every part** of it (split on
  `&&`, `||`, `;`, `|`, `&`) matches an allow pattern; any part matching a
  deny pattern refuses it. Command and process substitutions (`$(…)`,
  backticks, `<(…)`) and output written to a file (`> file`, `>> file`,
  `--output=file`, `-o file`) always ask; `2>&1` and `> /dev/null` do not
  count.
- Protected files are looked for in every word of a command: quotes removed,
  option values (`--file=.env`), git object paths (`HEAD:.env`), and links
  inside the worktree followed. Words the shell expands later (`*`, `$VAR`,
  `~`, `{a,b}`) and paths outside the agent's worktree cannot be checked, so
  such a command asks.
- Network commands (curl, wget, git push/fetch, npm publish…) follow `network`.
- Everything else follows `otherwise`; "ask" puts an approval card on the home tab and in the agent's conversation.

Per agent: `synapse policy codex --set '{"network":"deny"}'`, or in the IDE,
*Synapse: Edit Agent Permission Policy* opens the policy as JSON; saving
applies it. Test a rule: `synapse policy codex --try "npm test && git push"`.

**Audit.** Every policy decision, every decision you make, and every command
an agent reports running without asking is logged (`synapse audit`). Risky
commands run without asking raise a warning.

Policies govern what goes through Synapse. What agents do with their own
tools is confined by the OS sandbox where there is one:

```json
{ "sandbox": "auto" }
```

`"auto"` (default) confines each agent with bubblewrap on Linux (`apt install
bubblewrap`; on Ubuntu 24.04 and later AppArmor must allow it) or Seatbelt on
macOS, and warns once when the machine has neither; `"on"` refuses to start
an agent without it; `"off"` turns it off (only from your own
`.synapse/config.json`). Confined, an agent writes only to its worktree and
the few folders its CLI needs, and cannot read `~/.synapse`. To let agents
write somewhere else, list it in your own config: `"sandboxWritable":
["/path"]`. What exactly is allowed: [SECURITY.md](../SECURITY.md).

## Combined review

`synapse review` (or *Review & merge* on the home tab) merges every agent's work
into `.synapse/review/<id>`, runs `setupCommand` and `testCommand` there, and
shows files, owners, conflicts and test output. Merging fast-forwards your
branch; it requires a clean checkout, an unmoved base, passing tests and no
open conflicts (or `--force`). A repository's `testCommand` that you have not
trusted yet does not run, and the merge then needs `--force` too: untested
work is not merged unasked.

The merge commits in a review are Synapse's own: your commit hooks do not run
on them and they are not signed. An agent that kept working after the review
was prepared is not reset when you merge, so its newer work stays.

## Team mode

Several people, each with their own Synapse and agents, on one repository.
There is no Synapse server: your existing git remote carries it. Turn it on in
`synapse.config.json` (or `.synapse/config.json` for just you):

```json
{ "team": { "enabled": true, "name": "alice", "remote": "origin", "intervalSec": 60 } }
```

Every minute, and shortly after your agents change something, Synapse pushes
your agents' work in progress (their snapshot commits) and a small summary to
`refs/synapse/team/<name>/` on the remote, and fetches your teammates'. Their
agents then take part in conflict detection: if Bob's agent calls a function
your agent is changing, you both see the signature-change warning before
anyone merges. The **Team** section of the Overview shows teammates' agents,
read-only.

```bash
synapse team sync
```

```bash
synapse team leave
```

`leave` removes everything you published. Team mode pushes unfinished code to
the remote, like pushing a branch, so it is off by default; anyone who can
read the remote can read it. `name` defaults to your git `user.name`.

**Continuing a teammate's work.** When a teammate is away and their agent
stopped halfway, **Continue with…** on its card (or `synapse team adopt
@alice/claude codex`) moves its latest published work into one of your idle
agents, creates a task from theirs and briefs your agent. Your teammate sees
an alert at their next sync ("bob continued Claude's work"), with **Reset my
agent** so the two of you don't keep working on the same changes, or
**Dismiss**.

**Roles.** In the shared `synapse.config.json`, `"members": { "carol":
"viewer" }` makes Carol a viewer: her Synapse fetches and shows everyone's
agents but publishes nothing and cannot continue others' work. Everyone else
is an editor. Roles coordinate people; they are not access control, which is
whatever your git remote allows.

## Privacy

Synapse collects no telemetry and sends nothing about you. Crash reports of
the core stay in `~/.synapse-ide/crash-reports/`. Details:
[privacy and data flow](privacy-and-data-flow.md).

## Agents work in English

When the editor is in another language (Korean, for example), Synapse talks
to agents in English: English costs agents fewer tokens than most other
languages, and it is the language they work best in. You keep working in
your own language:

- What you write to agents (messages and guidance, tasks, plan feedback and
  edits, goals, comments on lines, decisions, messages) is translated to
  English first. A dialog shows the English; change it if needed, then
  **Send in English**, or **Send as I wrote it**.
- What agents write (their conversation, plans, proposed tasks, review
  comments, messages, task titles) shows in your language. **Show original**
  switches to the agent's own words. Your own messages show as you wrote
  them.

The built-in translator runs on your computer (a 1.8 GB model, downloaded
once when you first need it; no key, works offline). For better
translations, set `synapse.translation.engine` to `gemini` and run
**Synapse: Set Gemini API Key for Translation**; the text is then sent to
Google. A free key from Google AI Studio works, but Google may use free-tier
text to improve its products, with people reviewing it, and users in the EEA,
Switzerland and the UK need a paid key. Turn either direction off
with `synapse.translation.agentsInEnglish` and
`synapse.translation.showTranslated`.

## Staying running in the background

Starting the editor takes a few seconds. To skip that, turn on **Stay
running** (`window.stayRunning` in Settings): closing the last window then
hides it instead of quitting, and opening Synapse again shows the same
window at once (about 0.4 s in [experiment E3](experiments.md), against
about 3 s for a start). Agents keep working while the window is closed, and
desktop notifications still come. The app uses as much memory while closed
as while open. To stop it, quit the app (File > Exit, or Quit on macOS).

## Keyboard

| Keys (Windows/Linux · macOS) | Does |
| --- | --- |
| Ctrl+Alt+1…9 · ⌘⌥1…9 | select agent 1…9 and show its detail |
| Ctrl+Alt+] / [ · ⌘⌥] / [ | next / previous agent |
| Ctrl+Alt+G · ⌘⌥G | type guidance to the selected agent |
| Ctrl+Alt+H · ⌘⌥H | open the home tab |
| Ctrl/Cmd+Enter (in the guidance box) | send |
