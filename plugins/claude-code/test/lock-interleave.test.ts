// The lock under every order of steps. Each scenario pauses one taker at its k-th file call, runs a
// second taker there, pauses the first again at its j-th call and runs a third. Files may be made
// to look older first, as when a taker stalls. Whatever the order, no two takers may come out
// holding the lock, and a taker that came out holding it still does: nobody released it, and every
// taker runs in this process, alive, so none of their locks can be stale.

import {
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const control = vi.hoisted(() => ({
  beforeCall: undefined as (() => void) | undefined,
  // Under a moved clock, a file is written at the clock's time, as it would be after a real wait.
  stampWrites: false,
  // When set, each file call's name and file, in order.
  calls: undefined as string[] | undefined,
}));

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  const paused =
    <A extends unknown[], R>(call: (...args: A) => R, name = call.name) =>
    (...args: A): R => {
      control.calls?.push(`${name} ${String(args[0]).split("/").pop()}`);
      control.beforeCall?.();
      return call(...args);
    };
  return {
    ...fs,
    openSync: paused(fs.openSync),
    readdirSync: paused(fs.readdirSync),
    writeFileSync: paused((...args: Parameters<typeof fs.writeFileSync>) => {
      fs.writeFileSync(...args);
      const [path] = args;
      if (control.stampWrites && typeof path === "string") {
        fs.utimesSync(path, new Date(Date.now()), new Date(Date.now()));
      }
    }, "writeFileSync"),
    linkSync: paused(fs.linkSync),
    renameSync: paused(fs.renameSync),
    rmSync: paused(fs.rmSync),
    utimesSync: paused(fs.utimesSync),
  };
});

const { LOCK_FILE, LOCK_STALE_MS, takeLock } = await import("../src/sender.ts");
const { takeOldLock } = await import("./old-lock.ts");
type Lock = NonNullable<ReturnType<typeof takeLock>>;
type Taker = (dir: string, now: number) => Lock | undefined;

const MINUTE = 60 * 1000;
let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "lock-interleave-")));
});

afterEach(() => {
  control.beforeCall = undefined;
  rmSync(root, { recursive: true, force: true });
});

/** Sets every file in `dir` back by `ms`, as a taker that stalls that long would find them. */
function age(dir: string, ms: number): void {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const at = new Date(statSync(path).mtimeMs - ms);
    utimesSync(path, at, at);
  }
}

/** A lock left by a sender that died: no process, untouched for 10 minutes. */
function deadLock(dir: string): void {
  const path = join(dir, LOCK_FILE);
  writeFileSync(path, JSON.stringify({ id: "dead", pid: 0 }));
  const old = new Date(Date.now() - 10 * MINUTE);
  utimesSync(path, old, old);
}

/** What a sender that crashed mid-takeover leaves behind, under the names this or an older version used. */
function crashedTakeover(dir: string): void {
  deadLock(dir);
  const guard = join(dir, `${LOCK_FILE}.takeover`);
  writeFileSync(guard, "crashed");
  const old = new Date(Date.now() - 10 * MINUTE);
  utimesSync(guard, old, old);
}

interface Scenario {
  start: string;
  k: number;
  j: number;
  stall: number;
}

/** Runs one scenario and returns the locks the three takers came out with. */
function play(
  dir: string,
  scenario: Scenario,
  takers: Taker[] = [takeLock, takeLock, takeLock],
): (Lock | undefined)[] {
  const [first, second, third] = takers as [Taker, Taker, Taker];
  const taken: (Lock | undefined)[] = [];
  let calls = 0;
  const pauses = new Map<number, () => void>([
    [scenario.k, () => taken.push(second(dir, Date.now()))],
    [scenario.j, () => taken.push(third(dir, Date.now()))],
  ]);
  control.beforeCall = () => {
    const at = calls;
    calls += 1;
    const run = pauses.get(at);
    if (run === undefined) return;
    pauses.delete(at);
    const outer = control.beforeCall;
    control.beforeCall = undefined;
    if (scenario.stall > 0) age(dir, scenario.stall);
    run();
    control.beforeCall = outer;
  };
  taken.unshift(first(dir, Date.now()));
  control.beforeCall = undefined;
  return taken;
}

/** Each way the scenario went wrong: two came out holding, or one came out and lost it. */
function brokenBy(dir: string, scenario: Scenario, takers?: Taker[]): string | undefined {
  const taken = play(dir, scenario, takers).filter((lock) => lock !== undefined);
  const holding = taken.filter((lock) => lock.held()).length;
  for (const lock of taken) lock.release();
  if (taken.length <= 1 && holding === taken.length) return undefined;
  return `${JSON.stringify(scenario)}: ${taken.length} came out holding, ${holding} still hold`;
}

