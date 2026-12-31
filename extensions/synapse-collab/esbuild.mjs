// Bundles the extension, and a self-contained copy of synapse-core (plus the
// mock agent) that the extension runs as a separate process.
import { build } from "esbuild";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as path from "node:path";

const require = createRequire(import.meta.url);
const out = path.resolve("dist");
fs.rmSync(out, { recursive: true, force: true });

// Every bundle reports its inputs, so the notices list exactly what ships.
const inputs = new Set();
const collect = (result) => Object.keys(result.metafile?.inputs ?? {}).forEach((i) => inputs.add(i));
const packageDirOf = (file) => {
  for (let d = path.dirname(file); d !== path.dirname(d); d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, "package.json"))) return d;
  }
  throw new Error(`no package.json above ${file}`);
};

collect(await build({
  metafile: true,
  entryPoints: ["src/extension.ts"],
  outfile: path.join(out, "extension.cjs"),
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  external: ["vscode"],
  sourcemap: true,
}));

const esm = {
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  sourcemap: true,
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
};
const esmm = { ...esm, metafile: true };
collect(await build({ ...esmm, entryPoints: [require.resolve("@synapse/core/main")], outfile: path.join(out, "core", "main.mjs") }));
collect(await build({ ...esmm, entryPoints: [path.join(path.dirname(require.resolve("@synapse/core/main")), "mcp-server.js")], outfile: path.join(out, "core", "mcp-server.mjs") }));
collect(await build({ ...esmm, entryPoints: [path.join(path.dirname(require.resolve("@synapse/core/main")), "claude-hook.js")], outfile: path.join(out, "core", "claude-hook.mjs") }));
collect(await build({ ...esmm, entryPoints: [path.join(path.dirname(require.resolve("@synapse/mock-agent/package.json")), "dist/src/main.js")], outfile: path.join(out, "core", "mock-agent.mjs") }));

// The built-in translator: transformers.js bundled into a worker; ONNX Runtime
// (native) copied next to it, for the platform being built only. Image
// support (sharp) is not used and left out.
const noSharp = {
  name: "no-sharp",
  setup(b) {
    b.onResolve({ filter: /^sharp$/ }, () => ({ path: "sharp", namespace: "no-sharp" }));
    b.onLoad({ filter: /.*/, namespace: "no-sharp" }, () => ({ contents: "export default {};" }));
  },
};
collect(await build({ ...esmm, entryPoints: ["src/translate/worker.ts"], outfile: path.join(out, "translate", "worker.mjs"), external: ["onnxruntime-node"], plugins: [noSharp] }));
const ortRequire = createRequire(require.resolve("@huggingface/transformers"));
// The package's own folder (some packages have nested package.json files for module types).
const packageRoot = (file, name) => {
  for (let d = path.dirname(file); d !== path.dirname(d); d = path.dirname(d)) {
    const pj = path.join(d, "package.json");
    if (fs.existsSync(pj) && JSON.parse(fs.readFileSync(pj, "utf8")).name === name) return d;
  }
  throw new Error(`${name}: package folder not found above ${file}`);
};
const ortNode = packageRoot(ortRequire.resolve("onnxruntime-node"), "onnxruntime-node");
const ortCommon = packageRoot(createRequire(path.join(ortNode, "package.json")).resolve("onnxruntime-common"), "onnxruntime-common");
const platform = process.env.SYNAPSE_TARGET_PLATFORM || process.platform;
const arch = process.env.SYNAPSE_TARGET_ARCH || process.arch;
const ortOut = path.join(out, "translate", "node_modules");
for (const [name, dir] of [["onnxruntime-common", ortCommon], ["onnxruntime-node", ortNode]]) {
  const dst = path.join(ortOut, name);
  fs.mkdirSync(dst, { recursive: true });
  fs.copyFileSync(path.join(dir, "package.json"), path.join(dst, "package.json"));
  fs.cpSync(path.join(dir, "dist"), path.join(dst, "dist"), { recursive: true, filter: (f) => !f.endsWith(".map") && !f.endsWith(".d.ts") });
}
const napi = fs.readdirSync(path.join(ortNode, "bin")).find((d) => d.startsWith("napi-v"));
const binSrc = path.join(ortNode, "bin", napi, platform, arch);
const binDst = path.join(ortOut, "onnxruntime-node", "bin", napi, platform, arch);
fs.mkdirSync(binDst, { recursive: true });
// GPU parts (CUDA, TensorRT, the DirectX shader compiler) are left out: the translator runs on the CPU.
// On Linux the binding loads libonnxruntime.so.1; the identical versioned copy is left out.
for (const f of fs.readdirSync(binSrc)) if (!/providers_(cuda|tensorrt|shared)|^(dxcompiler|dxil)\.dll$|\.so\.\d+\.\d+\.\d+$/.test(f)) fs.copyFileSync(path.join(binSrc, f), path.join(binDst, f));

