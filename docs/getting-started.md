# Getting started

Synapse runs several AI coding agents in one repository and keeps them from
breaking each other's work. Three steps get two agents working and their
work merged.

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
has the same features in the editor; it opens a walkthrough the first time.

## 2. Set up your repository

In any git repository with a branch checked out:

```bash
synapse init
```

It finds how the repository runs its tests (package.json, Cargo.toml, go.mod,
pyproject.toml, Gradle, Maven, a Makefile `test` target…), shows the
commands, and asks before writing them to your own `.synapse/config.json`
(not committed). They run on your computer, after an agent's turn and when
you review. `--test "<command>"` picks the command yourself; `--shared`
writes `synapse.config.json` for the whole team to commit.

```bash
synapse doctor
```

It checks git, the config, the sandbox, and each agent's command and API
key, says how to fix what is missing, and ends with the agents you can add
now.

No repository at hand? Copy [examples/shop-js](../examples/shop-js).

## 3. Run two agents and merge their work

Add two agents (any that `doctor` listed as ready) and give each a job:

```bash
synapse agent add claude --start
```

```bash
synapse agent add codex --start
```

```bash
synapse agent prompt claude --wait "Add input validation to the signup form"
```

```bash
synapse agent prompt codex --wait "Show a friendly message when signup fails"
```

Each agent works in its own git worktree (`.synapse/worktrees/<id>`) on its
own branch (`synapse/<id>`). While they work, `synapse status` shows their
state, what they ask permission for, and **conflicts**: the same function
edited by both, a signature one agent changed while the other calls it the
old way, or changes that will not merge.

When both are done, review and merge in one pass:

```bash
synapse review
```

```bash
synapse merge <review-id> --reset-agents
```

The review merges every agent's work in a scratch worktree, runs your test
command there and shows one diff (`synapse review diff <review-id>`).
Merging is refused while tests fail or conflicts remain.

## Which agents, with which keys

- **Claude** (`claude`) needs `ANTHROPIC_API_KEY` from the Claude Console, or
  Amazon Bedrock / Google Vertex AI credentials. Anthropic's terms do not
  allow tools built on its Agent SDK to use a Claude subscription login.
- **Your own Claude CLI** (`claude-cli`) without a key: `synapse agent add
  claude-cli`, then `synapse agent terminal claude-cli` runs your `claude` in
  that terminal with its own sign-in, while Synapse follows its edits.
- **Codex** (`codex`) needs `OPENAI_API_KEY` (or `CODEX_API_KEY`); not a
  ChatGPT sign-in, which OpenAI's terms do not cover for third-party apps.
  It gets a Codex home of its own, so your `~/.codex` is left alone.
- **Two of the same kind** work too: `synapse agent add claude --id claude-2 --start`.
- **No key at all:** `synapse agent add mock --start` adds a scripted agent,
  and `npm run demo` (in the Synapse repo) plays a full scenario.

Why each one works this way: [agent terms](agent-terms.md).

## Next

- Split a goal into tasks with dependencies, so finished work is handed to
  the next agent: [tasks](user-guide.md#tasks).
- A repository with its own `synapse.config.json` runs its commands only
  once you trust them (`synapse trust`, or **Synapse: Trust This
  Repository's Commands** in the editor); `synapse init` tells you when.
- Every command: `synapse help all`. The [user guide](user-guide.md) covers
  permissions, messages between agents and the decision log.
