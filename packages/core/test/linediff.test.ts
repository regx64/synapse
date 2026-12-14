import { test } from "node:test";
import assert from "node:assert/strict";
import { diffLines, oldRanges, splitLines, toOld, touching } from "../src/linediff.js";

/** Checks hunks describe old → new: lines outside them are equal and in order, counts add up. */
function check(oldText: string, newText: string) {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  const hunks = diffLines(oldText, newText)!;
  let i = 0;
  let j = 0;
  for (const h of hunks) {
    while (i < h.oldStart - 1) assert.equal(a[i++], b[j++]);
    assert.equal(j, h.newStart - 1);
    i += h.oldCount;
    j += h.newCount;
  }
  while (i < a.length) assert.equal(a[i++], b[j++]);
  assert.equal(j, b.length);
  return hunks;
}

test("hunks describe the change exactly", () => {
  assert.deepEqual(check("a\nb\nc\n", "a\nb\nc\n"), []);
  assert.deepEqual(check("a\nb\nc\n", "a\nB\nc\n"), [{ oldStart: 2, oldCount: 1, newStart: 2, newCount: 1 }]);
  assert.deepEqual(check("a\nc\n", "a\nb\nc\n"), [{ oldStart: 2, oldCount: 0, newStart: 2, newCount: 1 }]);
  assert.deepEqual(check("a\nb\nc\n", "a\nc\n"), [{ oldStart: 2, oldCount: 1, newStart: 2, newCount: 0 }]);
  check("", "x\ny\n");
  check("x\ny\n", "");
  // Random edits.
  let seed = 7;
  const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
  for (let round = 0; round < 200; round++) {
    const a = Array.from({ length: rnd(40) }, () => `l${rnd(8)}`);
    const b = [...a];
    for (let e = rnd(6); e > 0; e--) {
      const at = rnd(b.length + 1);
      const r = rnd(3);
      if (r === 0) b.splice(at, 0, `n${rnd(8)}`);
      else if (r === 1 && b.length) b.splice(Math.min(at, b.length - 1), 1);
      else if (b.length) b[Math.min(at, b.length - 1)] = `m${rnd(8)}`;
    }
    check(a.join("\n") + "\n", b.join("\n") + "\n");
  }
});

test("lines map back to the old text, and ranges that touch are found", () => {
  const hunks = diffLines("a\nb\nc\nd\n", "a\nX\nY\nb\nc\nd\n")!; // two lines inserted after a
  assert.deepEqual(toOld(1, hunks), [1, 1]);
  assert.deepEqual(toOld(2, hunks), [1.5, 1.5]); // inside the insertion
  assert.deepEqual(toOld(4, hunks), [2, 2]); // b moved down by two
  assert.deepEqual(oldRanges(hunks), [[1.5, 1.5]]);
  assert.ok(touching([[3, 5]], [[6, 6]]), "adjacent lines touch");
  assert.equal(touching([[3, 5]], [[7, 9]]), undefined);
  assert.ok(touching([[1.5, 1.5]], [[2, 2]]));
});
