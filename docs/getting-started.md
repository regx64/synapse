# Getting started

Synapse runs several AI coding agents in one repository and keeps them from
breaking each other's work. This page gets two agents working in about ten
minutes.

## 1. Install

During the beta, build from source (Node.js 22+, git 2.38+):

```bash
git clone https://github.com/regx64/synapse && cd synapse
```

```bash
npm ci && npm run build
```

```bash
npm link -w packages/cli
```

That puts `synapse` on your PATH. The Synapse IDE build (`node build/build.mjs`)
includes the same features in the editor (agents, home tab, agent detail); the IDE opens a
walkthrough the first time.

## 2. Prepare a repository

Any git repository with a branch checked out works. In it, run:

```bash
synapse init
```

It finds how the repository runs its tests (package.json, Cargo.toml, go.mod,
pyproject.toml, Gradle, Maven, a Makefile `test` target…), shows the test
and setup commands it found, and asks before it writes them to your own
`.synapse/config.json` (not committed). Those commands run on your computer:
after an agent's turn and when you review its work. Pick the command
yourself with `--test "<command>"`; write `synapse.config.json` for the
whole team to commit with `--shared`.

A repository that already has a `synapse.config.json` keeps its own
commands, and Synapse runs them only once you trust them: **Synapse: Trust
This Repository's Commands** in the editor, or `synapse trust`. If they
change, it asks again. `synapse init` tells you when that is needed.

Then check what each agent needs:

```bash
synapse doctor
```

It checks git, the config, the sandbox, and each agent's command and API
key, says what to do about anything missing, and ends with the agents you
can add right away. Keys are checked in synapse-core's environment, which
is what agents get: if you set a key after the core started, `doctor` says
so (`synapse core stop`, then run your command again).

No repository at hand? Copy [examples/shop-js](../examples/shop-js).

## 3. Add two agents

```bash
synapse agent add claude --start
```

```bash
synapse agent add codex --start
```

Each agent gets its own git worktree (`.synapse/worktrees/<id>`) and branch
(`synapse/<id>`). They use your own credentials:

- **Claude** needs `ANTHROPIC_API_KEY` (from the Claude Console), or Amazon
  Bedrock / Google Vertex AI credentials. Anthropic's terms do not allow
  tools built on the Claude Agent SDK to use a Claude subscription login, so
  Synapse does not offer one.
- **Codex** needs `OPENAI_API_KEY` (or `CODEX_API_KEY`). OpenAI's terms do
  not say a third-party app may use a ChatGPT sign-in through Codex, so
  Synapse uses the API key only. Codex runs with a home of its own under
  `~/.synapse/agents`, so your own `~/.codex`, and a ChatGPT sign-in in it,
  are not used or changed.

See [agent terms](agent-terms.md) for why.

No API key, but the Claude CLI signed in? `synapse agent add claude-cli`,
then `synapse agent terminal claude-cli` runs your own `claude` in that
terminal with its own sign-in, while Synapse follows its edits.

No credentials at all? `synapse agent add mock --start` adds a scripted agent, and
`npm run demo` (in the Synapse repo) plays a full scenario.

## 4. Give them work

Directly:

```bash
synapse agent prompt claude --wait "Add input validation to the signup form"
```

Or as tasks with dependencies, so finished work is handed to the next agent:

```bash
synapse task add API endpoint --agent claude --scope "src/api/**"
```

```bash
synapse task add Client for the endpoint --agent codex --after t-1 --auto
```

```bash
synapse task start t-1
```

When Claude finishes, `t-1` waits for your review. `synapse task done t-1`
hands off to Codex (with the files and symbols Claude changed) and starts
`t-2` automatically.

## 5. Watch

```bash
synapse status
```

Shows each agent's state, pending approvals and **conflicts**: the same
symbol edited by both, a signature change one agent made while the other
calls the old signature, or changes that will not merge.

## 6. Review and merge in one pass

```bash
synapse review
```

```bash
synapse review diff <review-id>
```

```bash
synapse merge <review-id> --reset-agents
```

The review merges every agent's work in a scratch worktree, runs your
`testCommand` there, and merging is refused while tests fail or conflicts
remain.

Next: the [user guide](user-guide.md) covers permissions, messages and the
decision log.
