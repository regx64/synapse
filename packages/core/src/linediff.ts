/**
 * Line diffs in memory (Myers' algorithm), for decisions made while an agent
 * edits: which lines of a file an edit changes, and where they are in the
 * base version. No git call: it runs on every edit.
 */

/** A change: lines [oldStart, oldStart + oldCount) of the old text became [newStart, newStart + newCount) of the new (1-based). */
export interface Hunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
}

/** Above this many lines or differences, the whole file counts as changed (no exact diff). */
const MAX_LINES = 20_000;
const MAX_EDITS = 4_000;

export const splitLines = (text: string) => (text === "" ? [] : text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n"));

/** The hunks between two texts; undefined when too large to diff exactly. */
export function diffLines(oldText: string, newText: string): Hunk[] | undefined {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  // Common prefix and suffix first: most edits are small.
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const A = a.slice(pre, a.length - suf);
  const B = b.slice(pre, b.length - suf);
  if (!A.length && !B.length) return [];
  if (A.length + B.length > MAX_LINES) return undefined;
  const ops = myers(A, B);
  if (!ops) return undefined;
  // ops: per position, which lines are kept; build hunks from runs of changes.
  const hunks: Hunk[] = [];
  let i = 0;
  let j = 0;
  let k = 0;
  while (k < ops.length) {
    if (ops[k] === "=") {
      i++;
      j++;
      k++;
      continue;
    }
    const h: Hunk = { oldStart: pre + i + 1, oldCount: 0, newStart: pre + j + 1, newCount: 0 };
    while (k < ops.length && ops[k] !== "=") {
      if (ops[k] === "-") (h.oldCount++, i++);
      else (h.newCount++, j++);
      k++;
    }
    hunks.push(h);
  }
  return hunks;
}

/** Edit script: "=" keep, "-" delete from a, "+" insert from b. Undefined past MAX_EDITS. */
function myers(a: string[], b: string[]): string[] | undefined {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  const offset = max + 1;
  let v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d++) {
    if (d > MAX_EDITS) return undefined;
    // Only the diagonals step d can reach (-d-1…d+1): a copy of all of v per step
    // costs (n+m)×d, gigabytes for long files.
    trace.push(v.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!) ? v[offset + k + 1]! : v[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) (x++, y++);
      v[offset + k] = x;
      if (x >= n && y >= m) return backtrack(trace, d, n, m);
    }
  }
  return undefined;
}

function backtrack(trace: Int32Array[], d: number, n: number, m: number): string[] {
  const ops: string[] = [];
  let x = n;
  let y = m;
  for (let step = d; step > 0; step--) {
    const row = trace[step]!;
    const at = (kk: number) => row[kk + step + 1]!;
    const k = x - y;
    const prevK = k === -step || (k !== step && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) (ops.push("="), x--, y--);
    if (x === prevX) (ops.push("+"), y--);
    else (ops.push("-"), x--);
  }
  while (x > 0 && y > 0) (ops.push("="), x--, y--);
  return ops.reverse();
}

/** The lines from the first to the last difference between two texts, as an edit's old and new text. */
export function changedPart(oldText: string, newText: string): { old_string: string; new_string: string } {
  const a = oldText.split("\n");
  const b = newText.split("\n");
  let from = 0;
  while (from < a.length && from < b.length && a[from] === b[from]) from++;
  let end = 0;
  while (end < a.length - from && end < b.length - from && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return { old_string: a.slice(from, a.length - end).join("\n"), new_string: b.slice(from, b.length - end).join("\n") };
}

/**
 * Lines a set of hunks covers in the old text, as closed ranges [from, to];
 * a pure insertion is a point between two lines (start - 0.5).
 */
export function oldRanges(hunks: Hunk[]): [number, number][] {
  return hunks.map((h) => (h.oldCount ? [h.oldStart, h.oldStart + h.oldCount - 1] : [h.oldStart - 0.5, h.oldStart - 0.5]));
}

/** Lines a set of hunks covers in the new text. */
export function newRanges(hunks: Hunk[]): [number, number][] {
  return hunks.map((h) => (h.newCount ? [h.newStart, h.newStart + h.newCount - 1] : [h.newStart - 0.5, h.newStart - 0.5]));
}

/**
 * A line of the new text, as a position in the old text (through `hunks`,
 * old → new). Lines inside a change map onto that change's old range.
 */
export function toOld(line: number, hunks: Hunk[]): [number, number] {
  let shift = 0;
  for (const h of hunks) {
    if (line < h.newStart) break;
    if (line < h.newStart + Math.max(1, h.newCount) && h.newCount > 0) {
      return h.oldCount ? [h.oldStart, h.oldStart + h.oldCount - 1] : [h.oldStart - 0.5, h.oldStart - 0.5];
    }
    shift += h.oldCount - h.newCount;
  }
  return [line + shift, line + shift];
}

/** Ranges that overlap or touch (git refuses to merge changes on adjacent lines too). */
export function touching(a: [number, number][], b: [number, number][], gap = 1): [number, number] | undefined {
  for (const [s1, e1] of a) for (const [s2, e2] of b) if (s1 <= e2 + gap && s2 <= e1 + gap) return [Math.max(1, Math.floor(Math.min(s1, s2))), Math.ceil(Math.max(e1, e2))];
  return undefined;
}

/**
 * How alike two texts are, 0 to 1: the share of lines kept, counted on the
 * larger text. Git takes a deleted file and an added one at least half
 * alike as one file moved (rename detection), and so does Synapse.
 */
export function similarity(a: string, b: string): number {
  if (a === b) return 1;
  const la = splitLines(a).length;
  const lb = splitLines(b).length;
  const most = Math.max(la, lb);
  if (!most) return 1;
  const hunks = diffLines(a, b);
  if (!hunks) return 0;
  const removed = hunks.reduce((n, h) => n + h.oldCount, 0);
  return (la - removed) / most;
}
