export type Lang = "en" | "ko";

export const REPO = "https://github.com/regx64/synapse";

/** A path in the given language: "/install" -> "/ko/install". */
export const href = (lang: Lang, path: string): string =>
  lang === "en" ? path : path === "/" ? "/ko/" : `/ko${path}`;

/** The same page in the other language. */
export const otherLangPath = (lang: Lang, pathname: string): string => {
  const p = pathname.replace(/\/$/, "") || "/";
  if (lang === "ko") return p.replace(/^\/ko/, "") || "/";
  return p === "/" ? "/ko/" : `/ko${p}`;
};

const en = {
  meta: {
    title: "Synapse — Many agents. One codebase.",
    description:
      "An IDE for running several AI coding agents on one repository. Each agent works in its own worktree; Synapse tracks what each one changes, down to the function, and shows you conflicts before anything merges.",
  },
  nav: { features: "Features", install: "Install", docs: "Docs", changelog: "Changelog", github: "GitHub", lang: "한국어", menu: "Menu" },
  badge: "Pre-beta · Open source · MIT",
  hero: {
    title: ["Many agents.", "One codebase.", "No collisions."],
    lede:
      "Synapse is an IDE for running Claude, Codex and other coding agents on one repository at the same time. Each agent works in its own worktree. Synapse knows which function each one is changing, and tells you about conflicts before anything merges.",
    primary: "Build from source",
    secondary: "View on GitHub",
    meta: "Pre-beta · Build from source on macOS, Linux, Windows · MIT",
    fig: "Two agents, two worktrees, one broken call",
  },
  demo: {
    file1: "pricing.ts",
    file2: "checkout.ts",
    agents: "Agents",
    you: "You",
    working: "working",
    idle: "waiting",
    problemsTitle: "Problems",
    warnTitle: "Signature conflict",
    warnBody: "codex calls applyDiscount(total, 0.1). claude changed it to take an options object.",
    warnNote: "Merges cleanly as text. Breaks when it runs.",
    msg: "Message codex",
    review: "Open review",
  },
  problem: {
    eyebrow: "The problem",
    title: ["Git says it merges.", "Your code says otherwise."],
    body:
      "Two agents, two branches, no textual conflict. One changed a function's signature; the other wrote new code that calls it the old way. Git merges it without a word. You find out at runtime, or in production.",
    kinds: [
      ["Same symbol", "Two agents change the same function, method or class."],
      ["Signature drift", "One agent changes a signature while another's new code calls it the old way."],
      ["Text conflict", "Changes that will not merge as text, checked with git merge-tree without touching any checkout."],
      ["Same file", "Two agents in different parts of one file. Shown for information."],
    ],
    caption: "What Synapse warns about, before the merge",
  },
  stack: {
    steps: [
      {
        label: "01 / Isolate",
        title: "Every agent gets its own worktree.",
        body:
          "Each agent works on its own synapse/<id> branch in .synapse/worktrees, created and cleaned up for you. Through Synapse, an agent reads and writes only inside its own worktree. Your checkout stays yours.",
      },
      {
        label: "02 / Detect",
        title: "Conflicts show up while the work is happening.",
        body:
          "tree-sitter parses every change, so Synapse knows which functions, methods and classes each agent is touching, uncommitted files included. When two agents collide, you see it in the editor and the Problems panel.",
      },
      {
        label: "03 / Merge",
        title: "One review. One merge.",
        body:
          "Synapse merges every agent's work in an integration worktree, runs your tests on the combined result and shows you one diff. It refuses to merge while tests fail or conflicts remain, unless you force it.",
      },
    ],
    sheetMerged: "integration",
    testsPass: "npm test · passed",
    conflict: "applyDiscount() changed by claude, called by codex",
    fig: "Worktrees, from isolation to merge",
  },
  features: {
    eyebrow: "Features",
    title: ["Directing, not babysitting.", "Everything you need to run a team of agents."],
    items: [
      ["Task graph", "Split a goal into tasks, assign them, set dependencies. Dependent tasks can start on their own when the work before them is done."],
      ["Handoffs from git, not from chat", "When a task finishes, the next agent gets the files and symbols that actually changed, taken from git rather than from what the agent says it did."],
      ["Steer and take over", "Add guidance to a working agent without starting over. Hand a stuck agent's work, task and context to another agent."],
      ["Decision log", "Agents propose decisions over MCP. Accepted ones go into every task prompt. Pin one to a function and hear when that code changes."],
      ["Permission policies", "Per-agent rules for files, commands and network. Everything else comes to you as a card, and every answer is audited."],
      ["Live diff and comments", "Watch changes as they happen. Comment on a line and send it to the agent, or turn it into a task."],
    ],
    more: "All features",
    cli: {
      badge: "New",
      title: "Your own Claude CLI, followed through hooks.",
      body: "The Claude CLI preset runs the claude you installed, with your settings, skills and plugins. Synapse adds hooks to it: every tool use goes through the agent's policy and approvals, edits outside its worktree are refused, and ownership updates as it works.",
      chat: ["Chat panel", "Synapse runs the CLI and shows each turn. Needs an API key."],
      term: ["Terminal", "You talk to the CLI directly, with its own sign-in. Synapse passes it no credentials."],
      same: "Same conversation, either way",
      hooks: [["PreToolUse", "policy, approvals"], ["PostToolUse", "ownership"], ["Stop", "guidance, turn end"]],
    },
  },
  agents: {
    eyebrow: "Agents",
    title: ["Bring your own agents.", "Claude, Codex, Gemini, or any ACP agent."],
    body:
      "Synapse speaks the Agent Client Protocol. Presets start the agents you already use, with your own API keys and your own accounts. Anything else that speaks ACP runs as a custom command.",
    cards: [
      ["Claude", "ACP adapter, or your own Claude CLI", "API key or CLI sign-in"],
      ["Codex", "Codex preset", "OPENAI_API_KEY"],
      ["Gemini", "Gemini CLI in ACP mode", "GEMINI_API_KEY"],
      ["Any ACP agent", "Custom command", "your call"],
    ],
    note:
      "Synapse is not affiliated with, sponsored or endorsed by Anthropic, OpenAI or Google. Claude, Codex, ChatGPT and Gemini are trademarks of their owners and are named only to say which agent a preset runs.",
  },
  trust: {
    eyebrow: "Privacy",
    title: ["Synapse sends nothing about you.", "Your code, your keys, your accounts."],
    items: [
      ["No telemetry", "Synapse collects and sends no information about you. Not opt-out. Not there."],
      ["Crash reports stay local", "Redacted of secrets and kept on your machine."],
      ["No built-in Copilot", "Removed from the build. Extensions come from Open VSX."],
      ["MIT licensed", "Built on Code - OSS. Read it, fork it, ship it."],
    ],
  },
  cta: {
    title: ["Try it with two agents.", "No API key needed."],
    body: "The demo runs two scripted agents against a small repository so you can watch Synapse catch a conflict.",
    req: "Requires Node.js 22+ and git 2.38+.",
    more: "Full install guide",
  },
  copy: { copy: "Copy", copied: "Copied" },
  footer: {
    tagline: "An IDE where several AI agents work in one workspace, directed from one screen.",
    license: "MIT License. Built on Code - OSS. Not affiliated with Microsoft.",
    product: "Product",
    resources: "Resources",
    project: "Project",
    status: "Status",
    roadmap: "Roadmap",
    issues: "Report an issue",
    privacy: "Privacy and data flow",
  },
  featuresPage: {
    title: "Features",
    lede: "What Synapse does today. What is not built yet is listed in the status document.",
    status: "See what is not built yet",
    groups: [
      {
        name: "Isolation",
        items: [
          ["One worktree per agent", "Each agent gets .synapse/worktrees/<id> on branch synapse/<id>, created and cleaned up automatically. Through Synapse, an agent reads and writes only inside its own worktree; your checkout is yours."],
          ["Agents over ACP", "Synapse is an Agent Client Protocol client. Presets for Claude (its ACP adapter, on the Claude Agent SDK), Codex and Gemini, plus any ACP command. You use your own API keys or accounts."],
          ["Your own Claude CLI", "The Claude CLI preset runs the claude you installed, with your settings, skills and plugins, and follows it through hooks: each tool use goes through the agent's policy and approvals. In the chat panel it needs an API key; in an editor terminal you talk to it directly, with the CLI's own sign-in. Switching keeps the conversation."],
          ["Permission policies", "Per-agent rules for files, commands and network. Everything else comes to you; everything is audited."],
          ["Approvals", "Agents' permission requests show up as cards on the home tab and in the agent's conversation."],
        ],
      },
      {
        name: "Conflicts",
        items: [
          ["Ownership down to the symbol", "tree-sitter (TypeScript, JavaScript, Python, Go, Rust, Java) records which functions, methods and classes each agent is changing, including uncommitted and untracked files."],
          ["Same symbol", "Two agents changing the same function, method or class."],
          ["Signature drift", "One agent changes a function's signature while another agent's new code calls it the old way. This merges cleanly as text and still breaks. For JS/TS and Python, Synapse follows imports and counts only calls that really reach that function."],
          ["Text conflicts", "Changes that will not merge as text, found with git merge-tree without touching any checkout."],
          ["Same file", "Two agents in different parts of one file, shown for information."],
        ],
      },
      {
        name: "Coordination",
        items: [
          ["Task graph", "Split a goal into tasks, assign them, set dependencies. Finishing a task hands off to the next agent with the files and symbols it changed; dependent tasks can start automatically."],
          ["Steering and takeover", "Give a working agent guidance without starting over, after its turn or interrupting it. Hand its unfinished work, task and context to another agent when it is stuck or out of credit."],
          ["Structured messages", "Agents message each other through a Synapse MCP server. Their text is delivered as data, not instructions, and anything that reads like instructions or looks like a secret is held until you look at it."],
          ["Decision log", "Accepted decisions go into every task prompt. Pin a decision to the functions it is about, and Synapse tells you when an agent changes that code, and when it changes on your branch."],
          ["Team mode", "Several people, each with their own agents, on one repository. Your git remote carries everyone's work in progress, with no server, and conflicts across people show up before anyone merges. Off by default."],
        ],
      },
      {
        name: "Review",
        items: [
          ["Overview", "The home tab opens on what needs you: approvals, conflicts, stuck agents, held messages, decisions, reviews, each with its action. Every agent's state sits below."],
          ["Live diff and comments", "Watch an agent's changes as it works, comment on lines, and send a comment to the agent or turn it into a task."],
          ["Combined review", "Merge all agents' work in an integration worktree, run your tests on the combined result, see one diff, then merge in one step. Merging is refused while tests fail or conflicts remain, unless you force it."],
        ],
      },
      {
        name: "Interfaces and privacy",
        items: [
          ["Editor and CLI", "A built-in extension (agent list, home tab, three-column agent detail, editor markers per agent, conflicts in the Problems panel, status bar, review panel) and a synapse CLI. Both are clients of the same core API."],
          ["A separate core", "The collaboration logic lives in synapse-core, its own process with its own API, apart from the editor."],
          ["No telemetry", "Synapse collects nothing about you. Crash reports are redacted and stay on your machine. The built-in GitHub Copilot is removed."],
        ],
      },
    ],
  },
  installPage: {
    title: "Install",
    lede: "Synapse is in pre-beta. Signed installers arrive with the public beta; for now, build it from source.",
    reqTitle: "Requirements",
    req: [["Node.js", "22 or later"], ["git", "2.38 or later"], ["OS", "macOS, Linux or Windows"]],
    s1: "1. Get the source and build",
    s2: "2. Watch it work, no API key needed",
    s2note: "Two scripted agents run against a small repository. No model calls.",
    s3: "3. Run real agents from the CLI",
    s3note: "Inside a git repository with a branch checked out:",
    keys:
      "Claude needs ANTHROPIC_API_KEY (or Bedrock / Vertex AI credentials): Anthropic's terms do not allow tools built on the Agent SDK to offer a Claude subscription login. Codex needs OPENAI_API_KEY (or CODEX_API_KEY).",
    s3b: "Or: your own Claude CLI",
    s3bnote: "With claude on your PATH. In the chat panel it needs an API key; in a terminal it uses the CLI's own sign-in.",
    s4: "4. Use it in the editor",
    s4note:
      "During development, run extensions/synapse-collab as an extension in VS Code or a Code - OSS build; it starts synapse-core for the open repository. To build the Synapse IDE itself:",
    s4after: "This fetches the pinned Code - OSS tag, applies Synapse's patches, merges product.json, adds the extension and runs the upstream build.",
    s5: "5. Configure",
    s5note: "synapse.config.json at the repository root (committed) and .synapse/config.json (local override):",
    next: "Next: getting started",
  },
  docsPage: {
    title: "Docs",
    lede: "The documentation lives in the repository and is rendered here.",
    onlyEn: "",
    edit: "Edit on GitHub",
    all: "All docs",
  },
  changelogPage: {
    title: "Changelog",
    lede: "Every pull request merged into main, newest first.",
  },
};

