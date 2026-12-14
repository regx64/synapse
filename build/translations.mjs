#!/usr/bin/env node
// Synapse's own translations of editor strings (build/translations/<language>.json),
// for strings the built-in language pack lacks.
//
//   node build/translations.mjs --missing <built app> [--language ko] [--out missing.json]
//     Lists the editor strings that have no translation in the built app
//     (pack and Synapse's translations together), and Synapse translations
//     whose English has changed since they were made. With --out, writes the
//     missing ones as JSON ({module, key, en}) to translate and add to
//     build/translations/<language>.json.
import * as fs from "node:fs";
import * as path from "node:path";
import { ROOT, fail, findAppRoot, readJson } from "./lib.mjs";

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
};

if (!process.argv.includes("--missing")) fail("usage: node build/translations.mjs --missing <built app> [--language ko] [--out file]");
const dir = arg("missing");
const appRoot = dir && findAppRoot(path.resolve(dir));
if (!appRoot) fail("usage: node build/translations.mjs --missing <built app> [--language ko] [--out file]");
const language = arg("language", "ko");

const out = path.join(appRoot, "out");
const keys = readJson(path.join(out, "nls.keys.json"));
const messages = readJson(path.join(out, "nls.messages.json"));
const index = readJson(path.join(out, "synapse-languagepacks.json"));
const pack = index[language];
if (!pack) fail(`no built-in language pack for "${language}" in this app`);
const translated = readJson(path.join(out, pack.translations.vscode)).contents;
const own = fs.existsSync(path.join(ROOT, "build", "translations", `${language}.json`)) ? readJson(path.join(ROOT, "build", "translations", `${language}.json`)).strings : {};

const missing = [];
const changed = [];
let i = 0;
for (const [mod, ks] of keys) {
  for (const key of ks) {
    const en = messages[i++];
    if (translated[mod]?.[key] === undefined) missing.push({ module: mod, key, en });
    const mine = own[mod]?.[key];
    if (mine && mine.en !== en) changed.push({ module: mod, key, was: mine.en, en });
  }
}
console.log(`${language}: ${i} editor strings, ${missing.length} without a translation, ${changed.length} Synapse translations made from older English`);
for (const c of changed.slice(0, 20)) console.log(`  changed: ${c.module} ${c.key}`);
const file = arg("out");
if (file) {
  fs.writeFileSync(file, JSON.stringify({ missing, changed }, null, 1) + "\n");
  console.log(`written to ${file}`);
}