// tree-sitter runtime and the grammars synapse-core parses.
const wasmDir = path.join(out, "core", "wasm");
fs.mkdirSync(wasmDir, { recursive: true });
const coreRequire = createRequire(require.resolve("@synapse/core"));
fs.copyFileSync(path.join(path.dirname(coreRequire.resolve("web-tree-sitter")), "tree-sitter.wasm"), path.join(wasmDir, "tree-sitter.wasm"));
for (const lang of ["typescript", "tsx", "javascript", "python", "go", "rust", "java"]) {
  const f = `tree-sitter-${lang}.wasm`;
  fs.copyFileSync(coreRequire.resolve(`tree-sitter-wasms/out/${f}`), path.join(wasmDir, f));
}
// Third-party notices (MIT and similar licenses require shipping them).
const packages = new Map();
for (const input of inputs) {
  const posix = input.split(path.sep).join("/");
  const m = /^(.*?node_modules\/((?:@[^/]+\/)?[^/]+))\//.exec(posix);
  if (!m) continue;
  const [, dirRel, name] = m;
  if (name.startsWith("@synapse/") || packages.has(name)) continue; // @synapse/*: this repository, MIT
  if (name === "onnxruntime-common") continue; // its notice is in licenses/runtime (the package ships none)
  packages.set(name, fs.realpathSync(path.resolve(dirRel)));
}
// Copied rather than bundled: the tree-sitter runtime's wasm and the grammars.
packages.set("web-tree-sitter", packageDirOf(coreRequire.resolve("web-tree-sitter")));
packages.set("tree-sitter-wasms", packageDirOf(coreRequire.resolve("tree-sitter-wasms/out/tree-sitter-go.wasm")));
const licenseText = (dir) => {
  const f = fs.readdirSync(dir).find((n) => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(n));
  return f ? fs.readFileSync(path.join(dir, f), "utf8").trim() : undefined;
};
const sections = [];
for (const [name, dir] of [...packages].sort(([a], [b]) => a.localeCompare(b))) {
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  const text = licenseText(dir);
  if (!text) throw new Error(`${name} ships in the bundle but has no license file; add its license text to licenses/`);
  sections.push(`${name} ${pkg.version} (${pkg.license ?? "see license"})\n\n${text}`);
}
for (const f of fs.readdirSync(path.resolve("licenses", "runtime")).sort()) sections.push(fs.readFileSync(path.resolve("licenses", "runtime", f), "utf8").trim());
const grammarsDir = path.resolve("licenses", "grammars");
for (const f of fs.readdirSync(grammarsDir).sort()) sections.push(fs.readFileSync(path.join(grammarsDir, f), "utf8").trim());
// Fonts in media/fonts (SIL Open Font License 1.1).
const fontsDir = path.resolve("licenses", "fonts");
for (const f of fs.readdirSync(fontsDir).sort()) sections.push(`${f.replace(/-OFL\.txt$/, "")} font (OFL-1.1)\n\n${fs.readFileSync(path.join(fontsDir, f), "utf8").trim()}`);
const header = [
  "Synapse Collaboration (synapse-collab) and synapse-core",
  "Copyright (c) 2026 The Synapse contributors. MIT License (see LICENSE).",
  "",
  "This extension includes the third-party software listed below. Each is",
  "provided under its own license, reproduced here.",
].join("\n");
const divider = "\n\n" + "-".repeat(78) + "\n\n";
fs.writeFileSync(path.join(out, "ThirdPartyNotices.txt"), header + divider + sections.join(divider) + "\n");
console.log(`notices: ${sections.length} third-party components`);
console.log("built", path.relative(process.cwd(), out));
