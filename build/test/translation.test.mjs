// Synapse's translation logic (extensions/synapse-collab/src/translate/{text,pipeline}.ts),
// with a fake engine: what is translated, what is kept, and the cache.
import assert from "node:assert/strict";
import * as path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as fs from "node:fs";
import * as os from "node:os";
import { build } from "esbuild";

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "extensions", "synapse-collab", "src", "translate");
const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "synapse-tr-")), "translate.mjs");
await build({ stdin: { contents: 'export * from "./text.ts"; export * from "./pipeline.ts";', resolveDir: src, loader: "ts" }, bundle: true, format: "esm", platform: "node", outfile: out, logLevel: "error" });
const tr = await import(pathToFileURL(out).href);

/** A fake engine: "translates" by tagging, or as told. */
const engine = (fn) => ({ id: "fake", calls: [], async translate(text, from, to) { this.calls.push(text); return fn(text, from, to); } });
const cache = () => { const m = new Map(); return { m, get: (k) => m.get(k), set: (k, v) => m.set(k, v) }; };

test("what needs translating: letters outside the Latin script", () => {
  assert.equal(tr.hasForeignLetters("src/cart.js에 추가해 줘"), true);
  assert.equal(tr.hasForeignLetters("Add `applyCoupon` to src/cart.js"), false);
  assert.equal(tr.inLanguage("장바구니", "ko"), true);
  assert.equal(tr.inLanguage("cart", "ko"), false);
  assert.equal(tr.languageName("ko"), "Korean");
  assert.equal(tr.languageName("fr"), undefined);
});

test("pieces put back together give the text; code blocks are not translated", () => {
  const text = "I'll add `applyCoupon`.\n\n1. Create src/coupons.js\n2. Run npm test\n\n```json\n{\"a\": 1}\n```\nDone.\n";
  const p = tr.pieces(text);
  assert.equal(p.map((x) => x.text).join(""), text);
  assert.deepEqual(p.filter((x) => x.translate).map((x) => x.text), ["I'll add `applyCoupon`.", "1. Create src/coupons.js\n2. Run npm test", "Done."]);
  assert.ok(p.some((x) => !x.translate && x.text.startsWith("```json")));
  assert.deepEqual(tr.protectedParts("Edit src/cart.js and `total()`, see https://x.dev/a"), ["src/cart.js", "`total()`", "https://x.dev/a"]);
});

test("paragraphs are translated one by one and cached", async () => {
  const e = engine((t) => `[ko] ${t}`.replace(/[A-Za-z]+/g, (w) => (w === "ko" ? "번역" : w)));
  const c = cache();
  const lang = { from: "English", to: "Korean", toCode: "ko" };
  const text = "First paragraph.\n\n```\ncode()\n```\n\nSecond paragraph.";
  const once = await tr.translateText(text, lang, e, c);
  assert.equal(e.calls.length, 2);
  assert.match(once, /```\ncode\(\)\n```/);
  const again = await tr.translateText(text, lang, e, c);
  assert.equal(again, once);
  assert.equal(e.calls.length, 2, "the whole text comes from the cache");
  await tr.translateText("First paragraph.", lang, e, c);
  assert.equal(e.calls.length, 2, "a paragraph translated before is reused");
});

test("a translation that drops code or a path, or stays in the source language, is not used", async () => {
  const lang = { from: "Korean", to: "English", toCode: "en" };
  const dropped = await tr.translateText("src/cart.js에 쿠폰을 추가해 줘", lang, engine(() => "Add a coupon to the cart"), cache());
  assert.equal(dropped, "src/cart.js에 쿠폰을 추가해 줘");
  const notEnglish = await tr.translateText("장바구니만 고쳐", lang, engine(() => "장바구니만 고쳐 please"), cache());
  assert.equal(notEnglish, "장바구니만 고쳐");
  const good = await tr.translateText("src/cart.js에 쿠폰을 추가해 줘", lang, engine(() => "Add a coupon to src/cart.js"), cache());
  assert.equal(good, "Add a coupon to src/cart.js");
});

test("the instruction asks to keep code and names", () => {
  assert.match(tr.instruction("Korean", "English"), /Translate the user's Korean text into English\..*code in backticks, file paths/);
});
