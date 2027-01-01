# synapse-core API

Version `0.1.0`. The TypeScript source of truth is
[`packages/protocol/src/api.ts`](../packages/protocol/src/api.ts); use
[`@synapse/client`](../packages/client/src/index.ts) rather than speaking the
wire protocol directly.

## Transport

- JSON-RPC 2.0, one JSON message per line.
- A Unix domain socket (`$TMPDIR/synapse-<uid>/synapse-<hash>.sock`, mode
  0600, in a folder of mode 0700), or a named pipe on Windows
  (`\\.\pipe\synapse-<hash>`).
- Discovery: `~/.synapse/run/<id>.json` (`discoveryPath(repoRoot)` in
  `@synapse/protocol`: the first 16 hex digits of the SHA-1 of the
  repository's real path; mode 0600, folder 0700) holds `pid`, `socket`,
  `token`, `version`, `startedAt`. Clients ignore a discovery file that is not
  the user's own and private, or that names anything but a socket the user
  owns (on Windows, a `synapse-` named pipe).
- The first call on a connection must be `session.hello` with that token.
  Anything else fails with code `-32001` (Unauthorized).

Error codes: `-32602` invalid params, `-32601` unknown method, `-32001`
unauthorized, `-32002` conflicts with current state (busy agent, stale review,
failing tests), `-32004` not found.

## Methods

| Method | Params | Result |
| --- | --- | --- |
| `session.hello` | `{ token, client? }` | `{ version, repoRoot, baseRef, pid }` |
| `state.get` | – | `CoreState`: agents, ownership, conflicts, approvals, reviews, seq |
| (in `CoreState`) `alerts` | – | `Alert[]`: only what needs the person (approvals, conflicts, agent errors, held messages, proposed and stale decisions, tasks in review, risky commands run unasked), most urgent first; derived, never stored |
| `events.subscribe` | `{ sinceSeq? }` | `{ seq, backlog }`; then `event` notifications |
| `events.unsubscribe` | – | `null` |
| `agents.presets` | – | `PresetInfo[]` |
| `agents.list` | – | `AgentState[]` |
| `agents.add` | `{ preset?, id?, name?, color?, command?, args?, env?, start? }` | `AgentState` (worktree created) |
| `agents.remove` | `{ id, keepWorktree? }` | `null` (worktree and branch deleted unless kept) |
| `agents.start` / `stop` / `restart` | `{ id }` | `AgentState` |
| `agents.prompt` | `{ id, text }` | `{ accepted: true }`; progress arrives as events |
| `agents.cancel` | `{ id }` | `null` |
| `agents.steer` | `{ id, text, mode?: "next" \| "now" }` | `AgentState`. Guidance for a working agent: after the turn, or interrupting it; the same work (and task) continues in a follow-up turn. An idle agent gets it as a prompt |
| `agents.diff` | `{ id, path? }` | `AgentDiff`: files and hunks against the agent's base, from a fresh snapshot |
| `comments.list` | `{ agentId? }` | `CodeComment[]` |
| `comments.add` | `{ agentId, path, line, endLine?, text, action?: "note" \| "guidance" \| "task" }` | `CodeComment`. "guidance" also gives it to the agent; "task" creates a task for it |
| `team.status` | – | `TeamState`: whether team mode is on, who you are, teammates and their agents |
| `team.sync` | – | `TeamState`. Publishes your agents to the git remote and fetches teammates'; their agents then take part in conflict detection |
| `team.leave` | – | `TeamState`. Removes everything you published |
| `team.adopt` | `{ from: "@person/agent", to, note? }` | `TakeoverResult`. One of your agents continues a teammate's agent's published work; the teammate is told through a claim. Editors only |
| `team.dismissClaim` | `{ id }` | `TeamState` |
| `comments.resolve` | `{ id, status? }` | `CodeComment` |
| `agents.takeover` | `{ from, to, taskId?, note? }` | `TakeoverResult`. `to` continues `from`'s unfinished work: `from` is stopped, its changes move into `to`'s worktree, the task is reassigned, `to` is briefed |
| `agents.reset` | `{ id, ref? }` | `AgentState` (worktree reset to the base, changes discarded) |
| `ownership.get` | `{ agentId? }` | `AgentOwnership[]` |
| `ownership.refresh` | `{ agentId? }` | `AgentOwnership[]` (also rechecks conflicts) |
| `ownership.forFile` | `{ path, content? }` | `FileMarker[]` for a file in the person's checkout or a worktree |
| `conflicts.list` | – | `Conflict[]` |
| `conflicts.check` | – | `Conflict[]` (recomputed now) |
| `approvals.list` | `{ all? }` | `Approval[]` |
| `approvals.resolve` | `{ id, optionId?, reject? }` | `Approval` |
| `review.prepare` | `{ agents?, runTests? }` | `Review` |
| `review.get` / `review.list` | `{ id }` / – | `Review` / `Review[]` |
| `review.diff` | `{ id, path? }` | `{ diff }` (unified diff, base → combined) |
| `review.fileContent` | `{ id, path, side: "base" \| "merged" }` | `{ content \| null }` |
| `review.merge` | `{ id, resetAgents?, force? }` | `Review` |
| `review.discard` | `{ id }` | `Review` |
| `agents.setPolicy` | `{ id, policy: Partial<AgentPolicy> }` | `AgentState` |
| `policy.evaluate` | `{ agentId, query: { toolKind?, command?, path?, url? } }` | `{ decision: "allow" \| "ask" \| "deny", rule }` |
| `audit.list` | `{ agentId?, limit? }` | `AuditEntry[]` |
| `tasks.list` | – | `Task[]` |
| `tasks.create` | `{ title, description?, agentId?, dependsOn?, scope?, autoStart? }` | `Task` |
| `tasks.update` | `{ id, title?, description?, agentId?, dependsOn?, scope?, autoStart? }` | `Task` |
| `tasks.remove` | `{ id }` | `null` |
| `tasks.start` | `{ id }` | `Task` (prompt sent with context) |
| `tasks.setStatus` | `{ id, status }` | `Task` ("done" hands off and may auto-start dependents) |
| `messages.list` | `{ agentId? }` | `AgentMessage[]` |
| `messages.send` | `{ to, subject, body?, kind?, taskId?, files?, symbols? }` | `AgentMessage` (from the person) |
| `messages.release` / `messages.reject` | `{ id }` | `AgentMessage` (held messages) |
| `decisions.list` | – | `Decision[]` |
| `decisions.add` | `{ title, decision, rationale?, tags?, supersedes?, status?, pins? }` | `Decision` (accepted by default) |
| `decisions.resolve` | `{ id, status: "accepted" \| "rejected" \| "superseded" }` | `Decision` |
| `decisions.pin` | `{ id, path, symbol?, line? }` | `Decision`. Fingerprints the file or symbol on the base branch; with `line` and no `symbol`, pins the innermost symbol at that line of the file in the main checkout |
| `decisions.unpin` | `{ id, path, symbol? }` | `Decision` |
| `decisions.repin` | `{ id }` | `Decision`. The person confirms the decision still holds: re-fingerprints every anchor |
| `config.init` | `{ write?, shared?, force?, testCommand?, setupCommand? }` | `InitPlan`. Finds the repository's test and setup commands from its manifest files; with `write`, records them in the person's own `.synapse/config.json` (or, with `shared`, in `synapse.config.json`, trusting only the commands it wrote). Never rewrites a repository's own test command |
| `core.diagnose` | `{ clientEnv? }` (variable names only) | `{ checks: DoctorCheck[] }`: git, config and trust, sandbox, and each preset's command and key, checked in the core's own environment |
| `core.shutdown` | – | `null` (stops agents, then the process) |

## Events

Each `event` notification is `{ seq, ts, type, data }`.

| Type | Data |
| --- | --- |
| `agent.added` / `agent.updated` | `AgentState` |
| `agent.removed` | `{ id }` |
| `agent.output` | `{ agentId, kind: "message" \| "thought" \| "tool" \| "plan" \| "stderr" \| "turn", text }` |
| `ownership.updated` | `AgentOwnership` |
| `conflicts.updated` | `Conflict[]` (the full current list) |
| `approval.requested` / `approval.resolved` | `Approval` |
| `review.updated` | `Review` |
| `task.updated` / `task.removed` | `Task` / `{ id }` |
| `message.updated` | `AgentMessage` |
| `decision.updated` | `Decision` |
| `audit.added` | `AuditEntry` |
| `core.log` | `{ level, message }` (e.g. a risky command an agent ran without asking) |

The core keeps the last 2000 events for `sinceSeq` replay.

## The agent API

Agents' Synapse MCP servers connect with `agent.hello { agentToken }` instead
of `session.hello`. Such a connection can call only these, always as that
agent:

| Method | Does |
| --- | --- |
| `agent.tasks` | the task graph |
| `agent.inbox` | messages to this agent (marks pending ones delivered) |
| `agent.send` | send a message (screened; may be held) |
| `agent.decisions` | accepted decisions |
| `agent.proposeDecision` | propose a decision (status "proposed") |
| `agent.completeTask` | move its own in-progress task to review |

MCP tools exposed to the agent: `synapse_tasks`, `synapse_inbox`,
`synapse_send_message`, `synapse_decisions`, `synapse_propose_decision`,
`synapse_complete_task`.

## Agent status

`stopped → starting → idle ⇄ working ⇄ awaiting-approval`, and `error` when
the agent fails to start or exits unexpectedly.

## Example

```ts
import { SynapseClient } from "@synapse/client";

const c = await SynapseClient.connectOrStart({ workspace: process.cwd(), coreMain: require.resolve("@synapse/core/main") });
c.on("event", (ev) => console.log(ev.type));
await c.subscribe();
await c.call("agents.add", { preset: "claude", start: true });
await c.call("agents.prompt", { id: "claude", text: "Add input validation to the signup form" });
const conflicts = await c.call("conflicts.list");
```
