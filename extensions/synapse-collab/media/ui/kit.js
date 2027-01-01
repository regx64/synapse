// @ts-check
// Synapse UI kit for webviews: DOM helpers, icons, strings (English and
// Korean), and how agent state reads to a person. Loaded before each view's
// own script; exposes window.SynapseUI.
(function () {
  /** @type {Record<string, Record<string, string>>} */
  // eslint-disable-next-line no-undef
  const STRINGS = /** @type {any} */ (window).SYNAPSE_STRINGS || { en: {} };
  const lang = (document.documentElement.lang || "en").toLowerCase().startsWith("ko") ? "ko" : "en";

  /**
   * A string in the person's language. `{0}`, `{1}`… are replaced by `args`.
   * Missing Korean strings fall back to English, missing keys to the key.
   * @param {string} key @param {...(string|number)} args
   */
  function t(key, ...args) {
    const s = (STRINGS[lang] && STRINGS[lang][key]) ?? (STRINGS.en && STRINGS.en[key]) ?? key;
    const out = s.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)] ?? ""));
    return lang === "ko" ? josa(out) : out;
  }

  /**
   * Korean particles after a name: "Zeta이(가)" → "Zeta가", "Alpha을(를)" →
   * "Alpha를". Whether the word ends in a final consonant decides; for Latin
   * letters and digits, by how they are usually read.
   * @param {string} text
   */
  function josa(text) {
    const pairs = { "이(가)": ["이", "가"], "을(를)": ["을", "를"], "은(는)": ["은", "는"], "과(와)": ["과", "와"], "와(과)": ["과", "와"], "으로(로)": ["으로", "로"], "이에요(예요)": ["이에요", "예요"] };
    return text.replace(/(.)(이\(가\)|을\(를\)|은\(는\)|과\(와\)|와\(과\)|으로\(로\)|이에요\(예요\))/g, (m, ch, p) => {
      const fin = finalOf(ch);
      if (fin === undefined) return m;
      const [withFinal, without] = pairs[p];
      // 으로/로: ㄹ takes 로.
      if (p === "으로(로)") return ch + (fin && fin !== "l" ? withFinal : without);
      return ch + (fin ? withFinal : without);
    });
  }
  /** "" (no final consonant), "l" (ㄹ), "y" (another), or undefined (can't tell). @param {string} ch */
  function finalOf(ch) {
    const c = ch.charCodeAt(0);
    if (c >= 0xac00 && c <= 0xd7a3) {
      const jong = (c - 0xac00) % 28;
      return jong === 0 ? "" : jong === 8 ? "l" : "y";
    }
    if (/[0-9]/.test(ch)) return { 0: "y", 1: "l", 2: "", 3: "y", 4: "", 5: "", 6: "y", 7: "l", 8: "l", 9: "" }[ch];
    if (/[a-z]/i.test(ch)) return /[lL]/.test(ch) ? "l" : /[mnMN]/.test(ch) ? "y" : "";
    if (ch === ")" || ch === "\"" || ch === "'" || ch === "”" || ch === "’") return undefined;
    return undefined;
  }

  /** @param {string} tag @param {Record<string, any>} [attrs] @param {any[]} [children] @returns {HTMLElement} */
  function h(tag, attrs = {}, children = []) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
      else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
      else if (k === "class") el.className = String(v);
      else el.setAttribute(k, v === true ? "" : String(v));
    }
    append(el, children);
    if (el.dataset.keep) restore(el, el.dataset.keep);
    return el;
  }
  /** @param {Node} el @param {any} children */
  function append(el, children) {
    for (const c of [].concat(children ?? [])) {
      if (c === null || c === undefined || c === false || c === "") continue;
      if (Array.isArray(c)) append(el, c);
      else el.appendChild(typeof c === "string" || typeof c === "number" ? document.createTextNode(String(c)) : c);
    }
  }

  // Views rebuild their DOM on every update. What the person put into an element
  // marked `data-keep` (a key, unique in its view) is kept here and put back
  // when the element is built again: a field's value, whether a <details> is open.
  /** @type {Map<string, any>} */
  const kept = new Map();
  const keepKey = (/** @type {any} */ el) => (el && el.dataset && el.dataset.keep) || "";
  /** @param {any} el @param {string} key */
  function restore(el, key) {
    if (!kept.has(key)) return;
    const v = kept.get(key);
    if (el.tagName === "DETAILS") el.open = v;
    else if (el.type === "checkbox") el.checked = v;
    else if (el.multiple) for (const o of el.options) o.selected = v.includes(o.value);
    else if (el.tagName !== "SELECT" || [...el.options].some((o) => o.value === v)) el.value = v;
  }
  /** Forgets what was put into the elements whose key starts with `prefix` (it was sent). @param {string} prefix */
  function forget(prefix) {
    for (const k of [...kept.keys()]) if (k.startsWith(prefix)) kept.delete(k);
  }
  for (const type of ["input", "change"]) {
    document.addEventListener(type, (e) => {
      const el = /** @type {any} */ (e.target);
      const key = keepKey(el);
      if (key) kept.set(key, el.type === "checkbox" ? el.checked : el.multiple ? [...el.selectedOptions].map((o) => o.value) : el.value);
    });
  }
  // The person's own click, not the "toggle" event: that also tells of a <details> built open.
  document.addEventListener("click", (e) => {
    const at = /** @type {Element} */ (e.target);
    const summary = at.closest("summary");
    const key = summary && !e.defaultPrevented && !at.closest("button, a, input") && keepKey(summary.parentElement);
    if (key) kept.set(key, !(/** @type {HTMLDetailsElement} */ (summary.parentElement).open));
  });

  // Stroke icons (24×24), drawn to match codicons' weight at 16px.
  /** @type {Record<string, string>} */
  const ICONS = {
    plus: "M12 5v14M5 12h14",
    home: "M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1Z",
    terminal: "m4 17 6-5-6-5M12 19h8",
    alert: "M12 3 2 20h20ZM12 10v4M12 17h.01",
    check: "m5 12.5 4.5 4.5L19 7.5",
    checkCircle: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm-4 9.5 2.5 2.5L16 9.5",
    circle: "M12 5a7 7 0 1 0 0 14 7 7 0 0 0 0-14Z",
    chevron: "m9 6 6 6-6 6",
    chevronDown: "m6 9 6 6 6-6",
    handoff: "M4 8h13l-3-3M20 16H7l3 3",
    panel: "M3 4h18v16H3ZM15 4v16",
    close: "M6 6l12 12M18 6 6 18",
    file: "M6 3h8l4 4v14H6ZM14 3v4h4",
    files: "M8 3h7l4 4v11H8ZM15 3v4h4M5 7v14h10",
    search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm9 16-3.5-3.5",
    comment: "M4 5h16v11H9l-5 4Z",
    diff: "M12 4v8M8 8h8M8 18h8M6 2h12v20H6Z",
    merge: "M6 3v12M18 9v12M6 15a6 6 0 0 0 6-6h6",
    message: "M4 4h16v12H5l-1 4Z",
    pin: "M9 4h6l-1 6 4 3H6l4-3ZM12 13v7",
    shield: "M12 3 5 6v6c0 4 3 7 7 9 4-2 7-5 7-9V6Z",
    users: "M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM3 20c0-3 3-5 6-5s6 2 6 5M16 5a3 3 0 0 1 0 6M18 15c2 .5 3 2 3 5",
    play: "M7 5v14l12-7Z",
    stop: "M6 6h12v12H6Z",
    refresh: "M20 11a8 8 0 1 0-2 6M20 5v6h-6",
    more: "M5 12h.01M12 12h.01M19 12h.01",
    list: "M4 6h16M4 12h16M4 18h16",
    task: "M9 11l3 3 8-8M20 12v7H4V5h11",
    decision: "M12 3v18M5 7h14l-2 5H7Z",
    settings: "M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M16 4v4M10 10v4M18 16v4",
    sync: "M4 12a8 8 0 0 1 14-5M20 12a8 8 0 0 1-14 5M18 3v4h-4M6 21v-4h4",
  };
  /** @param {string} name @param {number} [size] @param {string} [label] */
  function icon(name, size = 16, label) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", name === "stop" || name === "play" ? "currentColor" : "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.8");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    if (label) {
      svg.setAttribute("role", "img");
      svg.setAttribute("aria-label", label);
    } else svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", ICONS[name] || ICONS.circle);
    svg.appendChild(path);
    return svg;
  }

  /** A button with an icon and a screen-reader label. */
  function iconButton(name, label, onclick, attrs = {}) {
    return h("button", { class: "icon-btn", "aria-label": label, title: label, onclick, ...attrs }, [icon(name)]);
  }
  /** @param {string} label @param {(e: Event) => void} onclick @param {string} [cls] @param {Record<string, any>} [attrs] */
  function button(label, onclick, cls = "", attrs = {}) {
    return h("button", { class: `btn ${cls}`.trim(), onclick, ...attrs }, [label]);
  }
  /** A segmented control. @param {{ id: string, label: any }[]} options @param {string} current @param {(id: string) => void} onpick @param {string} label */
  function segmented(options, current, onpick, label, cls = "") {
    return h(
      "div",
      { class: `seg ${cls}`.trim(), role: "group", "aria-label": label },
      options.map((o) => h("button", { "aria-pressed": String(o.id === current), onclick: () => onpick(o.id) }, [o.label])),
    );
  }
  // Marks a person can give an agent (AGENT_ICONS in the protocol), filled in the agent's color.
  /** @type {Record<string, string>} */
  const MARKS = {
    circle: "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16Z",
    square: "M5 5h14v14H5Z",
    triangle: "M12 3.5 21.5 20h-19Z",
    diamond: "M12 2.5 21.5 12 12 21.5 2.5 12Z",
    hexagon: "M12 2.5 20.5 7.25v9.5L12 21.5l-8.5-4.75v-9.5Z",
    star: "m12 2.5 2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4l-5.9 3.1 1.2-6.5-4.8-4.6 6.6-.9Z",
    bolt: "M13.5 2 4 14h7l-1.5 8L19 10h-7Z",
    heart: "M12 20.5S3 15.6 3 9.5A4.75 4.75 0 0 1 12 7a4.75 4.75 0 0 1 9 2.5c0 6.1-9 11-9 11Z",
    leaf: "M20.5 3.5C10 3.5 3.5 9 3.5 20.5c11.5 0 17-6.5 17-17Z",
    moon: "M20.5 14.5A8.5 8.5 0 1 1 9.5 3.5a7 7 0 0 0 11 11Z",
    flag: "M5 21.5V3h13l-2.5 4.5L18 12H7v9.5Z",
  };
  /**
   * An agent's mark: its icon if the person gave it one, else a dot, in its
   * color. Takes the agent (or just a color).
   */
  const dot = (agent, cls = "") => {
    const color = typeof agent === "string" ? agent : agent?.color || "var(--sy-idle)";
    const d = typeof agent === "object" && agent ? MARKS[agent.icon] : undefined;
    if (!d) return h("span", { class: `dot ${cls}`.trim(), style: { background: color }, "aria-hidden": "true" });
    const ns = "http://www.w3.org/2000/svg";
    const size = /\blg\b/.test(cls) ? 13 : /\bsm\b/.test(cls) ? 10 : 11;
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("class", `mark ${cls}`.trim());
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.style.color = color;
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", d);
    path.setAttribute("fill", "currentColor");
    svg.appendChild(path);
    return svg;
  };

  /**
   * How an agent reads to the person: working, needs you (waiting for an
   * approval), ready for review (its task is in review), error, idle.
   */
  function statusOf(agent, state) {
    if (agent.status === "awaiting-approval") return "needs";
    if (agent.status === "working" || agent.status === "starting") return "working";
    if (agent.status === "error") return "error";
    const task = (state?.tasks || []).find((x) => x.agentId === agent.id && x.status === "review");
    // A proposed plan waits for the person; it is not finished work.
    if (task) return task.plan && task.plan.state === "proposed" ? "plan" : "review";
    return agent.status === "stopped" ? "stopped" : "idle";
  }
  /** @param {string} st */
  const statusLabel = (st) => t(`status.${st}`);
  function statusEl(st) {
    return h("span", { class: `status st-${st}` }, [h("span", { class: `dot${st === "working" ? " pulse" : ""}`, "aria-hidden": "true" }), statusLabel(st)]);
  }

  /**
   * What the agent is on: its current task, else what Synapse asked of it
   * (named in the person's language, not the prompt sent to the agent), else
   * the first line of the person's own prompt.
   */
  function taskOf(agent, state) {
    const tasks = state?.tasks || [];
    const task = agent.currentTaskId ? tasks.find((x) => x.id === agent.currentTaskId) : tasks.find((x) => x.agentId === agent.id && x.status === "review");
    if (task) return { title: trText(task.title), task };
    const turn = agent.turn;
    const p = turn && turn.purpose;
    if (p) {
      if (p.kind === "review") {
        const target = (state?.agents || []).find((x) => x.id === p.targetId);
        return { title: t("activity.review", target ? target.name : p.targetId) };
      }
      if (p.kind === "goal-split") return { title: t("activity.goalSplit", p.goal) };
      // A task's turn whose task is over: nothing current.
      return { title: "" };
    }
    if (turn && turn.prompt) return { title: trText(turn.prompt, 1500).split("\n")[0].slice(0, 120) };
    return { title: "" };
  }
  /** The last line of an agent's message worth showing, as plain text: code blocks and Markdown marks left out. @param {string} [message] */
  function lastLine(message) {
    const text = (message || "").replace(/```[\s\S]*?(```|$)/g, "\n").trim();
    const last = text.split("\n").map((x) => x.trim()).filter(Boolean).pop() || "";
    // A one-line preview: Markdown marks read as noise there.
    return last.replace(/^(#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s*)/, "").replace(/\*\*|__|`/g, "").trim();
  }
  /** A permission option's label: the agent's own name for it, localized for the standard kinds. */
  function optionLabel(o) {
    const key = `option.${o.kind}`;
    const s = t(key);
    return s === key ? o.name : s;
  }
  function planOf(agent) {
    const plan = agent.plan || [];
    return { done: plan.filter((p) => p.status === "completed").length, total: plan.length };
  }
  function progress(done, total, color) {
    const pct = total ? Math.round((done / total) * 100) : 0;
    return h("span", { class: "row", style: { gap: "7px", flex: "1" } }, [
      h("span", { class: "bar", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": String(total), "aria-valuenow": String(done), "aria-label": t("plan") }, [h("span", { style: { width: `${pct}%`, background: color } })]),
      h("span", { class: "mono tiny muted" }, [`${done}/${total}`]),
    ]);
  }
  function filesOf(agent, state) {
    const own = state?.ownership?.[agent.id];
    const files = own ? own.files : [];
    let add = 0;
    let del = 0;
    for (const f of files) {
      add += f.linesAdded || 0;
      del += f.linesRemoved || 0;
    }
    return { files, add, del };
  }
  /** "1 file", "3 files". */
  const fileCount = (n) => (n === 1 ? t("files.one") : t("files.count", n));
  /** What an approval is about, readable: the command it would run, else its details. */
  function approvalText(ap) {
    const d = ap && ap.detail;
    if (!d) return "";
    if (typeof d === "string") return d;
    if (typeof d.command === "string") return d.command + (Array.isArray(d.args) && d.args.length ? " " + d.args.join(" ") : "");
    if (typeof d.path === "string") return d.path;
    return JSON.stringify(d, null, 2).slice(0, 1200);
  }
  /**
   * A conflict in the person's language, from its structured data (the
   * core's own message is English). `nameOf` turns agent ids into names.
   */
  function conflictText(c, nameOf) {
    const names = c.agents.map(nameOf);
    const list = names.join(t("cf.and"));
    const sites = (c.callSites || []).slice(0, 3).map((x) => `${x.path}:${x.line + 1}`).join(", ") + ((c.callSites || []).length > 3 ? ", …" : "");
    switch (c.kind) {
      case "signature-change": {
        const owner = nameOf((c.signature && c.signature.owner) || c.agents[0]);
        const other = names.filter((n) => n !== owner).join(t("cf.and"));
        return c.signature && c.signature.new ? t("cf.sig", owner, c.symbol || "", c.path, c.signature.old || "?", c.signature.new, other, sites) : t("cf.sigRemoved", owner, c.symbol || "", c.path, other, sites);
      }
      case "same-symbol":
        return t("cf.same", list, c.symbol || "", c.path);
      case "text-conflict":
        return t("cf.text", list, c.path);
      case "same-file":
        return t("cf.file", list, c.path);
      case "decision":
        return t("cf.decision", names[0] || "", c.symbol ? `${c.path} › ${c.symbol}` : c.path, c.decisionId || "");
      case "combined-tests":
        return t("cf.together", list) + (c.output ? `\n${c.output.trimEnd().split("\n").slice(-6).join("\n")}` : "");
      default:
        return c.message;
    }
  }
  /** The agent's last test run as a small badge, or nothing. */
  function testsEl(agent) {
    const r = agent.tests;
    if (!r) return null;
    const cls = r.status === "passed" ? "st-review" : r.status === "failed" ? "st-error" : "st-working";
    return h("span", { class: `status ${cls}`, title: r.command }, [icon(r.status === "passed" ? "check" : r.status === "failed" ? "alert" : "refresh", 11), t(`tests.${r.status}`)]);
  }
  /** "+12 −3" */
  const diffstat = (add, del) => h("span", { class: "mono tiny" }, [h("span", { class: "add" }, [`+${add}`]), " ", h("span", { class: "del" }, [`−${del}`])]);

  /** "12 s ago", "3 min ago", "2 h ago" in the person's language. */
  function ago(iso) {
    if (!iso) return "";
    const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
    if (s < 10) return t("time.now");
    if (s < 60) return t("time.s", s);
    if (s < 3600) return t("time.min", Math.round(s / 60));
    if (s < 86400) return t("time.h", Math.round(s / 3600));
    return t("time.d", Math.round(s / 86400));
  }

  /**
   * Re-render unless the person is typing or pressing something; then wait
   * until they leave the field, or let go (a button replaced while it is
   * pressed is never clicked).
   */
  function guardedRender(root, draw) {
    let pending = false;
    let pressed = false;
    let composing = false;
    const render = () => {
      const key = keepKey(document.activeElement);
      draw();
      if (!key || root.contains(document.activeElement)) return;
      const again = [...root.querySelectorAll("[data-keep]")].find((el) => keepKey(el) === key);
      if (again) again.focus({ preventScroll: true });
    };
    const typing = () => {
      const a = document.activeElement;
      return !!a && root.contains(a) && (a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.tagName === "SELECT");
    };
    const flush = () =>
      setTimeout(() => {
        if (pending && !pressed && !composing && !typing()) {
          pending = false;
          render();
        }
      }, 0);
    document.addEventListener("focusout", flush);
    document.addEventListener("pointerdown", () => (pressed = true), true);
    const released = () => {
      if (!pressed) return;
      pressed = false;
      flush(); // after the click, which comes in the same task
    };
    for (const type of ["pointerup", "pointercancel"]) document.addEventListener(type, released, true);
    window.addEventListener("blur", released);
    // Let go outside the view, or over a scrollbar: no pointerup comes.
    document.addEventListener("pointermove", (e) => e.buttons === 0 && released(), true);
    document.addEventListener("compositionstart", () => (composing = true));
    document.addEventListener("compositionend", () => ((composing = false), flush()));
    return (force = false) => {
      if (pressed || composing) {
        pending = true;
        return;
      }
      if (typing()) {
        // A field with an id can be put back as it was (text, cursor, focus); others wait for the person to leave them.
        const a = /** @type {HTMLInputElement | HTMLTextAreaElement} */ (document.activeElement);
        if (!force || !a.id) {
          pending = true;
          return;
        }
        const { id, value, selectionStart, selectionEnd } = a;
        pending = false;
        render();
        const b = /** @type {HTMLInputElement | HTMLTextAreaElement | null} */ (document.getElementById(id));
        if (b) {
          if (b.value !== value) b.value = value;
          b.focus();
          try {
            b.setSelectionRange(selectionStart, selectionEnd);
          } catch {
            // not a text field
          }
        }
        return;
      }
      pending = false;
      render();
    };
  }

  /** Keeps a textarea's draft across re-renders and webview reloads. */
  function draftArea(vscode, key, attrs = {}) {
    const st = vscode.getState() || {};
    const drafts = st.drafts || {};
    const ta = /** @type {HTMLTextAreaElement} */ (h("textarea", attrs));
    ta.value = drafts[key] || "";
    ta.addEventListener("input", () => {
      const s = vscode.getState() || {};
      vscode.setState({ ...s, drafts: { ...(s.drafts || {}), [key]: ta.value } });
    });
    const clear = () => {
      ta.value = "";
      const s = vscode.getState() || {};
      const d = { ...(s.drafts || {}) };
      delete d[key];
      vscode.setState({ ...s, drafts: d });
    };
    return { el: ta, clear };
  }


  // ---- Translation -------------------------------------------------------
  // Agents get English; the person sees their own language. The extension
  // translates (media is only the view): the person's text is shown in
  // English to confirm before it is sent, and agents' text is shown
  // translated, with the original a click away.

  const FOREIGN = /(?![\p{Script=Latin}])\p{L}/u;
  const tr = {
    /** @type {(m: any) => void} */ post: () => {},
    onUpdate: () => {},
    state: { toAgents: false, toPerson: false },
    /** @type {Map<string, string>} */ done: new Map(),
    /** @type {Set<string>} */ asked: new Set(),
    /** @type {string[]} */ queue: [],
    /** @type {any} */ timer: undefined,
    /** @type {Set<string>} */ showOriginal: new Set(),
    /** @type {Map<number, (r: any) => void>} */ waiting: new Map(),
    next: 1,
  };
  window.addEventListener("message", (e) => {
    const d = e.data || {};
    if (d.translation) tr.state = d.translation;
    if (d.type === "translationReset") {
      tr.done.clear();
      tr.asked.clear();
      tr.onUpdate();
    } else if (d.type === "translated") {
      for (const [k, v] of Object.entries(d.items || {})) tr.done.set(k, /** @type {string} */ (v));
      for (const k of d.failed || []) tr.asked.delete(k);
      tr.onUpdate();
    } else if (d.type === "translation" && tr.waiting.has(d.reqId)) {
      tr.waiting.get(d.reqId)(d);
      tr.waiting.delete(d.reqId);
    }
  });

  /** Connects a view to translation: how it posts to the extension, and how it re-renders when translations arrive. */
  function useTranslation(post, onUpdate) {
    tr.post = post;
    tr.onUpdate = onUpdate;
  }

  /**
   * An agent's text in the person's language, once translated (until then, as
   * it is). Texts longer than `max` (Synapse's own long prompts, with diffs)
   * are not sent to the translator; a translation already known is still used.
   * @param {string} [text] @param {number} [max]
   */
  function trText(text, max = 6000) {
    if (!text || !tr.state.toPerson) return text || "";
    const v = tr.done.get(text);
    if (v !== undefined) return tr.showOriginal.has(text) ? text : v;
    if (!tr.asked.has(text) && text.length <= max) {
      tr.asked.add(text);
      tr.queue.push(text);
      tr.timer ??= setTimeout(() => {
        tr.timer = undefined;
        const texts = tr.queue.splice(0);
        if (texts.length) tr.post({ type: "translateView", texts });
      }, 60);
    }
    return text;
  }

  /**
   * A block of an agent's text, translated when the translation is there,
   * with a link to switch to the original and back.
   * @param {string} text @param {(shown: string) => any} render
   */
  function trBlock(text, render) {
    const shown = trText(text);
    const translated = tr.done.has(text);
    const original = tr.showOriginal.has(text);
    const nodes = render(shown);
    const wrap = h("div", { class: "tr" }, Array.isArray(nodes) ? nodes : [nodes]);
    if (translated && tr.done.get(text) !== text) {
      wrap.append(
        h("button", { class: "link tiny tr-toggle", "aria-pressed": String(original), onclick: () => (original ? tr.showOriginal.delete(text) : tr.showOriginal.add(text), tr.onUpdate()) }, [
          original ? t("tr.showTranslation") : t("tr.showOriginal"),
        ]),
      );
    } else if (tr.state.toPerson && tr.asked.has(text) && FOREIGN.test(text) === false && /\p{L}/u.test(text)) {
      wrap.append(h("span", { class: "tiny muted tr-toggle" }, [t("tr.translating")]));
    }
    return wrap;
  }

  /**
   * Before the person's text goes to agents: when it is not in English, the
   * extension translates it and the person checks the English (and may edit
   * it) before it is sent. Resolves with the fields to send and the
   * originals, or null when the person cancels.
   * @param {Record<string, string>} fields
   * @returns {Promise<{ fields: Record<string, string>, originals?: Record<string, string> } | null>}
   */
  function toAgents(fields) {
    if (!tr.state.toAgents || !Object.values(fields).some((v) => FOREIGN.test(v || ""))) return Promise.resolve({ fields });
    return new Promise((resolve) => {
      const reqId = tr.next++;
      const dialog = /** @type {HTMLDialogElement} */ (h("dialog", { class: "tr-dialog", "aria-label": t("tr.title") }, []));
      const close = (/** @type {any} */ result) => {
        dialog.close();
        dialog.remove();
        resolve(result);
      };
      dialog.addEventListener("cancel", (e) => (e.preventDefault(), close(null)));
      const body = h("div", { class: "col" }, [h("h2", {}, [t("tr.title")]), h("p", { class: "small muted", role: "status" }, [t("tr.working")])]);
      dialog.append(body, h("div", { class: "row wrap tr-actions" }, [h("button", { class: "btn ghost", onclick: () => close(null) }, [t("tr.cancel")])]));
      document.body.append(dialog);
      dialog.showModal();
      tr.waiting.set(reqId, (r) => {
        body.replaceChildren(h("h2", {}, [t("tr.title")]));
        const areas = /** @type {Record<string, HTMLTextAreaElement>} */ ({});
        if (r.error || !r.fields) {
          body.append(h("p", { class: "small error-text", role: "alert" }, [t("tr.failed", r.error || "")]));
        } else {
          body.append(h("p", { class: "small muted" }, [t("tr.check")]));
          for (const [k, v] of Object.entries(fields)) {
            if (!v) continue;
            const ta = /** @type {HTMLTextAreaElement} */ (h("textarea", { rows: Math.min(10, Math.max(2, Math.ceil(r.fields[k].length / 60))), "aria-label": t("tr.english") }, []));
            ta.value = r.fields[k];
            areas[k] = ta;
            body.append(h("div", { class: "tr-field col" }, [h("div", { class: "small fg2 pre tr-orig" }, [v]), ta]));
          }
        }
        const actions = /** @type {HTMLElement} */ (dialog.querySelector(".tr-actions"));
        actions.replaceChildren(
          ...(r.fields ? [h("button", { class: "btn primary", onclick: () => close({ fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, areas[k] ? areas[k].value : v])), originals: fields }) }, [t("tr.sendEnglish")])] : []),
          h("button", { class: "btn", onclick: () => close({ fields }) }, [t("tr.sendOriginal")]),
          h("button", { class: "btn ghost", onclick: () => close(null) }, [t("tr.cancel")]),
        );
        const first = Object.values(areas)[0];
        if (first) first.focus();
      });
      tr.post({ type: "translate", reqId, fields });
    });
  }

  /** @type {any} */ (window).SynapseUI = { t, lang, h, append, icon, iconButton, button, segmented, dot, statusOf, statusLabel, statusEl, taskOf, lastLine, optionLabel, planOf, progress, filesOf, fileCount, approvalText, conflictText, testsEl, diffstat, ago, guardedRender, forget, draftArea, useTranslation, trText, trBlock, toAgents };
})();
