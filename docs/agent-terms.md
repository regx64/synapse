# Agent vendors' terms (risk L5)

What the vendors' published terms say about a tool like Synapse, and what
Synapse does because of it. Read on **2026-12-17**; re-read before each
release, whenever a preset's adapter is bumped, and when a page below shows a
newer date. This is a reading of the texts, not legal advice.

Synapse is a free, MIT-licensed tool. It runs each vendor's agent (or its ACP
adapter) as a child process on the user's machine, fetched or installed by the
user; it does not bundle, modify or host the vendors' agents, and it never
handles, stores or forwards model credentials. Each user's use of a model is
under that user's own agreement with the vendor; Synapse is not a party to it.

**Not affiliated.** Synapse is independently developed and is not affiliated
with, endorsed by or sponsored by Anthropic, OpenAI or Google. Claude, Codex,
ChatGPT, Gemini and their logos are trademarks of their owners; Synapse uses
the names only to say which agent a preset runs.

## Summary

| | Claude (Anthropic) | Codex (OpenAI) | Gemini (Google) |
| --- | --- | --- | --- |
| What Synapse runs | `@agentclientprotocol/claude-agent-acp` via `npx` | `@agentclientprotocol/codex-acp` via `npx` (drives the Codex CLI) | The user's own `gemini` (Gemini CLI) with `--acp` |
| Sign-in Synapse allows | API key, or Bedrock / Vertex credentials only | API key only | API key, or the user's own sign-in made in Gemini CLI |
| Subscription sign-in | Forbidden for third-party products without approval | Not addressed for this case; the documented route is "Sign in with ChatGPT" | Using Gemini CLI's OAuth from third-party software is forbidden; running Gemini CLI itself is not addressed |
| Name in a list | "Claude" only in a menu already labeled "Agents"; otherwise "Claude Agent" | Factual references only; no implied endorsement | Follow Google's brand guidelines; no implied endorsement |
| Open question | Does fetching the adapter with `npx` count as "preinstalling"? | A ChatGPT sign-in would need "Sign in with ChatGPT" | Gemini CLI is being replaced by Antigravity CLI |

## Claude (Anthropic)

Adapter: `@agentclientprotocol/claude-agent-acp` (Apache-2.0, built on the
Claude Agent SDK).