const ko: typeof en = {
  meta: {
    title: "Synapse — 에이전트는 여럿, 코드베이스는 하나",
    description:
      "여러 AI 코딩 에이전트를 한 저장소에서 함께 돌리는 IDE. 에이전트마다 별도 워크트리에서 일하고, Synapse는 각자 어떤 함수를 바꾸는지 추적해 머지 전에 충돌을 알려 줍니다.",
  },
  nav: { features: "기능", install: "설치", docs: "문서", changelog: "변경 기록", github: "GitHub", lang: "English", menu: "메뉴" },
  badge: "공개 베타 전 · 오픈소스 · MIT",
  hero: {
    title: ["에이전트는 여럿.", "코드베이스는 하나.", "충돌은 없게."],
    lede:
      "Synapse는 Claude, Codex 같은 코딩 에이전트 여러 개를 한 저장소에서 동시에 돌리는 IDE입니다. 에이전트마다 자기 워크트리에서 일하고, Synapse는 누가 어떤 함수를 바꾸는지 알고 있다가 머지 전에 충돌을 알려 줍니다.",
    primary: "소스로 빌드하기",
    secondary: "GitHub에서 보기",
    meta: "공개 베타 전 · macOS, Linux, Windows에서 소스로 빌드 · MIT",
    fig: "에이전트 둘, 워크트리 둘, 깨진 호출 하나",
  },
  demo: {
    file1: "pricing.ts",
    file2: "checkout.ts",
    agents: "에이전트",
    you: "나",
    working: "작업 중",
    idle: "대기",
    problemsTitle: "문제",
    warnTitle: "시그니처 충돌",
    warnBody: "codex가 applyDiscount(total, 0.1)을 호출하는데, claude가 이 함수를 옵션 객체를 받도록 바꿨습니다.",
    warnNote: "텍스트로는 깔끔하게 머지되지만, 실행하면 깨집니다.",
    msg: "codex에게 메시지",
    review: "리뷰 열기",
  },
  problem: {
    eyebrow: "문제",
    title: ["git은 머지된다고 합니다.", "코드는 아니라고 하고요."],
    body:
      "에이전트 둘, 브랜치 둘, 텍스트 충돌은 없음. 한쪽은 함수 시그니처를 바꿨고, 다른 쪽은 그 함수를 옛 방식으로 부르는 새 코드를 썼습니다. git은 아무 말 없이 머지합니다. 문제는 실행할 때, 아니면 프로덕션에서 드러나죠.",
    kinds: [
      ["같은 심볼", "두 에이전트가 같은 함수, 메서드, 클래스를 수정."],
      ["시그니처 변경", "한 에이전트가 시그니처를 바꿨는데 다른 에이전트의 새 코드가 옛 방식으로 호출."],
      ["텍스트 충돌", "텍스트로 머지되지 않는 변경. git merge-tree로 확인하고 체크아웃은 건드리지 않음."],
      ["같은 파일", "두 에이전트가 한 파일의 다른 부분을 수정. 참고용으로 표시."],
    ],
    caption: "Synapse가 머지 전에 경고하는 것",
  },
  stack: {
    steps: [
      {
        label: "01 / 분리",
        title: "에이전트마다 자기 워크트리.",
        body:
          "각 에이전트는 .synapse/worktrees 안의 synapse/<id> 브랜치에서 일하고, 생성과 정리는 자동입니다. Synapse를 거치는 파일 접근은 자기 워크트리 안으로 제한됩니다. 내 체크아웃은 내 것으로 남습니다.",
      },
      {
        label: "02 / 감지",
        title: "충돌은 일하는 도중에 보입니다.",
        body:
          "tree-sitter로 모든 변경을 파싱해서, 각 에이전트가 어떤 함수, 메서드, 클래스를 건드리는지 압니다. 커밋하지 않은 파일도 포함됩니다. 두 에이전트가 부딪히면 에디터와 Problems 패널에 바로 뜹니다.",
      },
      {
        label: "03 / 머지",
        title: "리뷰 한 번. 머지 한 번.",
        body:
          "모든 에이전트의 작업을 통합 워크트리에 합치고, 합친 결과로 테스트를 돌리고, diff 하나로 보여 줍니다. 테스트가 실패하거나 충돌이 남아 있으면 머지를 거부합니다. 강제로 머지할 수는 있습니다.",
      },
    ],
    sheetMerged: "통합",
    testsPass: "npm test · 통과",
    conflict: "claude가 바꾼 applyDiscount()를 codex가 호출",
    fig: "워크트리, 분리에서 머지까지",
  },
  features: {
    eyebrow: "기능",
    title: ["지켜보지 말고, 지휘하세요.", "에이전트 팀을 굴리는 데 필요한 것."],
    items: [
      ["태스크 그래프", "목표를 태스크로 나누고, 배정하고, 의존 관계를 정합니다. 앞 작업이 끝나면 뒤 태스크가 알아서 시작할 수 있습니다."],
      ["말이 아니라 git으로 인계", "태스크가 끝나면 다음 에이전트는 실제로 바뀐 파일과 심볼을 받습니다. 에이전트의 보고가 아니라 git에서 뽑은 사실입니다."],
      ["지시 추가와 이어받기", "일하는 에이전트를 처음부터 다시 시키지 않고 지시를 덧붙입니다. 막힌 에이전트의 작업, 태스크, 맥락을 다른 에이전트에게 넘깁니다."],
      ["결정 로그", "에이전트는 MCP로 결정을 제안합니다. 승인된 결정은 모든 태스크 프롬프트에 들어갑니다. 함수에 고정해 두면 그 코드가 바뀔 때 알려 줍니다."],
      ["권한 정책", "에이전트별로 파일, 명령, 네트워크 규칙을 둡니다. 규칙에 없는 건 카드로 물어보고, 모든 결정은 감사 로그에 남습니다."],
      ["실시간 diff와 댓글", "바뀌는 코드를 실시간으로 봅니다. 줄에 댓글을 달아 에이전트에게 보내거나 태스크로 만듭니다."],
    ],
    more: "전체 기능",
    cli: {
      badge: "새 기능",
      title: "내 Claude CLI 그대로, hooks로 따라갑니다.",
      body: "Claude CLI 프리셋은 내가 설치한 claude를 내 설정, 스킬, 플러그인과 함께 실행합니다. Synapse가 붙인 hooks로 모든 도구 사용이 에이전트의 권한 정책과 승인을 거치고, 워크트리 밖 수정은 거부되며, 일하는 동안 소유권이 바로 갱신됩니다.",
      chat: ["채팅 패널", "Synapse가 CLI를 실행하고 턴을 보여 줍니다. API 키가 필요합니다."],
      term: ["터미널", "CLI와 직접 대화합니다. CLI 자체 로그인을 쓰고, Synapse는 자격 증명을 넘기지 않습니다."],
      same: "어느 쪽이든 같은 대화",
      hooks: [["PreToolUse", "정책, 승인"], ["PostToolUse", "소유권"], ["Stop", "지시 전달, 턴 끝"]],
    },
  },
  agents: {
    eyebrow: "에이전트",
    title: ["쓰던 에이전트 그대로.", "Claude, Codex, Gemini, 그리고 모든 ACP 에이전트."],
    body:
      "Synapse는 Agent Client Protocol로 에이전트와 연결됩니다. 프리셋으로 이미 쓰는 에이전트를 내 API 키와 내 계정으로 실행하고, ACP를 지원하는 다른 에이전트는 명령어로 붙입니다.",
    cards: [
      ["Claude", "ACP 어댑터, 또는 내 Claude CLI", "API 키 또는 CLI 로그인"],
      ["Codex", "Codex 프리셋", "OPENAI_API_KEY"],
      ["Gemini", "ACP 모드의 Gemini CLI", "GEMINI_API_KEY"],
      ["모든 ACP 에이전트", "직접 지정한 명령", "자유롭게"],
    ],
    note:
      "Synapse는 Anthropic, OpenAI, Google과 관계가 없고 이들의 후원이나 보증을 받지 않습니다. Claude, Codex, ChatGPT, Gemini는 각 소유자의 상표이며, 프리셋이 어떤 에이전트를 실행하는지 알리는 데만 씁니다.",
  },
  trust: {
    eyebrow: "개인정보",
    title: ["Synapse는 나에 대해 아무것도 보내지 않습니다.", "내 코드, 내 키, 내 계정."],
    items: [
      ["텔레메트리 없음", "사용자에 대한 어떤 정보도 수집하거나 보내지 않습니다. 끌 수 있는 게 아니라, 아예 없습니다."],
      ["크래시 보고서는 내 컴퓨터에", "비밀을 지운 채 로컬에만 남습니다."],
      ["내장 Copilot 없음", "빌드에서 뺐습니다. 확장은 Open VSX에서 받습니다."],
      ["MIT 라이선스", "Code - OSS 위에 만들었습니다. 읽고, 포크하고, 배포하세요."],
    ],
  },
  cta: {
    title: ["에이전트 둘로 바로 써 보세요.", "API 키는 필요 없습니다."],
    body: "데모는 스크립트 에이전트 두 개를 작은 저장소에서 돌려서, Synapse가 충돌을 잡아내는 과정을 보여 줍니다.",
    req: "Node.js 22 이상, git 2.38 이상이 필요합니다.",
    more: "설치 안내 전체 보기",
  },
  copy: { copy: "복사", copied: "복사됨" },
  footer: {
    tagline: "여러 AI 에이전트가 한 작업 공간에서 일하고, 사람이 한 화면에서 지휘하는 IDE.",
    license: "MIT 라이선스. Code - OSS 기반. Microsoft와 관계없음.",
    product: "제품",
    resources: "자료",
    project: "프로젝트",
    status: "현황",
    roadmap: "로드맵",
    issues: "문제 신고",
    privacy: "개인정보와 데이터 흐름",
  },
  featuresPage: {
    title: "기능",
    lede: "지금 Synapse가 하는 일입니다. 아직 안 된 것은 현황 문서에 있습니다.",
    status: "아직 안 된 것 보기",
    groups: [
      {
        name: "분리",
        items: [
          ["에이전트마다 별도 워크트리", "각 에이전트는 .synapse/worktrees/<id>에서 synapse/<id> 브랜치로 일합니다. 생성과 정리는 자동입니다. Synapse를 통한 파일 접근은 자기 워크트리 안으로 제한되고, 사람의 체크아웃은 사람의 것입니다."],
          ["ACP로 에이전트 연결", "Claude(Claude Agent SDK 기반 ACP 어댑터), Codex, Gemini 프리셋과 임의의 ACP 명령을 지원합니다. 모델 비용은 본인의 API 키나 계정으로 냅니다."],
          ["내 Claude CLI 그대로", "Claude CLI 프리셋은 내가 설치한 claude를 내 설정, 스킬, 플러그인과 함께 실행하고 hooks로 따라갑니다. 모든 도구 사용이 에이전트의 권한 정책과 승인을 거칩니다. 채팅 패널에서는 API 키가 필요하고, 에디터 터미널에서는 CLI 자체 로그인으로 직접 대화합니다. 오가도 대화가 이어집니다."],
          ["권한 정책", "에이전트별로 파일, 명령, 네트워크 규칙을 둡니다. 규칙에 없는 것은 사람에게 묻고, 모든 결정은 감사 로그에 남습니다."],
          ["승인", "에이전트의 권한 요청은 홈 탭과 그 에이전트의 대화에 카드로 뜹니다."],
        ],
      },
      {
        name: "충돌",
        items: [
          ["심볼 단위 소유권", "tree-sitter(TypeScript, JavaScript, Python, Go, Rust, Java)로 각 에이전트가 바꾸는 함수, 메서드, 클래스를 추적합니다. 커밋하지 않은 파일과 새 파일도 포함합니다."],
          ["같은 심볼", "두 에이전트가 같은 함수, 메서드, 클래스를 수정하는 경우."],
          ["시그니처 변경", "한 에이전트가 함수 시그니처를 바꿨는데 다른 에이전트의 새 코드가 옛 방식으로 호출하는 경우. 텍스트로는 깔끔하게 머지되지만 동작은 깨집니다. JS/TS와 Python은 import를 따라가 실제로 그 함수를 부르는 호출만 셉니다."],
          ["텍스트 충돌", "텍스트로 머지되지 않는 변경. git merge-tree로 찾고 체크아웃은 건드리지 않습니다."],
          ["같은 파일", "같은 파일의 다른 부분을 수정하는 경우. 참고용입니다."],
        ],
      },
      {
        name: "협업",
        items: [
          ["태스크 그래프", "목표를 태스크로 나누고, 에이전트에게 배정하고, 의존 관계를 정합니다. 태스크가 끝나면 바뀐 파일과 심볼을 담아 다음 에이전트에게 인계하고, 의존 태스크를 자동으로 시작할 수 있습니다."],
          ["지시 추가와 이어받기", "일하는 에이전트에게 처음부터 다시 시키지 않고 지시를 덧붙입니다(이번 턴이 끝난 뒤 또는 즉시 끼어들어). 막히거나 크레딧이 떨어진 에이전트의 작업, 태스크, 맥락을 다른 에이전트에게 넘깁니다."],
          ["구조화된 메시지", "에이전트는 Synapse MCP 서버로 서로 메시지를 보냅니다. 에이전트의 글은 지시가 아닌 정보로 전달되고, 지시처럼 읽히거나 비밀처럼 보이는 내용은 사람이 확인할 때까지 보류됩니다."],
          ["결정 로그", "승인된 결정은 모든 태스크 프롬프트에 들어갑니다. 결정을 관련 함수에 고정해 두면, 에이전트가 그 코드를 고치거나 내 브랜치에서 그 코드가 바뀔 때 알려 줍니다."],
          ["팀 모드", "여러 사람이 각자 에이전트를 두고 한 저장소에서 일할 때, 서버 없이 기존 git 원격 저장소로 진행 중인 작업을 공유하고 사람 사이의 충돌도 머지 전에 보여 줍니다. 기본값은 꺼짐입니다."],
        ],
      },
      {
        name: "리뷰",
        items: [
          ["개요 화면", "홈 탭을 열면 지금 내가 처리할 것(승인, 충돌, 멈춘 에이전트, 보류된 메시지, 결정, 리뷰)이 바로 처리할 버튼과 함께 보이고, 그 아래 모든 에이전트의 상태가 보입니다."],
          ["실시간 diff와 댓글", "에이전트가 일하는 동안 바뀌는 코드를 보고, 줄에 댓글을 달아 그대로 에이전트에게 전하거나 태스크로 만듭니다."],
          ["통합 리뷰", "모든 에이전트의 작업을 통합 워크트리에 머지하고, 합친 결과로 테스트를 돌리고, 하나의 diff를 본 뒤 한 번에 머지합니다. 테스트가 실패하거나 충돌이 남아 있으면 머지를 거부합니다(강제 머지는 가능)."],
        ],
      },
      {
        name: "인터페이스와 개인정보",
        items: [
          ["에디터와 CLI", "내장 확장(에이전트 목록, 홈 탭, 세 칸짜리 에이전트 상세, 에이전트별 에디터 마커, Problems 패널의 충돌, 상태 표시줄, 리뷰 패널)과 synapse CLI. 둘 다 같은 core API의 클라이언트입니다."],
          ["분리된 코어", "협업 로직은 에디터와 분리된 synapse-core에 있습니다. 별도 프로세스이고 자체 API를 가집니다."],
          ["텔레메트리 없음", "사용자에 대한 어떤 정보도 수집하지 않습니다. 크래시 보고서는 비밀을 지운 채 내 컴퓨터에만 남습니다. 내장 GitHub Copilot은 빌드에서 뺐습니다."],
        ],
      },
    ],
  },
  installPage: {
    title: "설치",
    lede: "Synapse는 아직 공개 베타 전입니다. 서명된 설치 파일은 공개 베타와 함께 나오고, 지금은 소스로 빌드합니다.",
    reqTitle: "필요한 것",
    req: [["Node.js", "22 이상"], ["git", "2.38 이상"], ["OS", "macOS, Linux, Windows"]],
    s1: "1. 소스 받고 빌드하기",
    s2: "2. API 키 없이 돌려 보기",
    s2note: "스크립트 에이전트 두 개가 작은 저장소에서 일합니다. 모델은 호출하지 않습니다.",
    s3: "3. CLI로 실제 에이전트 돌리기",
    s3note: "브랜치가 체크아웃된 git 저장소 안에서:",
    keys:
      "Claude는 ANTHROPIC_API_KEY(또는 Bedrock / Vertex AI 자격 증명)가 필요합니다. Anthropic 약관상 Agent SDK로 만든 도구는 Claude 구독 로그인을 제공할 수 없기 때문입니다. Codex는 OPENAI_API_KEY(또는 CODEX_API_KEY)가 필요합니다.",
    s3b: "또는: 내 Claude CLI로",
    s3bnote: "PATH에 claude가 있어야 합니다. 채팅 패널에서는 API 키가 필요하고, 터미널에서는 CLI 자체 로그인을 씁니다.",
    s4: "4. 에디터에서 쓰기",
    s4note:
      "개발 중에는 extensions/synapse-collab을 VS Code나 Code - OSS 빌드에서 확장으로 실행하면, 열린 저장소에 대해 synapse-core를 띄웁니다. Synapse IDE 자체를 빌드하려면:",
    s4after: "고정된 Code - OSS 태그를 받아 Synapse 패치를 적용하고, product.json을 합치고, 확장을 넣은 뒤 업스트림 빌드를 실행합니다.",
    s5: "5. 설정",
    s5note: "저장소 루트의 synapse.config.json(커밋용)과 .synapse/config.json(로컬 덮어쓰기):",
    next: "다음: 시작하기",
  },
  docsPage: {
    title: "문서",
    lede: "문서는 저장소에 있고, 여기서는 그것을 그대로 보여 줍니다.",
    onlyEn: "문서는 영어로만 있습니다.",
    edit: "GitHub에서 고치기",
    all: "전체 문서",
  },
  changelogPage: {
    title: "변경 기록",
    lede: "main에 머지된 모든 pull request, 최신순.",
  },
};

export const strings = { en, ko };
export const t = (lang: Lang) => strings[lang];
