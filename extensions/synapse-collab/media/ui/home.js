// @ts-check
// The home tab: what needs the person, every agent, tasks, team and getting
// started; then the project's tasks, decisions, messages and audit in full.
(function () {
  // eslint-disable-next-line no-undef
  const vscode = acquireVsCodeApi();
  const UI = /** @type {any} */ (window).SynapseUI;
  const { t, h, icon, button, dot, statusOf, statusEl, taskOf, lastLine, optionLabel, trText, trBlock, toAgents, useTranslation, planOf, progress, filesOf, fileCount, approvalText, conflictText, testsEl, diffstat, ago, guardedRender, forget } = UI;
  const root = /** @type {HTMLElement} */ (document.getElementById("root"));
  const saved = vscode.getState() || {};
  let section = saved.section || "overview";
  /** @type {any} */
  let msg = { state: null, connected: false };
  const post = (type, data = {}) => vscode.postMessage({ type, ...data });
  /**
   * Posts what goes on to agents: the named fields are shown in English to
   * check first when they are in another language. False when cancelled.
   */
  const postToAgents = async (type, data, fields) => {
    const r = await toAgents(Object.fromEntries(fields.map((k) => [k, data[k] || ""])));
    if (!r) return false;
    post(type, { ...data, ...r.fields, originals: r.originals });
    return true;
  };
  /** A form's fields, posted; once they are, the form (its `data-keep` prefix) starts over. */
  const submit = async (form, type, data, fields) => {
    if (!(await postToAgents(type, data, fields))) return;
    forget(form);
    update(true);
  };
  const cmd = (command, ...args) => vscode.postMessage({ type: "command", command, args });
  const go = (s) => {
    section = s;
    vscode.setState({ ...(vscode.getState() || {}), section });
    update(true);
  };
  const agentOf = (state, id) => state.agents.find((a) => a.id === id);
  const nameOf = (state, id) => (id === "human" ? t("you") : id === "all" ? t("allAgents") : (agentOf(state, id) || { name: id }).name);
  const colorOf = (state, id) => (agentOf(state, id) || {}).color || "var(--sy-idle)";

  function render() {
    root.replaceChildren();
    root.className = "home";
    const { state, connected } = msg;
    // While the core starts, the state from last time (marked); otherwise it is not running.
    if (!state || (!connected && !msg.starting)) {
      root.append(h("div", { class: "page" }, [h("div", { class: "empty" }, msg.starting ? [h("p", { class: "muted", role: "status" }, [t("core.starting")])] : [h("p", {}, [t("core.notRunning")]), button(t("core.start"), () => cmd("synapse.startCore"), "primary")])]));
      return;
    }
    const page = h("div", { class: "page" }, []);
    if (!connected) page.append(h("p", { class: "tiny muted", role: "status" }, [t("core.stale")]));
    const counts = {
      tasks: state.tasks.filter((x) => x.status === "review" || x.status === "in_progress").length,
      decisions: state.decisions.filter((d) => d.status === "proposed").length,
      messages: state.messages.filter((m) => m.status === "held").length,
      audit: state.audit.filter((e) => e.risky && e.outcome === "ran-unasked").length,
    };
    page.append(
      h("div", { class: "row wrap head" }, [
        h("div", { class: "grow" }, [
          h("h1", {}, [t("home")]),
          h("p", { class: "muted small" }, [[msg.repoName, state.baseRef, t("home.agents", state.agents.length)].join(" · ")]),
        ]),
        button(t("agents.new"), () => cmd("synapse.addAgent")),
        state.agents.length ? button(t("review.merge"), () => cmd("synapse.prepareReview")) : null,
        h("button", { class: "btn primary", onclick: () => go("tasks") }, [icon("plus", 14), t("task.new")]),
      ]),
      h(
        "nav",
        { class: "tabs", "aria-label": t("home") },
        [
          ["overview", t("home.overview"), 0],
          ["tasks", t("tasks"), counts.tasks],
          ["decisions", t("decisions"), counts.decisions],
          ["messages", t("messages"), counts.messages],
          ["audit", t("audit"), counts.audit],
        ].map(([id, label, n]) => h("button", { "aria-current": String(section === id), onclick: () => go(id) }, [label, n ? h("span", { class: "mono tiny muted" }, [String(n)]) : null])),
      ),
    );
    if (section === "tasks") renderTasks(page, state);
    else if (section === "decisions") renderDecisions(page, state);
    else if (section === "messages") renderMessages(page, state);
    else if (section === "audit") renderAudit(page, state);
    else renderOverview(page, state);
    root.append(page);
  }

  // ---------------------------------------------------------------------------
  // Overview

  function renderOverview(page, state) {
    const alerts = state.alerts || [];
    const needs = h("section", { class: "col", "aria-labelledby": "h-needs" }, [
      h("h2", { id: "h-needs", class: "row" }, [t("status.needs"), alerts.length ? h("span", { class: "count" }, [String(alerts.length)]) : null]),
    ]);
    if (!alerts.length) needs.append(h("p", { class: "muted small" }, [t("needs.none")]));
    for (const a of alerts) needs.append(alertCard(a, state));
    page.append(needs);

    const agents = h("section", { class: "col", "aria-labelledby": "h-agents" }, [h("h2", { id: "h-agents" }, [t("agents")])]);
    if (!state.agents.length) {
      agents.append(h("div", { class: "card card-pad col" }, [h("p", { class: "small fg2" }, [t("agents.intro")]), h("div", {}, [button(t("agents.new"), () => cmd("synapse.addAgent"), "primary")])]));
    } else {
      const grid = h("div", { class: "agent-grid" }, []);
      for (const a of state.agents) grid.append(agentCard(a, state));
      agents.append(grid);
    }
    page.append(agents);

    const queue = queueSection(state);
    if (queue) page.append(queue);

    const lower = h("div", { class: "lower" }, []);
    lower.append(tasksSummary(state));
    const side = h("div", { class: "col gap-lg" }, []);
    const team = teamSummary(state);
    if (team) side.append(team);
    const start = checklist(state);
    if (start) side.append(start);
    if (side.childElementCount) lower.append(side);
    page.append(lower);
  }

  const KIND = {
    approval: ["terminal", "needs"],
    conflict: ["alert", "error"],
    "agent-error": ["alert", "error"],
    "held-message": ["message", "needs"],
    "proposed-decision": ["decision", "info"],
    "stale-decision": ["pin", "needs"],
    "task-review": ["checkCircle", "review"],
    "risky-command": ["shield", "error"],
    "team-claim": ["users", "info"],
    "tests-failed": ["alert", "error"],
    "plan-review": ["task", "needs"],
    "goal-split": ["list", "info"],
    "queue-failed": ["merge", "error"],
    "usage-limit": ["alert", "needs"],
  };

  /** The alert's title in the person's language, built from state; the core's English title if the item is gone. */
  function alertTitle(a, state) {
    const where = (c) => (c.symbol ? `${c.path} › ${c.symbol}` : c.path);
    switch (a.kind) {
      case "approval": {
        const ap = state.approvals.find((x) => x.id === a.ref);
        return ap ? t("alert.approval", nameOf(state, ap.agentId), ap.title) : a.title;
      }
      case "conflict": {
        const c = state.conflicts.find((x) => x.id === a.ref);
        if (!c) return a.title;
        if (c.kind === "decision") return t("alert.conflictDecision", c.decisionId || "");
        if (c.kind === "combined-tests") return t("alert.combined", c.agents.map((id) => nameOf(state, id)).join(t("cf.and")));
        const kind = t(`conflict.${c.kind}`);
        return t("alert.conflict", kind === `conflict.${c.kind}` ? c.kind : kind, where(c));
      }
      case "agent-error": {
        const ag = agentOf(state, a.ref);
        return ag ? t("alert.agentError", ag.name) : a.title;
      }
      case "held-message": {
        const m = state.messages.find((x) => x.id === a.ref);
        return m ? t("alert.held", nameOf(state, m.from), trText(m.subject)) : a.title;
      }
      case "proposed-decision": {
        const d = state.decisions.find((x) => x.id === a.ref);
        if (!d) return a.title;
        return d.author === "human" ? t("alert.proposedByYou", d.id, trText(d.title)) : t("alert.proposed", nameOf(state, d.author), d.id, trText(d.title));
      }
      case "stale-decision":
        return t("alert.stale", a.ref);
      case "task-review": {
        const x = state.tasks.find((y) => y.id === a.ref);
        return x ? t("alert.review", x.id, trText(x.title)) : a.title;
      }
      case "risky-command": {
        const n = Number((a.title.match(/^\d+/) || ["0"])[0]);
        return n ? t("alert.risky", n) : a.title;
      }
      case "queue-failed": {
        const e = (state.mergeQueue || []).find((y) => y.id === a.ref);
        return e ? t("alert.queueFailed", nameOf(state, e.agentId)) : a.title;
      }
      case "goal-split": {
        const g = (state.goals || []).find((y) => y.id === a.ref);
        if (!g) return a.title;
        return g.status === "proposed" ? t("alert.goalProposed", nameOf(state, g.agentId), g.tasks.length) : t("alert.goalFailed", nameOf(state, g.agentId));
      }
      case "plan-review": {
        const x = state.tasks.find((y) => y.id === a.ref);
        return x ? t("alert.planReview", x.id, trText(x.title)) : a.title;
      }
      case "tests-failed": {
        const ag = agentOf(state, a.ref);
        return ag ? t("alert.testsFailed", ag.name) : a.title;
      }
      case "usage-limit": {
        const ag = agentOf(state, a.ref);
        return ag ? t("alert.usageLimit", ag.name) : a.title;
      }
      case "team-claim": {
        const c = (state.team?.claimsOnMe || []).find((x) => x.id === a.ref);
        if (!c) return a.title;
        const own = nameOf(state, c.agent.slice(c.agent.indexOf("/") + 1));
        return c.task ? t("alert.claimTask", c.by, own, c.task) : t("alert.claim", c.by, own);
      }
      default:
        return a.title;
    }
  }

  function alertCard(a, state) {
    const [ic, tone] = KIND[a.kind] || ["alert", "info"];
    const agent = a.agentId ? agentOf(state, a.agentId) : undefined;
    const ap = a.kind === "approval" ? state.approvals.find((x) => x.id === a.ref) : undefined;
    return h("div", { class: "card card-pad alert" }, [
      h("span", { class: `tile ${tone}`, "aria-hidden": "true" }, [icon(ic)]),
      h("div", { class: "grow col tight" }, [
        h("div", { class: "strong" }, [alertTitle(a, state)]),
        ap && ap.detail ? h("code", { class: "code-block clamp" }, [approvalText(ap)]) : a.detail ? h("div", { class: "small fg2 clamp" }, [alertDetail(a, state)]) : null,
        agent ? h("div", { class: "row tiny muted" }, [dot(agent, "sm"), agent.name, a.at ? ` · ${ago(a.at)}` : ""]) : null,
      ]),
      h("div", { class: "row wrap actions" }, alertActions(a, state, ap)),
    ]);
  }

  /** The merge queue: what waits, what is merging, what failed and why. */
  function queueSection(state) {
    const entries = (state.mergeQueue || []).filter((e) => e.status !== "removed").sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const shown = entries.filter((e) => e.status !== "merged").concat(entries.filter((e) => e.status === "merged").slice(-3));
    if (!shown.length) return null;
    return h("section", { class: "col", "aria-labelledby": "h-queue" }, [
      h("h2", { id: "h-queue" }, [t("queue.title")]),
      h(
        "div",
        { class: "card rows" },
        shown.map((e) => {
          const task = e.taskId ? state.tasks.find((x) => x.id === e.taskId) : undefined;
          const cls = e.status === "merged" ? "review" : e.status === "failed" ? "error" : e.status === "merging" ? "needs" : "todo";
          return h("div", { class: "col tight trow" }, [
            h("div", { class: "row" }, [
              h("span", { class: `pill ${cls}` }, [t(`queue.${e.status}`)]),
              dot(agentOf(state, e.agentId) || colorOf(state, e.agentId), "sm"),
              h("span", { class: "strong" }, [nameOf(state, e.agentId)]),
              h("span", { class: "ell grow fg2" }, [task ? trText(task.title) : ""]),
              e.status === "failed" ? button(t("queue.retry"), () => post("queueRetry", { id: e.id }), "sm") : null,
              e.status === "queued" || e.status === "failed" ? button(t("queue.remove"), () => post("queueRemove", { id: e.id }), "ghost sm") : null,
            ]),
            e.status === "failed" && e.error ? h("pre", { class: "code-block clamp small" }, [e.error]) : null,
          ]);
        }),
      ),
    ]);
  }

  /** Conflicts read in the person's language; other details are the core's. */
  function alertDetail(a, state) {
    if (a.kind === "tests-failed") return h("code", { class: "pre" }, [a.detail || ""]);
    if (a.kind === "usage-limit") {
      // What the agent said (as it said it), then when its work was last saved, in the person's language.
      const ag = agentOf(state, a.ref);
      const u = ag && ag.usageLimit;
      if (!u) return a.detail;
      return [u.detail, u.savedAt ? ` · ${t("alert.usageLimitSaved", ago(u.savedAt))}` : "", ` · ${t("alert.usageLimitHint")}`].join("");
    }
    if (a.kind !== "conflict") return a.detail;
    const c = state.conflicts.find((x) => x.id === a.ref);
    return c ? conflictText(c, (id) => nameOf(state, id)) : a.detail;
  }

  /** Who can be told about a conflict: your agents in it, not the one whose change the others must follow. */
  function tellable(c) {
    const local = c.agents.filter((id) => !id.startsWith("@"));
    return c.kind === "signature-change" && c.signature ? local.filter((id) => id !== c.signature.owner) : local;
  }
  const told = new Set();

  function alertActions(a, state, ap) {
    switch (a.kind) {
      case "approval":
        return ap ? ap.options.map((o) => button(optionLabel(o), () => post("approve", { id: ap.id, optionId: o.optionId }), o.kind === "allow_once" ? "primary" : o.kind.startsWith("allow") ? "" : "ghost")) : [];
      case "conflict": {
        const c = state.conflicts.find((x) => x.id === a.ref);
        const first = c && c.agents.find((id) => !id.startsWith("@"));
        return [
          first ? button(t("needs.openLive"), () => post("select", { id: first, show: "diff" }), "primary") : null,
          ...(c ? tellable(c) : []).map((id) => {
            const key = `${c.id}:${id}`;
            return button(told.has(key) ? t("needs.told", nameOf(state, id)) : t("needs.tell", nameOf(state, id)), () => {
              told.add(key);
              post("tellConflict", { id: c.id, agentId: id });
              update(true);
            }, "", { disabled: told.has(key) || undefined });
          }),
          c && c.path ? button(t("needs.openFile"), () => post("openFile", { path: c.path }), "ghost") : null,
        ];
      }
      case "agent-error":
        return [button(t("needs.restart"), () => cmd("synapse.restartAgent", a.ref), "primary"), button(t("needs.handOff"), () => cmd("synapse.takeover", a.ref))];
      case "usage-limit":
        return [button(t("needs.handOff"), () => cmd("synapse.takeover", a.ref), "primary"), button(t("needs.seeOutput"), () => post("select", { id: a.ref }), "ghost")];
      case "held-message":
        return [button(t("needs.release"), () => post("messageAction", { id: a.ref, action: "release" })), button(t("needs.reject"), () => post("messageAction", { id: a.ref, action: "reject" }), "primary"), button(t("needs.details"), () => go("messages"), "ghost")];
      case "proposed-decision":
        return [button(t("needs.accept"), () => post("decisionAction", { id: a.ref, status: "accepted" }), "primary"), button(t("needs.reject"), () => post("decisionAction", { id: a.ref, status: "rejected" }))];
      case "stale-decision":
        return [button(t("needs.stillHolds"), () => post("decisionRepin", { id: a.ref }), "primary"), button(t("needs.details"), () => go("decisions"), "ghost")];
      case "task-review":
        return [
          a.agentId ? button(t("queue.add"), () => post("queueAdd", { agentId: a.agentId, taskId: a.ref }), "primary", { title: t("queue.addHint") }) : null,
          button(t("review.merge"), () => cmd("synapse.prepareReview")),
          a.agentId ? button(t("needs.seeChanges"), () => post("select", { id: a.agentId, show: "diff" })) : null,
          button(t("needs.markDone"), () => post("taskAction", { id: a.ref, action: "done" }), "ghost"),
        ];
      case "risky-command":
        return [button(t("needs.details"), () => go("audit"))];
      case "queue-failed":
        return [button(t("queue.retry"), () => post("queueRetry", { id: a.ref }), "primary"), a.agentId ? button(t("needs.seeChanges"), () => post("select", { id: a.agentId, show: "diff" })) : null, button(t("queue.remove"), () => post("queueRemove", { id: a.ref }), "ghost")];
      case "goal-split":
        return [button(t("goal.review"), () => go("tasks"), "primary"), button(t("goal.discard"), () => post("discardGoal", { id: a.ref }), "ghost")];
      case "plan-review":
        return [button(t("plan.review"), () => go("tasks"), "primary"), button(t("plan.approveAsIs"), () => post("approvePlan", { id: a.ref }))];
      case "tests-failed":
        return [button(t("needs.seeOutput"), () => post("select", { id: a.ref, show: "tests" }), "primary"), button(t("tests.runAgain"), () => post("runTests", { id: a.ref }))];
      case "team-claim":
        return [button(t("needs.resetMine"), () => cmd("synapse.resetAgent", a.agentId)), button(t("needs.dismiss"), () => post("teamDismiss", { id: a.ref }), "ghost")];
      default:
        return [];
    }
  }

  function agentCard(a, state) {
    const st = statusOf(a, state);
    const { title } = taskOf(a, state);
    const plan = planOf(a);
    const { files, add, del } = filesOf(a, state);
    // A working agent's last line changes as it writes: translated once it settles.
    const last = a.status === "working" ? lastLine(a.lastMessage) : trText(lastLine(a.lastMessage));
    return h(
      "button",
      { class: "card agent-card", "aria-current": String(a.id === msg.selected), onclick: () => post("select", { id: a.id, show: "detail" }), oncontextmenu: (e) => (e.preventDefault(), cmd("synapse.agentMenu", a.id)) },
      [
        h("span", { class: "row" }, [dot(a), h("span", { class: "strong" }, [a.name]), h("span", { class: "tiny muted ell" }, [a.agentInfo?.name || a.preset || ""]), h("span", { class: "spacer" }), statusEl(st)]),
        h("span", { class: "ell" }, [title || h("span", { class: "muted" }, [t("agents.noTask")])]),
        plan.total ? h("span", { class: "row" }, [h("span", { class: "tiny muted" }, [t("plan")]), progress(plan.done, plan.total, a.color)]) : null,
        last ? h("span", { class: "small fg2 ell" }, [last.slice(0, 160)]) : null,
        h("span", { class: "row tiny muted" }, [files.length ? [fileCount(files.length), " · ", diffstat(add, del)] : t("agents.noChanges"), h("span", { class: "spacer" }), testsEl(a)]),
      ],
    );
  }

  function tasksSummary(state) {
    const order = { review: 0, in_progress: 1, todo: 2, failed: 3, done: 4 };
    const list = [...state.tasks].filter((x) => x.status !== "done").sort((a, b) => order[a.status] - order[b.status]).slice(0, 7);
    const sec = h("section", { class: "col grow2", "aria-labelledby": "h-tasks" }, [
      h("h2", { id: "h-tasks", class: "row" }, [t("tasks"), h("span", { class: "spacer" }), h("button", { class: "link", onclick: () => go("tasks") }, [t("tasks.all")])]),
    ]);
    if (!list.length) {
      sec.append(h("div", { class: "card card-pad small fg2" }, [t("tasks.intro")]));
      return sec;
    }
    sec.append(
      h(
        "div",
        { class: "card rows" },
        list.map((x) =>
          h("div", { class: "row trow" }, [
            taskPill(x),
            h("span", { class: "ell grow" }, [trText(x.title)]),
            h("span", { class: "row tiny fg2" }, [x.agentId ? [dot(agentOf(state, x.agentId) || colorOf(state, x.agentId), "sm"), nameOf(state, x.agentId)] : t("tasks.unassigned")]),
          ]),
        ),
      ),
    );
    return sec;
  }

  function taskPill(x) {
    const cls = x.status === "review" ? "review" : x.status === "failed" ? "error" : x.status === "todo" ? "todo" : x.status === "done" ? "" : "";
    if (x.plan && x.plan.state === "proposed") return h("span", { class: "pill needs" }, [t("ts.plan")]);
    const label = x.blocked && x.status === "todo" ? t("ts.blocked") : t(`ts.${x.status}`);
    return h("span", { class: `pill ${cls}` }, [label]);
  }

  function teamSummary(state) {
    const team = state.team;
    if (!team || !team.enabled) return null;
    const sec = h("section", { class: "col", "aria-labelledby": "h-team" }, [
      h("h2", { id: "h-team", class: "row" }, [t("team"), h("span", { class: "spacer" }), h("button", { class: "link", onclick: () => post("teamSync") }, [t("team.sync")])]),
    ]);
    const card = h("div", { class: "card card-pad col" }, [
      h("div", { class: "tiny muted" }, [
        t("team.youAre", team.person) + (team.role === "viewer" ? ` (${t("team.viewer")})` : "") + " · " + (team.lastSync ? t("team.synced", ago(team.lastSync)) : t("team.notSynced")),
      ]),
    ]);
    if (team.error) card.append(h("div", { class: "tiny error-text" }, [team.error]));
    if (!team.peers.length) card.append(h("div", { class: "small muted" }, [t("team.noPeers")]));
    for (const p of team.peers) {
      card.append(h("div", { class: "row small" }, [h("span", { class: "avatar", "aria-hidden": "true" }, [p.person.slice(0, 1).toUpperCase()]), h("strong", {}, [p.person]), p.stale ? h("span", { class: "tiny muted" }, [t("team.stale")]) : null]));
      for (const a of p.agents) {
        card.append(
          h("div", { class: "row small indent2" }, [
            dot(a, "sm"),
            h("span", { class: "ell grow fg2" }, [`${a.name.replace(/ \([^)]*\)$/, "")}${a.task ? ` · ${a.task}` : ""}`]),
            a.claimedBy ? h("span", { class: "tiny muted" }, [t("team.continuedBy", a.claimedBy)]) : null,
            team.role === "editor" && a.files.length && !a.claimedBy ? h("button", { class: "link", onclick: () => cmd("synapse.teamAdopt", a.id) }, [t("team.continue")]) : null,
          ]),
        );
      }
    }
    sec.append(card);
    return sec;
  }

  function checklist(state) {
    if (msg.checklistDismissed) return null;
    const merged = (state.reviews || []).some((r) => r.status === "merged");
    const items = [
      [t("start.repo"), true, null],
      [t("start.agent"), state.agents.length > 0, () => cmd("synapse.addAgent")],
      [t("start.task"), state.tasks.length > 0, () => go("tasks")],
      [t("start.review"), merged, () => cmd("synapse.prepareReview")],
      [t("start.team"), !!(state.team && state.team.enabled), () => cmd("synapse.enableTeam")],
    ];
    const done = items.filter((i) => i[1]).length;
    if (done === items.length) return null;
    return h("section", { class: "col", "aria-labelledby": "h-start" }, [
      h("h2", { id: "h-start", class: "row" }, [t("start"), h("span", { class: "spacer" }), h("span", { class: "mono tiny muted" }, [`${done}/${items.length}`]), h("button", { class: "link", onclick: () => post("dismissChecklist") }, [t("start.hide")])]),
      h(
        "div",
        { class: "card rows" },
        items.map(([label, ok, act]) =>
          h("div", { class: `row trow${ok ? " muted" : ""}` }, [
            ok ? h("span", { class: "add" }, [icon("check", 14, t("plan.done"))]) : icon("circle", 14),
            h("span", { class: "grow" }, [label]),
            !ok && act ? h("button", { class: "link", onclick: act }, [t("start.do")]) : null,
          ]),
        ),
      ),
    ]);
  }

  // ---------------------------------------------------------------------------
  // Tasks

  /** Split a goal with an agent: the form, then each proposal to edit and accept. */
  function renderGoals(page, state) {
    const goal = /** @type {HTMLTextAreaElement} */ (h("textarea", { "data-keep": "goal:text", rows: 2, placeholder: t("goal.ph"), "aria-label": t("goal.label") }));
    const running = state.agents.filter((a) => a.status === "idle");
    const who = /** @type {HTMLSelectElement} */ (h("select", { "data-keep": "goal:agent", "aria-label": t("goal.agent") }, running.map((a) => h("option", { value: a.id }, [a.name]))));
    page.append(
      h("details", { class: "card card-pad form", "data-keep": "goal:form", open: (state.goals || []).some((g) => g.status === "proposed") || undefined }, [
        h("summary", { class: "strong" }, [t("goal.title")]),
        h("div", { class: "col" }, [
          h("p", { class: "small fg2" }, [t("goal.intro")]),
          goal,
          h("div", { class: "row wrap" }, [
            h("span", { class: "small muted" }, [t("goal.agent")]),
            running.length ? h("div", { style: { width: "180px" } }, [who]) : h("span", { class: "small muted" }, [t("goal.noIdle")]),
            button(t("goal.split"), () => (goal.value.trim() && who.value ? submit("goal:", "splitGoal", { goal: goal.value, agentId: who.value }, ["goal"]) : goal.focus()), "primary", { "data-keep": "goal:send", disabled: !running.length || undefined }),
          ]),
        ]),
      ]),
    );
    for (const g of (state.goals || []).filter((x) => x.status === "splitting" || x.status === "proposed" || x.status === "failed")) page.append(goalCard(g, state));
  }

  function goalCard(g, state) {
    const head = h("div", { class: "row" }, [dot(agentOf(state, g.agentId) || colorOf(state, g.agentId), "sm"), h("span", { class: "strong grow ell" }, [g.goal]), h("button", { class: "link", onclick: () => post("discardGoal", { id: g.id }) }, [t("goal.discard")])]);
    if (g.status === "splitting") return h("div", { class: "card card-pad col" }, [head, h("div", { class: "row small muted" }, [h("span", { class: "dot sm pulse", style: { background: "var(--sy-working)" } }), t("goal.splitting", nameOf(state, g.agentId))])]);
    if (g.status === "failed") return h("div", { class: "card card-pad col" }, [head, h("div", { class: "small error-text" }, [t("goal.failed", g.error || "")])]);
    const rows = g.tasks.map((x) => {
      const key = `split:${g.id}:${x.key}`;
      const keep = /** @type {HTMLInputElement} */ (h("input", { "data-keep": `${key}:keep`, type: "checkbox", checked: true, "aria-label": t("goal.keep") }));
      const shownTitle = trText(x.title);
      const title = /** @type {HTMLInputElement} */ (h("input", { "data-keep": `${key}:title`, value: shownTitle, "aria-label": t("task.title") }));
      const agent = /** @type {HTMLSelectElement} */ (h("select", { "data-keep": `${key}:agent`, "aria-label": t("agent") }, [h("option", { value: "" }, [t("tasks.unassigned")]), ...state.agents.map((a) => h("option", { value: a.id, selected: a.id === x.agentId || undefined }, [a.name]))]));
      const el = h("div", { class: "goal-row" }, [
        keep,
        h("div", { class: "col tight grow" }, [
          title,
          x.description ? h("div", { class: "tiny fg2 clamp" }, [trText(x.description)]) : null,
          h("div", { class: "tiny muted" }, [[x.dependsOn.length ? t("goal.after", x.dependsOn.map((d) => trText((g.tasks.find((y) => y.key === d) || { title: d }).title)).join(", ")) : "", x.scope.length ? t("task.scopeIs", x.scope.join(", ")) : ""].filter(Boolean).join(" · ")]),
        ]),
        h("div", { style: { width: "150px" } }, [agent]),
      ]);
      // Unchanged titles go back as the agent wrote them; changed ones are the person's text.
      return { el, value: () => (keep.checked ? { ...x, title: title.value.trim() && title.value !== shownTitle ? title.value.trim() : x.title, agentId: agent.value || undefined } : undefined) };
    });
    const auto = /** @type {HTMLInputElement} */ (h("input", { type: "checkbox", id: `auto-${g.id}`, "data-keep": `split:${g.id}:auto` }));
    const planFirst = /** @type {HTMLInputElement} */ (h("input", { type: "checkbox", id: `plan-${g.id}`, "data-keep": `split:${g.id}:plan` }));
    return h("div", { class: "card card-pad col goal" }, [
      head,
      h("div", { class: "small st-needs" }, [t("goal.proposed", nameOf(state, g.agentId), g.tasks.length)]),
      ...rows.map((r) => r.el),
      h("div", { class: "row wrap" }, [
        h("label", { class: "row small", for: `auto-${g.id}` }, [auto, t("task.autoStart")]),
        h("label", { class: "row small", for: `plan-${g.id}` }, [planFirst, t("task.planFirst")]),
        h("span", { class: "spacer" }),
        button(t("goal.accept"), async () => {
          const tasks = rows.map((r) => r.value()).filter(Boolean);
          const kept = new Set(tasks.map((x) => x.key));
          const titles = await toAgents(Object.fromEntries(tasks.map((x) => [x.key, x.title])));
          if (!titles) return;
          post("acceptGoal", { id: g.id, tasks: tasks.map((x) => ({ ...x, title: titles.fields[x.key] || x.title, dependsOn: x.dependsOn.filter((d) => kept.has(d)) })), autoStart: auto.checked, planFirst: planFirst.checked });
          forget(`split:${g.id}:`);
        }, "primary", { "data-keep": `split:${g.id}:send` }),
      ]),
    ]);
  }

  function renderTasks(page, state) {
    renderGoals(page, state);
    const title = /** @type {HTMLInputElement} */ (h("input", { "data-keep": "task:title", placeholder: t("task.titlePh"), "aria-label": t("task.title") }));
    const desc = /** @type {HTMLTextAreaElement} */ (h("textarea", { "data-keep": "task:desc", rows: 2, placeholder: t("task.descPh"), "aria-label": t("task.desc") }));
    const agent = /** @type {HTMLSelectElement} */ (h("select", { "data-keep": "task:agent", "aria-label": t("agent") }, [h("option", { value: "" }, [t("tasks.unassigned")]), ...state.agents.map((a) => h("option", { value: a.id }, [a.name]))]));
    const deps = /** @type {HTMLSelectElement} */ (h("select", { "data-keep": "task:deps", multiple: true, size: Math.min(4, Math.max(2, state.tasks.length)), "aria-label": t("task.dependsOn") }, state.tasks.map((x) => h("option", { value: x.id }, [`${x.id} ${x.title}`]))));
    const scope = /** @type {HTMLInputElement} */ (h("input", { "data-keep": "task:scope", placeholder: t("task.scopePh"), "aria-label": t("task.scope") }));
    const auto = /** @type {HTMLInputElement} */ (h("input", { type: "checkbox", id: "auto", "data-keep": "task:auto" }));
    const planFirst = /** @type {HTMLInputElement} */ (h("input", { type: "checkbox", id: "planFirst", "data-keep": "task:plan" }));
    page.append(
      h("details", { class: "card card-pad form", "data-keep": "task:form", open: state.tasks.length === 0 || undefined }, [
        h("summary", { class: "strong" }, [t("task.new")]),
        h("div", { class: "col" }, [
          title,
          desc,
          h("div", { class: "row wrap" }, [h("span", { class: "small muted" }, [t("agent")]), h("div", { style: { width: "180px" } }, [agent]), h("label", { class: "row small", for: "auto" }, [auto, t("task.autoStart")]), h("label", { class: "row small", for: "planFirst", title: t("task.planFirstHint") }, [planFirst, t("task.planFirst")])]),
          state.tasks.length ? h("div", { class: "col tight" }, [h("span", { class: "small muted" }, [t("task.dependsOnHint")]), deps]) : null,
          scope,
          h("div", {}, [
            button(
              t("task.create"),
              async () => {
                if (!title.value.trim()) return title.focus();
                await submit("task:", "createTask", { title: title.value, description: desc.value, agentId: agent.value || undefined, dependsOn: [...deps.selectedOptions].map((o) => o.value), scope: scope.value.split(",").map((x) => x.trim()).filter(Boolean), autoStart: auto.checked, planFirst: planFirst.checked || undefined }, ["title", "description"]);
              },
              "primary",
              { "data-keep": "task:send" },
            ),
          ]),
        ]),
      ]),
    );
    if (!state.tasks.length) {
      page.append(h("p", { class: "muted small" }, [t("tasks.intro")]));
      return;
    }
    const order = { review: 0, in_progress: 1, todo: 2, failed: 3, done: 4 };
    const list = h("div", { class: "col" }, []);
    for (const x of [...state.tasks].sort((a, b) => order[a.status] - order[b.status] || a.id.localeCompare(b.id, undefined, { numeric: true }))) {
      const actions = [];
      if ((x.status === "todo" || x.status === "failed" || x.status === "review") && !x.blocked && x.agentId) actions.push(button(x.status === "todo" ? t("task.start") : t("task.runAgain"), () => post("taskAction", { id: x.id, action: "start" }), x.status === "todo" ? "primary sm" : "sm"));
      if (x.status === "review" && !(x.plan && x.plan.state === "proposed")) {
        if (x.agentId && !(state.mergeQueue || []).some((e) => e.agentId === x.agentId && (e.status === "queued" || e.status === "merging"))) actions.push(button(t("queue.add"), () => post("queueAdd", { agentId: x.agentId, taskId: x.id }), "primary sm", { title: t("queue.addHint") }));
        actions.push(button(t("task.done"), () => post("taskAction", { id: x.id, action: "done" }), "sm"), button(t("task.failed"), () => post("taskAction", { id: x.id, action: "failed" }), "sm"));
      }
      if (x.status === "in_progress") actions.push(button(t("task.markFailed"), () => post("taskAction", { id: x.id, action: "failed" }), "sm"));
      if (x.status === "done" || x.status === "failed") actions.push(button(t("task.reopen"), () => post("taskAction", { id: x.id, action: "todo" }), "sm"));
      if (x.status !== "in_progress") actions.push(button(t("task.remove"), () => post("taskAction", { id: x.id, action: "remove" }), "ghost sm"));
      list.append(
        h("div", { class: "card card-pad col tight" }, [
          h("div", { class: "row" }, [taskPill(x), h("span", { class: "strong ell grow" }, [`${x.id} · ${trText(x.title)}`]), x.autoStart ? h("span", { class: "tag", title: t("task.autoHint") }, [t("task.auto")]) : null]),
          h("div", { class: "row tiny fg2 wrap" }, [
            x.agentId ? [dot(agentOf(state, x.agentId) || colorOf(state, x.agentId), "sm"), nameOf(state, x.agentId)] : t("tasks.unassigned"),
            x.dependsOn.length ? ` · ${t("task.after", x.dependsOn.join(", "))}` : "",
            x.scope.length ? ` · ${t("task.scopeIs", x.scope.join(", "))}` : "",
          ]),
          x.description ? h("div", { class: "small pre fg2" }, [trText(x.description)]) : null,
          x.outOfScope && x.outOfScope.length ? h("div", { class: "small error-text" }, [t("task.outOfScope", x.outOfScope.join(", "))]) : null,
          planBlock(x),
          x.summary ? h("details", { "data-keep": `summary:${x.id}` }, [h("summary", { class: "small" }, [t("task.summary")]), h("div", { class: "small pre" }, [x.summary])]) : null,
          actions.length ? h("div", { class: "row wrap" }, actions) : null,
        ]),
      );
    }
    page.append(list);
  }

  /** A plan-first task's plan: being drafted, waiting for approval (editable), or approved. */
  function planBlock(x) {
    const p = x.plan;
    if (!p) return x.planFirst ? h("div", { class: "tiny muted" }, [t("plan.firstNote")]) : null;
    if (p.state === "drafting") return h("div", { class: "row small muted" }, [h("span", { class: "dot sm pulse", style: { background: "var(--sy-working)" } }), t("plan.drafting")]);
    if (p.state === "approved") return h("details", { "data-keep": `approved:${x.id}` }, [h("summary", { class: "small" }, [t("plan.approved")]), trBlock(p.text || "", (shown) => h("div", { class: "small pre fg2" }, [shown]))]);
    const shownPlan = trText(p.text || "");
    // By round: an edit of one plan is not put into the next.
    const key = `plan:${x.id}:${p.rounds}`;
    const text = /** @type {HTMLTextAreaElement} */ (h("textarea", { "data-keep": `${key}:text`, rows: Math.min(10, shownPlan.split("\n").length + 1), "aria-label": t("plan.edit") }, [shownPlan]));
    const feedback = /** @type {HTMLInputElement} */ (h("input", { "data-keep": `${key}:feedback`, placeholder: t("plan.feedbackPh"), "aria-label": t("plan.feedback") }));
    return h("div", { class: "plan-review col" }, [
      h("div", { class: "row small strong st-needs" }, [icon("task", 14), p.rounds > 1 ? t("plan.proposedAgain", p.rounds) : t("plan.proposed")]),
      p.changedFiles ? h("div", { class: "small error-text" }, [t("plan.changedFiles")]) : null,
      text,
      h("div", { class: "row wrap" }, [
        // Unchanged, the plan goes back as the agent wrote it; edited, it is the person's text.
        button(t("plan.approve"), () => (text.value === shownPlan ? post("approvePlan", { id: x.id }) : postToAgents("approvePlan", { id: x.id, plan: text.value }, ["plan"])), "primary sm", { "data-keep": `${key}:approve` }),
        h("div", { class: "grow", style: { minWidth: "200px" } }, [feedback]),
        button(t("plan.revise"), () => feedback.value.trim() ? postToAgents("revisePlan", { id: x.id, feedback: feedback.value }, ["feedback"]) : feedback.focus(), "sm", { "data-keep": `${key}:revise` }),
      ]),
    ]);
  }

  // ---------------------------------------------------------------------------
  // Decisions

  function renderDecisions(page, state) {
    const title = /** @type {HTMLInputElement} */ (h("input", { "data-keep": "dec:title", placeholder: t("dec.titlePh"), "aria-label": t("dec.title") }));
    const decision = /** @type {HTMLTextAreaElement} */ (h("textarea", { "data-keep": "dec:text", rows: 2, placeholder: t("dec.textPh"), "aria-label": t("dec.text") }));
    const rationale = /** @type {HTMLInputElement} */ (h("input", { "data-keep": "dec:why", placeholder: t("dec.whyPh"), "aria-label": t("dec.why") }));
    const pins = /** @type {HTMLInputElement} */ (h("input", { "data-keep": "dec:pins", placeholder: t("dec.pinsPh"), "aria-label": t("dec.pins") }));
    page.append(
      h("details", { class: "card card-pad form", "data-keep": "dec:form", open: state.decisions.length === 0 || undefined }, [
        h("summary", { class: "strong" }, [t("dec.new")]),
        h("div", { class: "col" }, [
          title,
          decision,
          rationale,
          pins,
          h("p", { class: "tiny muted" }, [t("dec.pinHint")]),
          h("div", {}, [button(t("dec.add"), () => title.value.trim() && decision.value.trim() && submit("dec:", "addDecision", { title: title.value, decision: decision.value, rationale: rationale.value, pins: pins.value }, ["title", "decision", "rationale"]), "primary", { "data-keep": "dec:send" })]),
        ]),
      ]),
    );
    if (!state.decisions.length) page.append(h("p", { class: "muted small" }, [t("dec.intro")]));
    const order = { proposed: 0, accepted: 1, superseded: 2, rejected: 3 };
    for (const d of [...state.decisions].sort((a, b) => order[a.status] - order[b.status] || a.id.localeCompare(b.id, undefined, { numeric: true }))) {
      const anchors = d.anchors || [];
      const stale = anchors.filter((x) => x.state !== "current");
      page.append(
        h("div", { class: "card card-pad col tight" }, [
          h("div", { class: "row" }, [h("span", { class: `pill ${d.status === "proposed" ? "needs" : d.status === "accepted" ? "" : "todo"}` }, [t(`dec.${d.status}`)]), h("span", { class: "strong grow" }, [`${d.id} · ${trText(d.title)}`])]),
          h("div", {}, [trText(d.decision)]),
          d.rationale ? h("div", { class: "small fg2" }, [t("dec.whyIs", trText(d.rationale))]) : null,
          ...anchors.map((x) =>
            h("div", { class: "row small" }, [
              icon("pin", 13),
              h("button", { class: "link mono", onclick: () => post("openFile", { path: x.path }) }, [x.symbol ? `${x.path} › ${x.symbol}` : x.path]),
              x.state === "changed" ? h("span", { class: "pill needs" }, [t("dec.changed")]) : x.state === "missing" ? h("span", { class: "pill needs" }, [t("dec.missing")]) : null,
              h("button", { class: "link", onclick: () => post("decisionUnpin", { id: d.id, path: x.path, symbol: x.symbol }) }, [t("dec.unpin")]),
            ]),
          ),
          stale.length && d.status === "accepted"
            ? h("div", { class: "row wrap small" }, [t("dec.staleAsk"), button(t("needs.stillHolds"), () => post("decisionRepin", { id: d.id }), "primary sm"), button(t("dec.supersede"), () => post("decisionAction", { id: d.id, status: "superseded" }), "sm")])
            : null,
          h("div", { class: "tiny muted" }, [t("dec.by", nameOf(state, d.author)), d.supersedes ? ` · ${t("dec.supersedes", d.supersedes)}` : ""]),
          d.status === "proposed" ? h("div", { class: "row" }, [button(t("needs.accept"), () => post("decisionAction", { id: d.id, status: "accepted" }), "primary sm"), button(t("needs.reject"), () => post("decisionAction", { id: d.id, status: "rejected" }), "sm")]) : null,
        ]),
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Messages

  function renderMessages(page, state) {
    const to = /** @type {HTMLSelectElement} */ (h("select", { "data-keep": "msg:to", "aria-label": t("msg.to") }, [h("option", { value: "all" }, [t("allAgents")]), ...state.agents.map((a) => h("option", { value: a.id }, [a.name]))]));
    const subject = /** @type {HTMLInputElement} */ (h("input", { "data-keep": "msg:subject", placeholder: t("msg.subjectPh"), "aria-label": t("msg.subject") }));
    const body = /** @type {HTMLTextAreaElement} */ (h("textarea", { "data-keep": "msg:body", rows: 2, placeholder: t("msg.bodyPh"), "aria-label": t("msg.body") }));
    page.append(
      h("details", { class: "card card-pad form", "data-keep": "msg:form" }, [
        h("summary", { class: "strong" }, [t("msg.new")]),
        h("div", { class: "col" }, [h("div", { style: { width: "220px" } }, [to]), subject, body, h("div", {}, [button(t("detail.send"), () => subject.value.trim() && submit("msg:", "sendMessage", { to: to.value, kind: "note", subject: subject.value, body: body.value }, ["subject", "body"]), "primary", { "data-keep": "msg:send" })])]),
      ]),
    );
    const list = [...state.messages].sort((a, b) => (a.status === "held" ? -1 : 0) - (b.status === "held" ? -1 : 0) || b.createdAt.localeCompare(a.createdAt));
    if (!list.length) page.append(h("p", { class: "muted small" }, [t("msg.intro")]));
    for (const m of list.slice(0, 100)) {
      page.append(
        h("div", { class: "card card-pad col tight" }, [
          h("div", { class: "row" }, [h("span", { class: "pill" }, [t(`msg.kind.${m.kind}`)]), dot(agentOf(state, m.from) || colorOf(state, m.from), "sm"), h("span", { class: "strong" }, [`${nameOf(state, m.from)} → ${nameOf(state, m.to)}`]), h("span", { class: "spacer" }), h("span", { class: `tiny ${m.status === "held" ? "st-needs" : "muted"}` }, [t(`msg.${m.status}`)])]),
          h("div", {}, [trText(m.subject)]),
          m.body ? h("div", { class: "small pre fg2" }, [trText(m.body)]) : null,
          m.files.length ? h("div", { class: "tiny muted mono" }, [m.files.join(", ")]) : null,
          m.flags.length ? h("div", { class: "small error-text" }, [t("msg.heldWhy", m.flags.join(", "))]) : null,
          m.status === "held" ? h("div", { class: "row" }, [button(t("needs.release"), () => post("messageAction", { id: m.id, action: "release" }), "sm"), button(t("needs.reject"), () => post("messageAction", { id: m.id, action: "reject" }), "primary sm")]) : null,
        ]),
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Audit

  function renderAudit(page, state) {
    page.append(
      h("div", { class: "row wrap" }, [
        h("span", { class: "small fg2 grow" }, [t("audit.intro")]),
        ...state.agents.map((a) => h("button", { class: "link", onclick: () => post("editPolicy", { agentId: a.id }) }, [t("audit.policy", a.name)])),
      ]),
    );
    if (!state.audit.length) {
      page.append(h("p", { class: "muted small" }, [t("audit.none")]));
      return;
    }
    page.append(
      h(
        "div",
        { class: "card rows" },
        [...state.audit]
          .reverse()
          .slice(0, 150)
          .map((e) =>
            h("div", { class: "row trow small" }, [
              dot(agentOf(state, e.agentId) || colorOf(state, e.agentId), "sm"),
              h("span", { class: "mono tiny muted" }, [e.at.slice(11, 19)]),
              h("span", { class: `pill ${e.outcome === "denied" ? "error" : e.outcome === "ran-unasked" ? "needs" : ""}` }, [t(`audit.${e.outcome}`)]),
              h("span", { class: "tiny muted" }, [t("audit.by", e.by)]),
              h("code", { class: "ell grow" }, [e.command || e.path || e.title]),
              e.risky ? h("span", { class: "pill error" }, [t("audit.risky")]) : null,
            ]),
          ),
      ),
    );
  }

  const update = guardedRender(root, render);
  useTranslation((m) => vscode.postMessage(m), () => update(true));
  window.addEventListener("message", (e) => {
    if (e.data?.type === "state") {
      msg = e.data;
      update();
    }
  });
  setInterval(() => update(), 30000);
  vscode.postMessage({ type: "ready" });
})();
