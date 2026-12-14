// Synapse's built-in translator: a small instruction-tuned model run on the
// person's machine with ONNX Runtime (transformers.js). It runs in its own
// process so translating never blocks the editor. One JSON message per line:
//
//   in:  {"id": 1, "text": "…", "from": "Korean", "to": "English"}
//   out: {"id": 1, "text": "…"}  |  {"id": 1, "error": "…"}
//        {"progress": {"file": "…", "loaded": 123, "total": 456}}   (while downloading)
//        {"ready": true}                                            (model loaded)
//
//   node worker.mjs <models folder> <model id> <dtype>
import * as readline from "node:readline";
import { env, pipeline as makePipeline, type TextGenerationPipeline } from "@huggingface/transformers";
import { instruction } from "./text.js";

// The library's overloads are too many for the type checker; this is the one used.
const pipeline = makePipeline as unknown as (task: "text-generation", model: string, opts: Record<string, unknown>) => Promise<TextGenerationPipeline>;

const [cacheDir, model, dtype] = process.argv.slice(2);
if (!cacheDir || !model) {
  process.stderr.write("usage: worker.mjs <models folder> <model id> [dtype]\n");
  process.exit(2);
}
env.cacheDir = cacheDir;
env.allowLocalModels = false;

const send = (m: unknown) => process.stdout.write(JSON.stringify(m) + "\n");

let loading: Promise<TextGenerationPipeline> | undefined;
const generator = () =>
  (loading ??= (async () => {
    const p = await pipeline("text-generation", model, {
      dtype: dtype || "q4",
      progress_callback: (e: { status?: string; file?: string; loaded?: number; total?: number }) => {
        if (e.status === "progress" && e.file) send({ progress: { file: e.file, loaded: e.loaded ?? 0, total: e.total ?? 0 } });
      },
    });
    send({ ready: true });
    return p;
  })());

// One translation at a time: the model uses every core it gets.
let chain: Promise<unknown> = Promise.resolve();
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let m: { id: number; text?: string; from?: string; to?: string; load?: boolean };
  try {
    m = JSON.parse(line) as typeof m;
  } catch {
    return;
  }
  chain = chain.then(async () => {
    try {
      const gen = await generator();
      if (m.load) return send({ id: m.id, text: "" });
      const text = String(m.text ?? "");
      const out = (await gen(
        [
          { role: "system", content: instruction(m.from ?? "Korean", m.to ?? "English") },
          { role: "user", content: text },
        ],
        { max_new_tokens: Math.min(1024, 64 + text.length * 2), do_sample: false },
      )) as { generated_text: { role: string; content: string }[] }[];
      send({ id: m.id, text: out[0]!.generated_text.at(-1)!.content });
    } catch (err) {
      send({ id: m.id, error: (err as Error).message });
    }
  });
});
rl.on("close", () => process.exit(0));
