# Security policy

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's private vulnerability
reporting for this repository (Security tab → "Report a vulnerability").
We aim to acknowledge reports within 3 working days.

Especially relevant:

- an agent escaping its worktree or policy through Synapse (ACP file access,
  permission requests, the Synapse MCP server);
- one agent's output reaching another agent or the person as instructions
  (prompt injection through messages, handoffs, decisions);
- secrets leaking into logs, crash reports or `.synapse/`;
- the local core API being reachable by other users or without the token.

## What Synapse protects, and what it does not

Synapse confines what agents do **through Synapse**: file access over ACP is
limited to the agent's worktree and its policy, permission requests are
decided by policy or by you, and agent-to-agent messages are screened and
delivered as data.

**OS sandbox.** On Linux (bubblewrap) and macOS (Seatbelt), Synapse starts
each agent confined by the OS (`"sandbox"` in the config: `"auto"` by
default, `"on"`, `"off"`). The agent's own tools can then write only to its
worktree, its own part of `.git` (objects, its worktree folder, its branch),
its Synapse home, temp folders, `~/.npm`, `~/.cache`, and the agent CLIs'
state (`~/.claude`, `~/.claude.json`, `~/.gemini`, `~/.codex`), not to their
settings, hooks, commands, skills or plugins. It cannot read `~/.synapse`,
where the core's full-access token and the other agents' connection files
are, except its own home there. It can still read the rest of what your
user can, and it keeps the network: the sandbox stops writes, not reads or
exfiltration. A repository's own config can turn the sandbox on but not
off.

What the sandbox does not cover:

- **Code an agent wrote, once something else runs it.** Synapse runs your
  `testCommand` and `setupCommand` on agents' work outside the sandbox, and so
  do you when you try the work. A git repository an agent makes inside its
  worktree counts too: git reads that repository's settings, which can name a
  program to run. The same goes for what it puts in `~/.npm` and `~/.cache`.
- **On Linux, settings files that do not exist yet.** An agent can create
  `~/.claude/settings.json` if you have none; files and folders that exist
  when it starts are protected. macOS protects both.
- **No bubblewrap on Linux, and Windows.** Agents run unconfined (a warning
  says so; `"on"` refuses to start them): their own tools can then write
  anything your user can, and Synapse can only log and warn.

Run agents you do not trust in a container or VM.

The core API listens on a local socket (mode 0600 on Unix; a named pipe on
Windows) and requires the token in the core's discovery file
(`~/.synapse/run/<id>.json`, mode 0600).
Agents' MCP servers get a separate per-agent token that opens only the
restricted agent API.

## Supported versions

Only the latest release receives fixes during the beta.
