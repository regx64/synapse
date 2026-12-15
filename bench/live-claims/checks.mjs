// Hidden checks for experiment E2: written down before the runs and never
// shown to the agents. They judge the code that ends up on main (or, without
// a tool, in the shared folder), not the agents' own tests.
//
// Task A (cap):      applyDiscount(total, percent, cap) takes at most `cap` off; no cap means no limit.
// Task B (validate): applyDiscount throws a RangeError when percent is below 0 or above 100.
import { execFileSync } from "node:child_process";

const SCRIPT = String.raw`
const path = require("path");
const { applyDiscount } = require(path.resolve(process.argv[1], "src/pricing.js"));
let checkout;
try { ({ checkout } = require(path.resolve(process.argv[1], "src/cart.js"))); } catch (e) { checkout = undefined; }
const near = (x, y) => typeof x === "number" && Math.abs(x - y) < 1e-9;
const throwsRange = (f) => { try { f(); return false; } catch (e) { return e instanceof RangeError; } };
const ok = (f) => { try { return !!f(); } catch (e) { return false; } };
const a = [
  ok(() => near(applyDiscount(100, 10), 90)),
  ok(() => near(applyDiscount(100, 50, 10), 90)),
  ok(() => near(applyDiscount(100, 5, 10), 95)),
  ok(() => near(applyDiscount(200, 50, 30), 170)),
].every(Boolean);
const b = [
  ok(() => near(applyDiscount(100, 10), 90)),
  throwsRange(() => applyDiscount(100, -1)),
  throwsRange(() => applyDiscount(100, 101)),
  ok(() => near(applyDiscount(100, 0), 100)),
  ok(() => near(applyDiscount(100, 100), 0)),
].every(Boolean);
const cart = ok(() => checkout && near(checkout([50, 50], 10), 90));
process.stdout.write(JSON.stringify({ a, b, cart }));
`;

/** Which tasks' behaviour the code in `dir` has: { a, b, cart } (cart: checkout still works). */
export function hiddenChecks(dir) {
  try {
    const out = execFileSync(process.execPath, ["-e", SCRIPT, dir], { encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] });
    return JSON.parse(out);
  } catch {
    return { a: false, b: false, cart: false };
  }
}
