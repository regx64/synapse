// The webviews while agents work: state keeps arriving, and what the person
// is doing (typing, composing Korean, pressing a button) must survive it.
// Runs media/ui in a real browser; skipped where there is none (CI must have one).
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";

const ui = new URL("../../extensions/synapse-collab/media/ui/", import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, ui), "utf8");

/** @type {import("playwright-core").Browser | undefined} */
let browser;
let why = "";
before(async () => {
  const preinstalled = "/opt/pw-browsers/chromium";
  const tries = [...(fs.existsSync(preinstalled) ? [{ executablePath: preinstalled }] : []), { channel: "chrome" }, { channel: "msedge" }, {}];
  for (const t of tries) {
    try {
      browser = await chromium.launch(t);
      return;
    } catch (err) {
      why = err.message.split("\n")[0];
    }
  }
  if (process.env.CI) throw new Error(`No browser for the webview tests: ${why}`);
});
after(() => browser?.close());

const agent = (id, extra = {}) => ({ id, name: id[0].toUpperCase() + id.slice(1), status: "idle", color: "#ffffff", preset: "mock", worktree: { path: `/w/${id}`, branch: `synapse/${id}` }, toolCalls: [], ...extra });
const stateOf = (extra = {}) => ({ baseRef: "main", agents: [agent("alpha"), agent("beta", { status: "working" })], tasks: [], decisions: [], messages: [], audit: [], approvals: [], conflicts: [], alerts: [], goals: [], reviews: [], comments: [], mergeQueue: [], ownership: {}, ...extra });

/** A view's page, its messages to the extension in `window.posts`. */
async function open(view, lang = "en") {
  const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
  page.setDefaultTimeout(5000);
  await page.setContent(`<!DOCTYPE html><html lang="${lang}"><head><style>${read("kit.css")}${read("views.css")}</style></head><body><div id="root"></div></body></html>`);
  await page.evaluate(() => {
    let st = {};
    window.posts = [];
    window.acquireVsCodeApi = () => ({ postMessage: (m) => window.posts.push(m), getState: () => st, setState: (s) => (st = s) });
  });
  for (const f of ["strings.js", "kit.js", `${view}.js`]) await page.addScriptTag({ content: read(f) });
  return page;
}
const send = (page, m) => page.evaluate((m) => window.dispatchEvent(new MessageEvent("message", { data: m })), m);
const settle = (page) => page.evaluate(() => new Promise((r) => setTimeout(r, 30)));
/** One update, as an agent's edit sends it, and the time for what it defers. */
const update = async (page, m) => (await send(page, m), await settle(page));
const posts = (page, type) => page.evaluate((type) => window.posts.filter((m) => m.type === type), type);
const viewTest = (name, fn) =>
  test(name, async (t) => {
    if (!browser) return t.skip(`no browser: ${why}`);
    await fn();
  });

viewTest("home: a new task keeps its text and its form while agents work, and is created", async () => {
  const page = await open("home");
  const msg = { type: "state", connected: true, state: stateOf({ tasks: [{ id: "t-1", title: "Old", status: "done", dependsOn: [], scope: [] }] }) };
  await update(page, msg);
  await page.getByRole("button", { name: /^Tasks/ }).click();
  const form = page.locator("details.form").last();
  await form.locator("summary").click();
  await update(page, msg);
  await page.getByPlaceholder(await page.evaluate(() => window.SynapseUI.t("task.titlePh"))).fill("Add a cap");
  await update(page, msg);
  await page.getByPlaceholder(await page.evaluate(() => window.SynapseUI.t("task.descPh"))).fill("At most 50%");
  await page.locator("#auto").check();
  await page.mouse.click(5, 5); // leaves the field
  await update(page, msg);
  const create = page.getByRole("button", { name: await page.evaluate(() => window.SynapseUI.t("task.create")), exact: true });
  await create.click();
  const [sent] = await posts(page, "createTask");
  assert.equal(sent.title, "Add a cap");
  assert.equal(sent.description, "At most 50%");
  assert.equal(sent.autoStart, true);
  // Sent: the next one starts empty.
  await update(page, msg);
  assert.equal(await page.evaluate(() => [...document.querySelectorAll("details.form input:not([type=checkbox]), details.form textarea")].map((x) => x.value).join("")), "");
  await page.close();
});

viewTest("home: a plan being edited keeps the edit, and a new round starts from the agent's text", async () => {
  const page = await open("home");
  const msg = (rounds, text) => ({ type: "state", connected: true, state: stateOf({ tasks: [{ id: "t-1", title: "Cap", status: "review", agentId: "alpha", dependsOn: [], scope: [], plan: { state: "proposed", rounds, text } }] }) });
  await update(page, msg(1, "1. Do it"));
  await page.getByRole("button", { name: /^Tasks/ }).click();
  const plan = page.locator(".plan-review textarea");
  assert.equal(await plan.inputValue(), "1. Do it");
  await plan.fill("1. Do it well");
  await page.mouse.click(5, 5);
  await update(page, msg(1, "1. Do it"));
  assert.equal(await plan.inputValue(), "1. Do it well");
  await update(page, msg(2, "1. Another way"));
  assert.equal(await plan.inputValue(), "1. Another way");
  await page.close();
});