Pages: [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview)
(no date), [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)
(no date), [Commercial Terms](https://www.anthropic.com/legal/commercial-terms)
(effective 2025-06-17), [Usage Policy](https://www.anthropic.com/legal/aup)
(effective 2026-12-08), [Trademark Guidelines](https://www.anthropic.com/legal/trademark-guidelines)
(effective 2024-08-01).

- **Sign-in.** "Unless previously approved, Anthropic does not allow third
  party developers to offer claude.ai login or rate limits for their products,
  including agents built on the Claude Agent SDK. Use the API key
  authentication methods [...] instead." Developers may not "route requests
  through Free, Pro, Max, or Ultra plan credentials on behalf of their users",
  and "may not collect, store, or intermediate Claude.ai credentials or session
  tokens". An end user may sign in "to the unmodified Claude Code binary with
  their own Claude subscription"; whether an ACP adapter counts as that binary
  is not said. The Usage Policy also bars services "that route requests
  through consumer subscriptions or misrepresent the product or client being
  used".
- **Bundling.** "preinstalling or running Claude Code in your products or
  services ... requires agreeing to our Commercial Terms of Service": the
  binary must not be modified, its sign-in methods must not be removed or
  restricted, and "Customers may not pay for, resell, or intermediate Claude
  usage on their end users' behalf." Synapse does not ship it: `npx` fetches
  the adapter from npm when the user starts the agent.
- **Names.** Allowed: "Claude Agent" (preferred for dropdown menus), "Claude"
  "when within a menu already labeled 'Agents'", and "{YourAgentName} Powered
  by Claude". Not allowed: "Claude Code" or "Claude Code Agent" as a name, or
  Claude Code-branded art. "Your product should maintain its own branding and
  not appear to be Claude Code or any Anthropic product." Trademarks may not
  be used in a way that "implies Anthropic's sponsorship or endorsement".
- **Contract.** With the user's own key, the contract is between Anthropic and
  the user (the "Customer"); the Commercial Terms are "not for consumer use",
  and Anthropic "may not train models on Customer Content". The Customer must
  tell its users that "factual assertions in Outputs should not be relied upon
  without independently checking their accuracy".
- **Agents.** "Users are responsible for ensuring that agents they build or
  deploy, including actions those agents take through tools, browsers, or
  connected systems, comply with this Usage Policy." No general
  human-in-the-loop rule for coding; using outputs to train a model, building
  a competing product, and bypassing guardrails need Anthropic's permission.

**What Synapse does:** the Claude preset needs `ANTHROPIC_API_KEY`, or
`CLAUDE_CODE_USE_BEDROCK` / `CLAUDE_CODE_USE_VERTEX` with that provider's
credentials, and refuses to start without one (`requiresEnv` in
`packages/core/src/presets.ts`). It does not offer or document a Claude
subscription login; changing that needs Anthropic's written approval. The
preset is named "Claude" and shown in the agents list and the add-agent
picker; if a list it appears in is not labeled "Agents", it should read
"Claude Agent".

## Codex (OpenAI)

Adapter: `@agentclientprotocol/codex-acp` (Apache-2.0), which runs OpenAI's
Codex CLI (`@openai/codex`, Apache-2.0, with a NOTICE file) through
`codex app-server`. The earlier `@zed-industries/codex-acp` is deprecated.

Pages: [Codex authentication](https://learn.chatgpt.com/docs/auth) (moved from
developers.openai.com/codex/auth; no date),
["Sign in with ChatGPT" plan usage](https://developers.openai.com/siwc/token-sharing-open-source)
(no date), [Sign in with ChatGPT Terms](https://openai.com/policies/sign-in-with-chatgpt-terms/)
(effective 2026-11-04), [Terms of Use](https://openai.com/policies/terms-of-use/)
(effective 2026-01-01), [Service Terms](https://openai.com/policies/service-terms/)
(updated 2026-12-14), [Usage Policies](https://openai.com/policies/usage-policies/)
(effective 2026-12-17), [Brand guidelines](https://openai.com/brand/) (no
date), Codex [LICENSE](https://github.com/openai/codex/blob/main/LICENSE) and
[NOTICE](https://github.com/openai/codex/blob/main/NOTICE).

- **Sign-in.** No page addresses a third-party client that runs Codex with
  the sign-in the user made in Codex itself; nothing permits or forbids it.
  The only documented route for an open-source or local app to use a ChatGPT
  plan is "Sign in with ChatGPT" (SIWC): its own OAuth registration, the
  `chatgpt.tokens.use.direct` scope, the app's own token file, and the SIWC
  Terms (requests from the user's own runtime, "Use the user's plan only for
  the application they connected", no pooling or sharing of plan usage, "Do
  not ask users for their ChatGPT passwords or session cookies"). The Codex
  auth page calls API keys "still the recommended default for automation".
- **Credentials and limits.** "You may not share your account credentials or
  make your account available to anyone else"; no circumventing "any rate
  limits or restrictions"; no reverse engineering of the services.
- **Bundling.** Codex is Apache-2.0: shipping it, or a derivative, needs the
  license, the NOTICE ("OpenAI Codex / Copyright 2025 OpenAI", plus the
  Ratatui notice) and change notices. The Service Terms add "You may not
  modify, redistribute, or sublicense the Licensed Materials", with open-source
  licenses taking precedence for their components.
- **Names.** "Lead with your own brand." "Don't incorporate OpenAI names, model
  names, logos or other trademarks into your name, logo, slogan or tagline."
  "Make clear to users that your product is independently developed and is not
  affiliated with, endorsed by or sponsored by OpenAI." "Don't describe your
  product as providing ChatGPT or access to ChatGPT unless separately
  authorized by OpenAI." Factual descriptions of how a product uses OpenAI
  technology are fine, kept separate from the product's branding.
- **Agents.** The Usage Policies bar "automation of high-stakes actions in
  sensitive areas without human review" and circumventing safeguards. A
  "model-access intermediary" needs OpenAI's approval, but "This requirement
  does not apply solely because an application integrates OpenAI models to
  power its features". Output belongs to the user, who "must evaluate Output
  for accuracy and appropriateness ... including using human review as
  appropriate".

**What Synapse does:** the Codex preset is **API-key-only**, since the
sign-in case is not addressed. It needs `CODEX_API_KEY` or `OPENAI_API_KEY`
and refuses to start without one (`requiresEnv`, as for Claude). The adapter
gets `NO_BROWSER=1`, which leaves the API key as its only sign-in method, and
`DEFAULT_AUTH_REQUEST` selecting it, so it signs in with that key. Codex
writes that login to `auth.json` in its home, so each agent gets a Codex home
of its own (`CODEX_HOME=~/.synapse/agents/<id>/codex`, folder mode 0700,
removed with the agent): the person's `~/.codex`, and a ChatGPT sign-in in
it, are neither used nor overwritten. Codex's own config from `~/.codex` does
not apply to these agents either. Synapse does not bundle Codex. A ChatGPT
plan could come back through "Sign in with ChatGPT" (its own registration,
scope and terms).

## Gemini (Google)

Agent: Gemini CLI (`gemini --acp`, Apache-2.0), installed by the user. Synapse
also has an optional translation engine that calls the Gemini API with the
user's own key, and its published experiments (E2, E2b) ran on a free-tier
Gemini API key.

Pages: [Gemini CLI terms and privacy](https://geminicli.com/docs/resources/tos-privacy)
(updated 2026-04-10), [Gemini CLI home](https://geminicli.com/) and
[ACP mode](https://geminicli.com/docs/cli/acp-mode/) (updated 2026-10-26),
[Gemini API Additional Terms](https://aistudio.google.com/docs/terms)
(effective 2026-03-23), [Google APIs Terms](https://developers.google.com/terms)
(modified 2021-11-09), [Generative AI Prohibited Use Policy](https://policies.google.com/terms/generative-ai/use-policy)
(modified 2024-12-17; an update takes effect 2027-01-05). Google's Gemini
brand guidelines page returned 404.

- **Status.** "Gemini CLI is being replaced by Antigravity." For "Unpaid tier
  and Google One users: Gemini CLI was replaced by Antigravity CLI on June
  18th, 2026"; "Enterprise Code Assist and paid API-key users keep reference
  access during the transition window" (no end date given). ACP mode
  (`gemini --acp`) is still documented.
- **Which terms apply.** Google sign-in: Gemini Code Assist for individuals
  (Google Terms of Service), or Google One / Cloud terms for paid plans. API
  key: the Gemini API Additional Terms, "Unpaid Services" or "Paid Services"
  (paid only "through a Cloud Project associated with an active billing
  account"). Vertex AI: Google Cloud terms.
- **Third-party software.** "Directly accessing the services powering Gemini
  CLI (for example, the Gemini Code Assist service) using third-party
  software, tools, or services (for example, using OpenClaw with Gemini CLI
  OAuth) is a violation of applicable terms and policies." Synapse runs the
  unmodified Gemini CLI and never touches its OAuth tokens, which this does
  not describe, but it is the nearest rule.
- **Data.** Unpaid: Google uses prompts and responses "to provide, improve,
  and develop Google products", "human reviewers may read, annotate, and
  process your API input and output", and "Do not submit sensitive,
  confidential, or personal information to the Unpaid Services." Paid: not
  used to improve products; logged for a limited time for abuse detection.
- **Where and who.** "You may use only Paid Services when making API Clients
  available to users in the European Economic Area, Switzerland, or the United
  Kingdom." Users must be 18 or older, and the Gemini API "is for developers
  building with Google AI models for professional or business purposes, not
  for consumer use."
- **Clients and keys.** "Developer credentials may not be embedded in open
  source projects." No circumventing usage limits; an API Client needs a
  privacy policy describing what it collects. With agentic services, "you are
  solely responsible for the actions and tasks performed by the service ...
  You will not automatically bypass any requests for human confirmation."
  The Google APIs Terms also restrict copying, translating or publicly
  displaying content the APIs return, "unless permitted by the content owner
  or law"; how that applies to generated text is not said.
- **Names.** Google's Brand Features only under its brand guidelines, and no
  statement "which suggests partnership with, sponsorship by, or endorsement
  by Google" without written approval.

**What Synapse does:** the Gemini preset runs the user's own Gemini CLI and
does not pass `--skip-trust` (trusting a folder would load its own
`.gemini/settings.json`, `.env` and auto-approval). No key is in the
repository. The translation engine and the docs tell users to use their own
key; the privacy notes are in [privacy-and-data-flow.md](privacy-and-data-flow.md).
Users in the EEA, Switzerland and the UK need a paid key; free-tier prompts
may be reviewed by people and used by Google. For new users of the free tier,
Gemini CLI is already replaced by Antigravity CLI, so the preset may stop
working for them.

## Open items

- **Claude:** written approval would be needed to let users use a Claude
  subscription through Synapse. Make sure every list that shows the "Claude"
  preset is labeled "Agents", or name it "Claude Agent".
- **Codex:** the preset is API-key-only. Letting users use a ChatGPT plan
  needs "Sign in with ChatGPT" (or OpenAI's word that running Codex with the
  user's own sign-in is fine).
- **Gemini:** decide on Antigravity CLI (an ACP preset for it, if it speaks
  ACP) before Gemini CLI's transition window ends; say in the user guide that
  EEA, Swiss and UK users need a paid key and that free-tier prompts may be
  reviewed; re-read the Prohibited Use Policy after its 2027-01-05 update.
- **All:** state on the site and in the README that Synapse is not affiliated
  with the three vendors (the notice at the top of this page).
