// Synapse's own translations of editor strings (build/translations/*.json).
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "translations");
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));

/** What a translation must keep from the English: placeholders, links, line breaks, code, mnemonics. */
const shape = (s) => ({
  placeholders: (s.match(/\{\d+\}/g) ?? []).sort(),
  links: (s.match(/\[\[/g) ?? []).length,
  lines: s.split("\n").length,
  code: (s.match(/`/g) ?? []).length,
  mnemonics: (s.match(/&&/g) ?? []).length,
  icons: (s.match(/\$\([a-z0-9-]+\)/g) ?? []).sort(),
});

test("there are translations", () => assert.ok(files.includes("ko.json")));

for (const f of files) {
  test(`${f}: every translation keeps the English's placeholders and markup`, () => {
    const { language, strings } = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    assert.equal(`${language}.json`, f);
    let n = 0;
    for (const [mod, keys] of Object.entries(strings)) {
      for (const [key, { en, text }] of Object.entries(keys)) {
        assert.equal(typeof en, "string", `${mod} ${key}: en`);
        assert.ok(typeof text === "string" && text.trim(), `${mod} ${key}: text`);
        assert.deepEqual(shape(text), shape(en), `${mod} ${key}`);
        n++;
      }
    }
    assert.ok(n > 0);
  });
}