const STARTS: Record<string, (dir: string) => void> = {
  "a dead lock": deadLock,
  "a crashed takeover": crashedTakeover,
};

// 11 s: past the time after which a guard counted as left by a crash.
const STALLS = [0, 11_000];

describe("the lock, whatever the order", () => {
  it("never lets two takers come out holding it, nor a holder lose it", () => {
    const broken: string[] = [];
    let scenarios = 0;
    for (const [start, setUp] of Object.entries(STARTS)) {
      for (const stall of STALLS) {
        for (let k = 0; k < 40; k += 1) {
          for (let j = k; j < 40; j += 1) {
            const dir = mkdtempSync(join(root, "s-"));
            setUp(dir);
            scenarios += 1;
            const broke = brokenBy(dir, { start, k, j, stall });
            if (broke !== undefined) broken.push(broke);
          }
        }
      }
    }
    expect(scenarios).toBeGreaterThan(3000);
    expect(broken.slice(0, 5)).toEqual([]);
  }, 60_000);

  it("is taken by one of the takers when the lock was left by a dead sender", () => {
    let none = 0;
    for (let k = 0; k < 40; k += 1) {
      const dir = mkdtempSync(join(root, "l-"));
      deadLock(dir);
      const taken = play(dir, { start: "a dead lock", k, j: 40, stall: 0 });
      if (taken.every((lock) => lock === undefined)) none += 1;
      for (const lock of taken) lock?.release();
    }
    expect(none).toBe(0);
  });

  it("is taken over from a taker that crashed at any step, once its files are past LOCK_STALE_MS", () => {
    const blocked: string[] = [];
    for (const [start, setUp] of Object.entries(STARTS)) {
      for (let k = 0; k < 40; k += 1) {
        const dir = mkdtempSync(join(root, "c-"));
        setUp(dir);
        let calls = 0;
        control.beforeCall = () => {
          calls += 1;
          if (calls > k) throw new Error("crashed");
        };
        try {
          takeLock(dir, Date.now());
        } catch {
          // The crash: whatever it left stays.
        }
        control.beforeCall = undefined;
        age(dir, LOCK_STALE_MS + 1000);
        const lock = takeLock(dir, Date.now());
        if (lock?.held() !== true)
          blocked.push(`${start}, crashed at call ${k}: ${readdirSync(dir).join(", ")}`);
        lock?.release();
      }
    }
    expect(blocked).toEqual([]);
  });

  it("takes over a lock whose pid now belongs to another live process, once untouched for LOCK_STALE_MS", () => {
    const path = join(root, LOCK_FILE);
    // This test's own pid stands for a process that took the dead sender's pid.
    writeFileSync(path, JSON.stringify({ id: "dead", pid: process.pid }));
    expect(takeLock(root, Date.now())).toBeUndefined();
    const old = new Date(Date.now() - LOCK_STALE_MS - 1000);
    utimesSync(path, old, old);
    expect(takeLock(root, Date.now())?.held()).toBe(true);
  });
});

/** Runs `first`, doing each step in `steps` before its file call of that number. */
function schedule(dir: string, first: Taker, steps: Map<number, () => void>): Lock | undefined {
  let calls = 0;
  control.beforeCall = () => {
    const step = steps.get(calls);
    calls += 1;
    if (step === undefined) return;
    steps.delete(calls - 1);
    const outer = control.beforeCall;
    control.beforeCall = undefined;
    step();
    control.beforeCall = outer;
  };
  try {
    return first(dir, Date.now());
  } finally {
    control.beforeCall = undefined;
  }
}

/** Two came out holding, or one came out and lost it. */
function broke(taken: (Lock | undefined)[]): boolean {
  const out = taken.filter((lock) => lock !== undefined);
  const holding = out.filter((lock) => lock.held()).length;
  for (const lock of out) lock.release();
  return out.length > 1 || holding !== out.length;
}

