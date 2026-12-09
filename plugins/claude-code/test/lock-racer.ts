// One racer for the lock test in sender.test.ts: waits until a shared start time, tries the
// sender lock once, then says so by making a file of its own in <tried dir>. A racer that took
// the lock keeps it, alive, until every racer has tried, so each try meets a live holder however
// late its process started. It then prints `held`, or `lost` when another took it meanwhile. A
// racer that didn't take it prints `out`.
//
//   node test/lock-racer.ts <data dir> <start time in ms> <tried dir> <racers>

import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { takeLock } from "../src/sender.ts";

const [dataDir, startAt, triedDir, racers] = process.argv.slice(2);
if (dataDir === undefined || startAt === undefined || triedDir === undefined) {
  throw new Error("usage: <data dir> <start> <tried dir> <racers>");
}
const count = Number(racers);
if (!Number.isSafeInteger(count) || count < 1) throw new Error("racers is a whole number");

while (Date.now() < Number(startAt)) {
  // Spin, so racers that started in time reach the lock in the same few milliseconds.
}
const lock = takeLock(dataDir, Date.now());
writeFileSync(join(triedDir, String(process.pid)), "", { flag: "wx" });
if (lock === undefined) {
  console.log("out");
} else {
  while (readdirSync(triedDir).length < count) await sleep(5);
  console.log(lock.held() ? "held" : "lost");
}
