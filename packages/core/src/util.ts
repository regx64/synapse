import { createHash, randomBytes } from "node:crypto";
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs";

export const nowIso = (): string => new Date().toISOString();

export function shortHash(input: string, len = 12): string {
  return createHash("sha1").update(input).digest("hex").slice(0, len);
}

export function randomId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
}

export function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

/** True when `child` is `parent` or inside it. Both are resolved; symlinks are resolved when they exist. */
export function isInside(parent: string, child: string): boolean {
  const rp = realpathLoose(parent);
  const rc = realpathLoose(child);
  const rel = path.relative(rp, rc);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** realpath that tolerates missing leaf paths by resolving the nearest existing ancestor. */
export function realpathLoose(p: string): string {
  let current = path.resolve(p);
  const rest: string[] = [];
  for (;;) {
    try {
      const real = fs.realpathSync.native(current);
      return rest.length ? path.join(real, ...rest.reverse()) : real;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(p);
      rest.push(path.basename(current));
      current = parent;
    }
  }
}

/**
 * Runs `fn` once, `ms` after the last call and with that call's arguments.
 * With `maxMs`, calls that never pause cannot hold it off for longer than that
 * after the first of them.
 */
export function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number, maxMs = Infinity): ((...args: A) => void) & { cancel(): void } {
  let timer: NodeJS.Timeout | undefined;
  let last: A;
  let deadline = 0;
  let due = 0;
  const wrapped = (...args: A) => {
    last = args;
    const now = performance.now();
    if (!timer) deadline = now + maxMs;
    const next = Math.min(now + ms, deadline);
    // At the deadline the timer stays: setting it again on every call of a fast burst would push it back.
    if (timer && next === due) return;
    if (timer) clearTimeout(timer);
    due = next;
    timer = setTimeout(() => {
      timer = undefined;
      fn(...last);
    }, next - now);
  };
  wrapped.cancel = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
  };
  return wrapped;
}

/**
 * Runs an async task for a key with at most one execution in flight. Calls
 * that arrive while a run is in flight coalesce into exactly one follow-up run.
 */
export class KeyedSerializer {
  private readonly running = new Map<string, Promise<void>>();
  private readonly dirty = new Set<string>();

  run(key: string, task: () => Promise<void>): Promise<void> {
    const inflight = this.running.get(key);
    if (inflight) {
      this.dirty.add(key);
      return inflight.then(() => this.running.get(key) ?? Promise.resolve());
    }
    const p = (async () => {
      try {
        for (;;) {
          this.dirty.delete(key);
          try {
            await task();
          } catch (err) {
            // Something changed meanwhile: that still has to be looked at, and may go well.
            if (!this.dirty.has(key)) throw err;
          }
          if (!this.dirty.has(key)) return;
        }
      } finally {
        this.running.delete(key);
      }
    })();
    this.running.set(key, p);
    return p;
  }
}

/** Work done at once for things that each run a few processes. */
export const CONCURRENCY = Math.min(8, Math.max(2, os.availableParallelism()));

/** `fn` over all items, at most `limit` at once; results in the order of the items. After a failure no more are started. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        out[i] = await fn(items[i]!);
      } catch (err) {
        next = items.length;
        throw err;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** Agent colors: the Synapse icon's coral, mint and blue first, then violet, pink and four more. */
/**
 * Agents are told apart in greys of different brightness (the UI is black
 * and white; colour is kept for conflicts and errors). Neighbours in the
 * list differ most, so the first agents are easy to tell apart.
 */
export const AGENT_COLORS = ["#f4f4f5", "#a1a1aa", "#d4d4d8", "#8b8b94", "#e4e4e7", "#9c9ca6", "#c4c4cc", "#b4b4bc"];

/** The colours agents had before the UI went black and white, mapped to their grey by position. */
const OLD_AGENT_COLORS = ["#ff7a66", "#3ddbb4", "#5b9dff", "#b08cff", "#f59ebb", "#d9c38a", "#7dd3fc", "#c4e17f"];
export const migrateAgentColor = (c: string): string => {
  const i = OLD_AGENT_COLORS.indexOf(c.toLowerCase());
  return i < 0 ? c : AGENT_COLORS[i]!;
};

export const AGENT_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

export function truncateTail(text: string, max: number): string {
  return text.length <= max ? text : "…" + text.slice(text.length - max + 1);
}

export function lineCount(text: string): number {
  if (!text) return 0;
  let n = 1;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return text.endsWith("\n") ? n - 1 : n;
}