describe("the lock, when its holder or a taker stalls", () => {
  it("is never moved aside by a taker after its stalled holder wakes and releases it", () => {
    const broken: string[] = [];
    for (let k = 0; k < 40; k += 1) {
      for (let j = k; j < 40; j += 1) {
        const dir = mkdtempSync(join(root, "h-"));
        const holder = takeLock(dir, Date.now());
        // The holder stalls past LOCK_STALE_MS: its lock looks left behind, though it lives.
        age(dir, LOCK_STALE_MS + 1000);
        const taken: (Lock | undefined)[] = [];
        const steps = new Map<number, () => void>([
          [
            k,
            () => {
              holder?.release();
              taken.push(takeLock(dir, Date.now()));
            },
          ],
          [j + 1, () => taken.push(takeLock(dir, Date.now()))],
        ]);
        taken.unshift(schedule(dir, takeLock, steps));
        if (broke(taken)) broken.push(`k=${k}, j=${j}`);
      }
    }
    expect(broken.slice(0, 5)).toEqual([]);
  }, 60_000);

  it("counts a claim's age from when it was made, so a taker that stalls before claiming keeps it", () => {
    const real = Date.now.bind(Date);
    let ahead = 0;
    vi.spyOn(Date, "now").mockImplementation(() => real() + ahead);
    control.stampWrites = true;
    // The first taker's calls up to the one that stamps its claim. A stall after that is a stall
    // inside the takeover, which only a claim's age bounds: the limit the lock states.
    const probe = mkdtempSync(join(root, "probe-"));
    deadLock(probe);
    control.calls = [];
    takeLock(probe, Date.now());
    const stamped = control.calls.findIndex((call) =>
      /^utimesSync \S+\.takeover-\w+\.\d+$/.test(call),
    );
    control.calls = undefined;
    expect(stamped).toBeGreaterThan(0);
    const broken: string[] = [];
    try {
      for (let k = 0; k <= stamped; k += 1) {
        for (let j = k + 1; j < 40; j += 1) {
          // The third taker comes just after the second: in the gap where a lock moved aside is put back.
          for (let l = j + 1; l < Math.min(j + 5, 41); l += 1) {
            const dir = mkdtempSync(join(root, "b-"));
            deadLock(dir);
            const taken: (Lock | undefined)[] = [];
            const steps = new Map<number, () => void>([
              // The first taker stalls just short of LOCK_STALE_MS before it claims...
              [k, () => (ahead += LOCK_STALE_MS - 5000)],
              // ...and 11 s more once it has: past a guard's life, not a claim's.
              [
                j,
                () => {
                  ahead += 11_000;
                  taken.push(takeLock(dir, Date.now()));
                },
              ],
              [l, () => taken.push(takeLock(dir, Date.now()))],
            ]);
            taken.unshift(schedule(dir, takeLock, steps));
            if (broke(taken)) broken.push(`k=${k}, j=${j}, l=${l}`);
          }
        }
      }
    } finally {
      control.calls = undefined;
      control.stampWrites = false;
      vi.restoreAllMocks();
    }
    expect(broken.slice(0, 5)).toEqual([]);
  }, 60_000);
});

// While a session started before an update stays open, it runs the old release's sender. The new
// code stays on send.lock, so the old one sees every lock it holds. Neither takes the other's
// lock unless it is stale. Two old senders can still both come out holding when one stalls
// past the guard's 10 s, as they could before; the new code can't change the old one's steps.
describe("the lock, beside the release before it", () => {
  const MIXES: Record<string, Taker[]> = {
    "new, old, old": [takeLock, takeOldLock, takeOldLock],
    "old, new, new": [takeOldLock, takeLock, takeLock],
    "new, old, new": [takeLock, takeOldLock, takeLock],
    "old, new, old": [takeOldLock, takeLock, takeOldLock],
    "new, new, old": [takeLock, takeLock, takeOldLock],
    "old, old, new": [takeOldLock, takeOldLock, takeLock],
  };

  it("never lets an old and a new sender both come out holding, when none stalls", () => {
    const broken: string[] = [];
    for (const [mix, takers] of Object.entries(MIXES)) {
      for (const [start, setUp] of Object.entries(STARTS)) {
        for (let k = 0; k < 40; k += 1) {
          for (let j = k; j < 40; j += 1) {
            const dir = mkdtempSync(join(root, "m-"));
            setUp(dir);
            const broke = brokenBy(dir, { start, k, j, stall: 0 }, takers);
            if (broke !== undefined) broken.push(`${mix}: ${broke}`);
          }
        }
      }
    }
    expect(broken.slice(0, 5)).toEqual([]);
  }, 120_000);

  it("holds send.lock itself, which an old sender reads as held", () => {
    const lock = takeLock(root, Date.now());
    expect(lock?.held()).toBe(true);
    expect(takeOldLock(root, Date.now())).toBeUndefined();
    lock?.release();
    const old = takeOldLock(root, Date.now());
    expect(takeLock(root, Date.now())).toBeUndefined();
    old?.release();
  });
});
