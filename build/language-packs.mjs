#!/usr/bin/env node
// Language packs built into Synapse (build/language-packs.json).
//
//   node build/language-packs.mjs --prepare
//     Downloads each pinned pack (checking its sha256) and puts it in the
//     upstream checkout's extensions/, so the build ships it like any
//     built-in extension. Its icon (a product logo) is left out, and its MIT
//     license is added. Strings the pack lacks are filled in from
//     build/translations/<language>.json (Synapse's own translations); the
//     pack's translation wins where both have one.
//
//   node build/language-packs.mjs --index <VSCode-platform-arch>
//     Writes out/synapse-languagepacks.json in a built app: which languages
//     ship and where their translations are. Patch 0004 reads it, so the
//     editor uses a built-in pack without anyone installing it.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ROOT, VSCODE, fail, findAppRoot, readJson } from "./lib.mjs";

const { packs } = readJson(path.join(ROOT, "build", "language-packs.json"));
const folderOf = (p) => p.id.split(".").slice(1).join(".");

if (process.argv.includes("--prepare")) {
  const cache = path.join(os.tmpdir(), "synapse-language-packs");
  fs.mkdirSync(cache, { recursive: true });
  for (const p of packs) {
    const vsix = path.join(cache, `${p.id}-${p.version}.vsix`);
    if (!fs.existsSync(vsix) || sha256(vsix) !== p.sha256) {
      const res = await fetch(p.url);
      if (!res.ok) fail(`could not download ${p.id} ${p.version}: HTTP ${res.status}`);
      fs.writeFileSync(vsix, Buffer.from(await res.arrayBuffer()));
    }
    const got = sha256(vsix);
    if (got !== p.sha256) fail(`${p.id} ${p.version}: sha256 ${got}, expected ${p.sha256}`);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "synapse-lp-"));
    unzip(vsix, tmp);
    const dst = path.join(VSCODE, "extensions", folderOf(p));
    fs.rmSync(dst, { recursive: true, force: true });
    fs.cpSync(path.join(tmp, "extension"), dst, { recursive: true });
    const manifestFile = path.join(dst, "package.json");
    const manifest = readJson(manifestFile);
    if (manifest.icon) fs.rmSync(path.join(dst, manifest.icon), { force: true });
    // Its readme and changelog describe the pack for VS Code; the Extensions view would show them.
    for (const f of ["readme.md", "README.md", "changelog.md", "CHANGELOG.md"]) fs.rmSync(path.join(dst, f), { force: true });
    delete manifest.icon;
    delete manifest.scripts;
    manifest.license = "MIT";
    // A pack made for a newer editor than the pinned upstream: accept it (strings it has for newer features go unused).
    const editor = readJson(path.join(VSCODE, "package.json")).version;
    manifest.engines = { ...manifest.engines, vscode: `^${editor}` };
    const added = fillGaps(p.language, dst, manifest);
    fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + "\n");
    fs.copyFileSync(path.join(ROOT, "build", "licenses", "vscode-loc-LICENSE.md"), path.join(dst, "LICENSE.md"));
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log(`language pack: ${p.language} (${p.id} ${p.version}) in extensions/${folderOf(p)}, ${added} strings from build/translations`);
  }
} else if (process.argv.includes("--index")) {
  const dir = process.argv[process.argv.indexOf("--index") + 1];
  const appRoot = dir && findAppRoot(path.resolve(dir));
  if (!appRoot) fail("usage: node build/language-packs.mjs --index <built app folder>");
  const out = path.join(appRoot, "out");
  const index = {};
  for (const p of packs) {
    const extDir = path.join(appRoot, "extensions", folderOf(p));
    const manifestFile = path.join(extDir, "package.json");
    if (!fs.existsSync(manifestFile)) fail(`${p.id} is not in the built app (extensions/${folderOf(p)})`);
    const manifest = readJson(manifestFile);
    const loc = (manifest.contributes?.localizations ?? []).find((l) => l.languageId === p.language);
    if (!loc) fail(`${p.id} has no "${p.language}" localization`);
    const translations = {};
    for (const tr of loc.translations) {
      const file = path.join(extDir, tr.path);
      if (fs.existsSync(file)) translations[tr.id] = path.relative(out, file).split(path.sep).join("/");
    }
    if (!translations.vscode) fail(`${p.id}: no translation of the editor itself`);
    index[p.language] = {
      hash: createHash("md5").update(`${p.id.toLowerCase()}@${manifest.version}`).digest("hex"),
      label: loc.localizedLanguageName ?? loc.languageName,
      extensions: [{ extensionIdentifier: { id: p.id.toLowerCase() }, version: manifest.version }],
      translations,
    };
  }
  fs.writeFileSync(path.join(out, "synapse-languagepacks.json"), JSON.stringify(index, null, "\t") + "\n");
  console.log(`language packs: ${Object.keys(index).join(", ")} indexed in out/synapse-languagepacks.json`);
} else {
  fail("usage: node build/language-packs.mjs --prepare | --index <built app folder>");
}

/**
 * Adds Synapse's own translations (build/translations/<language>.json) for
 * strings the pack lacks, into its translation of the editor itself.
 * Returns how many were added.
 */
function fillGaps(language, dir, manifest) {
  const file = path.join(ROOT, "build", "translations", `${language}.json`);
  if (!fs.existsSync(file)) return 0;
  const { strings } = readJson(file);
  const loc = (manifest.contributes?.localizations ?? []).find((l) => l.languageId === language);
  const tr = loc?.translations?.find((t) => t.id === "vscode");
  if (!tr) fail(`language pack for ${language}: no translation of the editor itself`);
  const target = path.join(dir, tr.path);
  const data = readJson(target);
  let added = 0;
  for (const [mod, keys] of Object.entries(strings)) {
    const into = (data.contents[mod] ??= {});
    for (const [key, { text }] of Object.entries(keys)) {
      if (into[key] !== undefined) continue;
      into[key] = text;
      added++;
    }
  }
  fs.writeFileSync(target, JSON.stringify(data));
  return added;
}

function sha256(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

/** Unzips with the OS's own tool (a .vsix is a zip). */
function unzip(zip, dest) {
  if (process.platform === "win32") {
    // Windows' own tar (bsdtar) reads zip files; Expand-Archive fails on some runners.
    // Call it by path: under Git Bash, PATH finds GNU tar first, which cannot.
    const tar = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
    execFileSync(tar, ["-xf", zip, "-C", dest], { stdio: "inherit" });
  } else {
    execFileSync("unzip", ["-q", "-o", zip, "-d", dest], { stdio: "inherit" });
  }
}