viewTest("a button pressed while an update arrives is still clicked", async () => {
  const page = await open("home");
  const msg = { type: "state", connected: true, state: stateOf() };
  await update(page, msg);
  const box = await page.getByRole("button", { name: /^Decisions/ }).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await update(page, { ...msg, repoName: "held" });
  assert.doesNotMatch(await page.locator(".head").innerText(), /held/, "not under the pointer");
  await page.mouse.up();
  await settle(page);
  assert.equal(await page.getByRole("button", { name: /^Decisions/ }).getAttribute("aria-current"), "true");
  assert.match(await page.locator(".head").innerText(), /held/, "the update shows after the click");
  await page.close();
});

viewTest("a form's button reached with the keyboard keeps its focus", async () => {
  const page = await open("home");
  const msg = { type: "state", connected: true, state: stateOf() };
  await update(page, msg);
  await page.getByRole("button", { name: /^Tasks/ }).click();
  await page.getByPlaceholder(await page.evaluate(() => window.SynapseUI.t("task.titlePh"))).fill("By keyboard");
  const create = page.getByRole("button", { name: await page.evaluate(() => window.SynapseUI.t("task.create")), exact: true });
  await create.focus();
  await update(page, msg);
  await page.keyboard.press("Enter");
  await settle(page);
  assert.equal((await posts(page, "createTask"))[0]?.title, "By keyboard");
  await page.close();
});

const conversation = (n, status = "working") => [
  { type: "state", connected: true, selected: "alpha", state: stateOf({ agents: [agent("alpha", { status }), agent("beta")] }) },
  { type: "transcript", id: "alpha", entries: [{ n: 1, kind: "prompt", text: "Go", at: "2026-01-01T00:00:00Z" }, { n: 2, kind: "message", text: "word ".repeat(n), at: "2026-01-01T00:00:00Z" }] },
];

viewTest("detail: Korean composed while the conversation streams comes out as typed", async () => {
  const page = await open("detail", "ko");
  const cdp = await page.context().newCDPSession(page);
  for (const m of conversation(1)) await update(page, m);
  await page.locator("#composer-text").focus();
  let n = 1;
  for (const [steps, done] of [[["ㅇ", "아", "안"], "안"], [["ㄴ", "녀", "녕"], "녕"]]) {
    for (const s of steps) {
      await cdp.send("Input.imeSetComposition", { text: s, selectionStart: s.length, selectionEnd: s.length });
      // The stream, and the turn ending and starting: the box's buttons change, not its text.
      for (const m of conversation(++n, n % 2 ? "working" : "idle")) await update(page, m);
    }
    await cdp.send("Input.insertText", { text: done });
  }
  assert.equal(await page.locator("#composer-text").inputValue(), "안녕");
  assert.match(await page.locator(".conv").innerText(), new RegExp(`(word ?){${n}}`), "the conversation kept streaming");
  await page.close();
});

viewTest("detail: send uses the agent's status of that moment, and the box follows the selected agent", async () => {
  const page = await open("detail");
  for (const m of conversation(1)) await update(page, m);
  await page.locator("#composer-text").fill("first");
  for (const m of conversation(2, "idle")) await update(page, m);
  await page.locator("footer .btn.primary").click();
  assert.equal((await posts(page, "prompt"))[0]?.text, "first");
  assert.equal(await page.locator("#composer-text").inputValue(), "");
  for (const m of conversation(3)) await update(page, m);
  await page.locator("#composer-text").fill("second");
  await page.locator("footer .btn.primary").click();
  assert.equal((await posts(page, "steer"))[0]?.text, "second");
  // A draft stays with its agent.
  await page.locator("#composer-text").fill("for alpha");
  await update(page, { ...conversation(3)[0], selected: "beta" });
  assert.equal(await page.locator("#composer-text").inputValue(), "");
  await update(page, conversation(3)[0]);
  assert.equal(await page.locator("#composer-text").inputValue(), "for alpha");
  await page.close();
});

viewTest("detail: what the person unfolded stays unfolded", async () => {
  const page = await open("detail");
  const [state, transcript] = conversation(1);
  const withThought = { ...transcript, entries: [{ n: 0, kind: "thought", text: "Hmm", at: "2026-01-01T00:00:00Z" }, ...transcript.entries] };
  await update(page, state);
  await update(page, withThought);
  await page.locator("details.thought summary").click();
  await update(page, withThought);
  assert.equal(await page.locator("details.thought").evaluate((d) => d.open), true);
  await page.close();
});

viewTest("live diff: an update does not take the focus back to the comment box", async () => {
  const page = await open("livediff");
  const file = { path: "a.ts", status: "modified", hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: [{ t: " ", oldNo: 1, newNo: 1, text: "x" }] }] };
  const data = { type: "data", agent: agent("alpha"), comments: [], diff: { updatedAt: "2026-01-01T00:00:00Z", files: [file] } };
  await update(page, data);
  await page.locator("button.lno").click();
  const focused = () => page.evaluate(() => document.activeElement?.id || "");
  assert.equal(await focused(), "ctext", "opening the form puts the cursor in it");
  await page.keyboard.type("Clamp");
  await page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement).blur());
  await update(page, data);
  assert.equal(await focused(), "");
  assert.equal(await page.locator("#ctext").inputValue(), "Clamp");
  await page.close();
});
