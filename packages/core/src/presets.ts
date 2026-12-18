import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { PresetInfo } from "@synapse/protocol";
import type { SynapseConfig } from "./config.js";

/**
 * Agent presets. Versions are pinned on purpose (risk T3): bump them together
 * with the nightly compatibility test, not implicitly.
 *
 * Only official ACP paths are used (risk L5): each adapter runs the vendor's
 * own agent with the user's own credentials. Synapse never pays for, proxies
 * or handles model credentials. See docs/agent-terms.md for the vendor terms
 * behind each preset.
 */
const BUILTIN: PresetInfo[] = [
  {
    id: "claude",
    name: "Claude",
    command: "npx",
    args: ["-y", "@agentclientprotocol/claude-agent-acp@0.109.1"],
    color: "#f4f4f5",
    notes: "Claude through its ACP adapter (built on the Claude Agent SDK). Needs your own ANTHROPIC_API_KEY, or Amazon Bedrock / Google Vertex AI credentials.",
    // Anthropic does not allow third-party tools built on the Agent SDK to
    // offer Claude.ai (subscription) login; they must use API keys.
    requiresEnv: {
      anyOf: ["ANTHROPIC_API_KEY", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"],
      reason:
        "Anthropic's terms require tools built on the Claude Agent SDK to use API-key authentication, not a Claude subscription login. Set ANTHROPIC_API_KEY (from the Claude Console), or CLAUDE_CODE_USE_BEDROCK / CLAUDE_CODE_USE_VERTEX with that provider's credentials.",
    },
  },
  {
    id: "claude-cli",
    name: "Claude (CLI)",
    command: "claude",
    args: [],
    color: "#e4e4e7",
    transport: "claude-cli",
    notes:
      "Your own Claude CLI (`claude` on PATH), followed through its hooks: each tool use goes through this agent's policy and approvals. In the chat panel it needs your own API key (ANTHROPIC_API_KEY, or Bedrock / Vertex AI credentials). \"Open in terminal\" runs the same conversation in an editor terminal, where you talk to the CLI directly, signed in however the CLI is; Synapse passes it no credentials there (see docs/agent-terms.md).",
    // The chat panel runs the CLI under Synapse, as the Agent SDK does: API keys only, as for the Claude preset.
    requiresEnv: {
      anyOf: ["ANTHROPIC_API_KEY", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"],
      reason:
        "In the chat panel Synapse runs the Claude CLI itself, so Anthropic's terms for third-party tools apply: API-key authentication, not a Claude subscription login. Set ANTHROPIC_API_KEY (from the Claude Console), or CLAUDE_CODE_USE_BEDROCK / CLAUDE_CODE_USE_VERTEX with that provider's credentials. To use your own CLI sign-in, open the agent in a terminal instead.",
    },
  },
  {
    id: "codex",
    name: "Codex",
    command: "npx",
    args: ["-y", "@agentclientprotocol/codex-acp@2.9.0"],
    color: "#a1a1aa",
    notes: "Codex through its ACP adapter, with your own OpenAI API key (CODEX_API_KEY or OPENAI_API_KEY). Not with a ChatGPT sign-in: OpenAI's terms do not cover a third-party app using it (see docs/agent-terms.md). Codex runs with a Codex home of its own under ~/.synapse/agents, so your own ~/.codex and its sign-in are left alone.",
    requiresEnv: {
      anyOf: ["CODEX_API_KEY", "OPENAI_API_KEY"],
      reason:
        "Synapse runs Codex with an OpenAI API key only: OpenAI's terms do not say a third-party app may use your ChatGPT sign-in through Codex. Set CODEX_API_KEY or OPENAI_API_KEY (from platform.openai.com).",
    },
  },
  {
    id: "gemini",
    name: "Gemini",
    command: "gemini",
    // No --skip-trust: it trusts the folder for the session, and a trusted folder loads the
    // repository's own .gemini/settings.json (MCP servers, which are commands), its .env files,
    // and tool auto-approval. Whether to trust a repository is the person's call, in Gemini CLI.
    args: ["--acp"],
    color: "#d4d4d8",
    notes: "Gemini CLI in ACP mode (needs `gemini` 0.73 or later on PATH). Uses GEMINI_API_KEY (free from Google AI Studio) or the Google sign-in you made with Gemini CLI. With Gemini CLI's folder trust on, trust the repository in Gemini CLI first: Synapse does not skip that check, because trusting a folder loads its .gemini/settings.json (MCP servers) and .env. A repository's own .gemini/settings.json also needs your trust in Synapse. Google is replacing Gemini CLI with Antigravity CLI: since 2026-06-18 it serves only paid API keys and Gemini Enterprise, not free or Google AI Pro / Ultra sign-ins. Not part of the MVP: a third agent is out of scope until G2.",
  },
];

function mockAgentMain(): string | undefined {
  // Bundled next to the core (IDE build).
  const bundled = path.join(path.dirname(fileURLToPath(import.meta.url)), "mock-agent.mjs");
  if (fs.existsSync(bundled)) return bundled;
  try {
    const pkg = createRequire(import.meta.url).resolve("@synapse/mock-agent/package.json");
    return path.join(path.dirname(pkg), "dist", "src", "main.js");
  } catch {
    return undefined;
  }
}

function mockPreset(): PresetInfo | undefined {
  const main = mockAgentMain();
  if (!main) return undefined;
  return {
    id: "mock",
    name: "Mock",
    command: process.execPath,
    args: [main],
    color: "#8b8b94",
    notes: "Scripted ACP agent for tests and demos. Replays steps; never calls a model.",
  };
}

export function listPresets(config: SynapseConfig): PresetInfo[] {
  const all = [...BUILTIN];
  const mock = mockPreset();
  if (mock) all.push(mock);
  return all.map((p) => {
    const o = config.presets?.[p.id];
    return o ? { ...p, ...o, args: o.args ?? p.args } : p;
  });
}
