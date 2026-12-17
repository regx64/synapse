// Synapse site: the rule chart, reveal on scroll, the current section in the
// navigation, and the edit-check console in the hero. Without JavaScript the
// page shows everything at once (the console in its final state).
(() => {
  window.synapseSite = true;
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

  // --- Rule chart (docs/experiments.md, E1 and E4) ---------------------------
  const rules = [
    { name: "파일 단위", needless: 1889, missed: 0 },
    { name: "함수 + 파일", needless: 1548, missed: 57 },
    { name: "함수 단위", needless: 179, missed: 513 },
    { name: "줄 + 함수", needless: 209, missed: 2 },
    { name: "줄 단위", needless: 51, missed: 2 },
    { name: "Synapse 규칙", needless: 0, missed: 0, us: true },
  ];
  const max = Math.max(...rules.map((r) => Math.max(r.needless, r.missed)));
  // Bars are a share of their column after room for the number beside them (styles.css).
  const pct = (v) => v / max;
  const fmt = (v) => v.toLocaleString("ko-KR");
  const rows = document.getElementById("rows");
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  for (const r of rules) {
    const row = el("div", "row" + (r.us ? " us" : ""));
    const left = el("div", "l");
    const lb = el("span", "b");
    lb.style.setProperty("--r", pct(r.needless));
    left.append(el("span", "v", fmt(r.needless)), lb);
    const right = el("div", "r");
    const rb = el("span", "b");
    rb.style.setProperty("--r", pct(r.missed));
    right.append(rb, el("span", "v", fmt(r.missed)));
    row.append(left, el("div", "name", r.name), right);
    rows.append(row);
  }

  // --- Reveal on scroll -------------------------------------------------------
  const shown = (e) => e.classList.add("in");
  const targets = document.querySelectorAll(".reveal, .chart, .bars");
  if (still || !("IntersectionObserver" in window)) targets.forEach(shown);
  else {
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          shown(e.target);
          io.unobserve(e.target);
        }
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.12 },
    );
    targets.forEach((t, i) => {
      // Items in one list come in one after another.
      const siblings = t.parentElement ? [...t.parentElement.children].filter((c) => c.classList.contains("reveal")) : [];
      const k = siblings.indexOf(t);
      if (k > 0) t.style.setProperty("--delay", `${Math.min(k, 6) * 60}ms`);
      io.observe(t);
    });
  }

  // --- Current section in the navigation -------------------------------------
  const links = [...document.querySelectorAll(".links a")];
  const byId = new Map(links.map((a) => [a.getAttribute("href").slice(1), a]));
  if ("IntersectionObserver" in window) {
    const spy = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          links.forEach((a) => a.removeAttribute("aria-current"));
          byId.get(e.target.id)?.setAttribute("aria-current", "true");
        }
      },
      { rootMargin: "-45% 0px -50% 0px" },
    );
    for (const id of byId.keys()) {
      const s = document.getElementById(id);
      if (s) spy.observe(s);
    }
  }

  // --- A hairline under the top bar once the page scrolls ----------------------
  const nav = document.getElementById("nav");
  const onScroll = () => nav?.classList.toggle("scrolled", scrollY > 4);
  addEventListener("scroll", onScroll, { passive: true });
  onScroll();

  // --- The edit-check console: lines come in one by one, then again ----------
  const log = document.getElementById("log");
  if (log && !still) {
    const items = [...log.children];
    let timer;
    const play = () => {
      items.forEach((li) => li.classList.add("wait"));
      let i = 0;
      const next = () => {
        if (i < items.length) {
          items[i].classList.remove("wait");
          const pause = items[i].classList.contains("stop") ? 1600 : items[i].querySelector(".run") ? 1100 : 750;
          i++;
          timer = setTimeout(next, pause);
        } else timer = setTimeout(play, 4200);
      };
      timer = setTimeout(next, 500);
    };
    // Only while it is on screen.
    const watch = new IntersectionObserver((entries) => {
      for (const e of entries) {
        clearTimeout(timer);
        // Off screen it shows the whole exchange; on screen it plays it again.
        if (e.isIntersecting) play();
        else items.forEach((li) => li.classList.remove("wait"));
      }
    });
    watch.observe(log);
  }
})();
