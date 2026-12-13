// One hook-stats call in a process of its own, for hook-stats.test.ts: a call that blocks can be
// timed out from outside, where in the test's own process it would hang the whole run. Prints
// `returned` once the call does. Makes no request.
//
//   node test/hook-stats-child.ts <record|take> <data dir>

import { recordHookRun, takeHookStats } from "../src/hook-stats.ts";

const [mode, dataDir] = process.argv.slice(2);
if (dataDir === undefined) throw new Error("Usage: hook-stats-child.ts <record|take> <data dir>");
if (mode === "record") {
  recordHookRun(dataDir, { hook: "prompt", outcome: "answered", ms: 1, lines: 1, chars: 1 });
} else {
  takeHookStats(dataDir, "claude-code", "0.0.0");
}
console.log("returned");
