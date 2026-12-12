// The lock under every order of steps. Each scenario pauses one taker at its k-th file call, runs a
// second taker there, pauses the first again at its j-th call and runs a third. Files may be made
// to look older first, as when a taker stalls. Whatever the order, no two takers may come out
// holding the lock, and a taker that came out holding it still does: nobody released it, and every
// taker runs in this process, alive, so none of their locks can be stale.
//
// The scenarios run on a file system held in memory (memory-fs.ts). On disk their 690,000 file
// calls took two minutes on an idle Mac and timed out under load. Each scenario runs twice: once
// with directories listed sorted, as APFS lists them, and once in the scenario's own seeded order,
// so the lock meets claims in every order a file system may list them and never fewer than in the
// sorted order alone. The last describe runs a sample on disk as well, in the same orders, and
// requires the same calls with the same outcomes.

import { createHash } from "node:crypto";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seededOrder } from "./memory-fs.ts";

const control = vi.hoisted(() => ({
  beforeCall: undefined as (() => void) | undefined,
  // Under a moved clock, a file is written at the clock's time, as it would be after a real wait.
  stampWrites: false,
  // When set, each file call's name and file, in order.
  calls: undefined as string[] | undefined,
  // When set, file calls go to the disk rather than to memory.
  disk: false,
  // When set, the order each listing comes in, on disk and in memory alike.
  order: undefined as ((names: readonly string[]) => string[]) | undefined,
  // When set, each paused file call's name, file and outcome, with random ids masked.
  trace: undefined as string[] | undefined,
}));

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  const { tmpdir: systemTmpdir } = await import("node:os");
  const { memoryFs } = await import("./memory-fs.ts");
  // The kernel's clock, which a mocked Date.now never moves.
  const wallClock = () => performance.timeOrigin + performance.now();
  const listed = (names: readonly string[]) => control.order?.(names) ?? [...names];
  const memory = memoryFs([systemTmpdir()], wallClock, fs.constants, listed);
  const routed =
    (name: keyof typeof memory) =>
    (...args: unknown[]): unknown =>
      // Disk listings take the order memory's do, so a scenario runs the same way on both.
      name === "readdirSync" && control.disk
        ? listed([...fs.readdirSync(String(args[0]))].sort())
        : Reflect.apply(control.disk ? fs[name] : memory[name], undefined, args);
  const paused =
    (name: keyof typeof memory) =>
    (...args: unknown[]): unknown => {
      control.calls?.push(`${name} ${String(args[0]).split("/").pop()}`);
      control.beforeCall?.();
      if (control.trace === undefined) return routed(name)(...args);
      const mask = (text: string) => text.replace(/[0-9a-f]{32}/g, "<id>");
      // A listing is of a scenario's directory, whose random name differs: its names are kept.
      const file = name === "readdirSync" ? "<dir>" : mask(String(args[0]).split("/").pop() ?? "");
      try {
        const result = routed(name)(...args);
        // A listing is compared as a set of names: its order is the scenario's, not the disk's.
        const names = Array.isArray(result) ? result.map(String).map(mask).sort() : undefined;
        control.trace.push(
          `${name} ${file} ok${names === undefined ? "" : ` [${names.join(" ")}]`}`,
        );
        return result;
      } catch (error) {
        control.trace.push(`${name} ${file} ${String(Reflect.get(Object(error), "code"))}`);
        throw error;
      }
    };
  // Every other function throws in memory, so a call it doesn't hold can't reach the disk unseen.
  // On the disk it runs, so a lock that starts making one answers differently there.
  const unheld = Object.fromEntries(
    Object.entries(fs).map(([key, value]) => [
      key,
      typeof value === "function"
        ? (...args: unknown[]): unknown => {
            if (control.disk) return Reflect.apply(value, fs, args);
            throw new Error(`memory-fs does not hold ${key}`);
          }
        : value,
    ]),
  );
  const writeFileSync = paused("writeFileSync");
  return {
    ...unheld,
    closeSync: routed("closeSync"),
    existsSync: routed("existsSync"),
    fstatSync: routed("fstatSync"),
    mkdtempSync: routed("mkdtempSync"),
    readFileSync: routed("readFileSync"),
    realpathSync: routed("realpathSync"),
    statSync: routed("statSync"),
    openSync: paused("openSync"),
    readdirSync: paused("readdirSync"),
    writeFileSync: (...args: unknown[]) => {
      writeFileSync(...args);
      const [path] = args;
      if (control.stampWrites && typeof path === "string") {
        routed("utimesSync")(path, new Date(Date.now()), new Date(Date.now()));
      }
    },
    linkSync: paused("linkSync"),
    renameSync: paused("renameSync"),
    rmSync: paused("rmSync"),
    utimesSync: paused("utimesSync"),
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
  control.order = undefined;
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

/** A file left by a sender that died: no process, untouched for 10 minutes. */
function leftByDead(path: string): void {
  writeFileSync(path, JSON.stringify({ id: "dead", pid: 0 }));
  const old = new Date(Date.now() - 10 * MINUTE);
  utimesSync(path, old, old);
}

/** A lock left by a sender that died. */
function deadLock(dir: string): void {
  leftByDead(join(dir, LOCK_FILE));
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

/** A seed of its own for each scenario and mix of takers, so a failure runs again the same way. */
function seedOf(scenario: Scenario, takers: Taker[]): number {
  const key = `${JSON.stringify(scenario)} ${takers.map((t) => (t === takeLock ? "new" : "old"))}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193);
  return hash >>> 0;
}

// Sorted, a lock's file comes before its claims and the claims come in number order. Shuffled,
// they come in any order, but a given one in only about half the listings.
const ORDERS = ["sorted", "shuffled"] as const;
type Order = (typeof ORDERS)[number];

/**
 * Runs one scenario and returns the locks the three takers came out with. Its listings come in
 * `order` until the next scenario, its releases included.
 */
function play(
  dir: string,
  scenario: Scenario,
  order: Order,
  takers: Taker[] = [takeLock, takeLock, takeLock],
): (Lock | undefined)[] {
  control.order = order === "sorted" ? undefined : seededOrder(seedOf(scenario, takers));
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
function brokenBy(
  dir: string,
  scenario: Scenario,
  order: Order,
  takers?: Taker[],
): string | undefined {
  const taken = play(dir, scenario, order, takers).filter((lock) => lock !== undefined);
  const holding = taken.filter((lock) => lock.held()).length;
  for (const lock of taken) lock.release();
  if (taken.length <= 1 && holding === taken.length) return undefined;
  return `${JSON.stringify(scenario)}, ${order}: ${taken.length} came out holding, ${holding} still hold`;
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
            scenarios += 1;
            for (const order of ORDERS) {
              const dir = mkdtempSync(join(root, "s-"));
              setUp(dir);
              const broke = brokenBy(dir, { start, k, j, stall }, order);
              if (broke !== undefined) broken.push(broke);
            }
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
      for (const order of ORDERS) {
        const dir = mkdtempSync(join(root, "l-"));
        deadLock(dir);
        const taken = play(dir, { start: "a dead lock", k, j: 40, stall: 0 }, order);
        if (taken.every((lock) => lock === undefined)) none += 1;
        for (const lock of taken) lock?.release();
      }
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

/** The file calls `run` makes, by name and file. */
function callsOf(run: () => void): string[] {
  const outer = control.calls;
  const calls: string[] = [];
  control.calls = calls;
  try {
    run();
  } finally {
    control.calls = outer;
  }
  return calls;
}

/** Runs `take`, doing `step` once, before its first file call that matches `call`. */
function interrupted<T>(call: RegExp, step: (made: string) => void, take: () => T): T {
  let ran = false;
  const calls: string[] = [];
  control.calls = calls;
  control.beforeCall = () => {
    const made = calls.at(-1) ?? "";
    if (!call.test(made)) return;
    ran = true;
    control.beforeCall = undefined;
    step(made);
  };
  try {
    const result = take();
    // A step that never ran would leave the test passing for nothing.
    expect(ran).toBe(true);
    return result;
  } finally {
    control.beforeCall = undefined;
    control.calls = undefined;
  }
}

// The schedules above let through a lock missing any one of these checks, so each gets the one
// order of steps that needs it.
describe("the lock's checks, one at a time", () => {
  const lockPath = () => join(root, LOCK_FILE);
  const guardPath = () => `${lockPath()}.takeover`;
  const another = JSON.stringify({ id: "another", pid: process.pid });
  const take = () => takeLock(root, Date.now());

  it("comes out empty-handed when its new lock is taken over before it reads it back", () => {
    let second: Lock | undefined;
    const first = interrupted(
      /^openSync send\.lock$/,
      () => {
        age(root, LOCK_STALE_MS + 1000);
        second = take();
      },
      take,
    );
    expect(second?.held()).toBe(true);
    expect(first).toBeUndefined();
  });

  it("puts back a lock it moved aside that is not the one it judged stale", () => {
    // Only a sender of the release before claims releases outside the guard.
    const old = takeOldLock(root, Date.now());
    age(root, LOCK_STALE_MS + 1000);
    let second: Lock | undefined;
    const first = interrupted(
      /^renameSync send\.lock$/,
      () => {
        old?.release();
        second = take();
      },
      take,
    );
    expect(second?.held()).toBe(true);
    expect(first).toBeUndefined();
  });

  it("leaves a takeover guard that another sender has made since", () => {
    deadLock(root);
    interrupted(
      /^renameSync send\.lock$/,
      () => {
        // Past a guard's life, another removes it and makes its own.
        rmSync(guardPath());
        writeFileSync(guardPath(), another);
      },
      take,
    );
    expect(readFileSync(guardPath(), "utf8")).toBe(another);
  });

  /** Claims to take over the lock in `root` are this path and a number. */
  function claimBase(): string {
    const lock = `${statSync(lockPath()).ino}\n${readFileSync(lockPath(), "utf8")}`;
    const key = createHash("sha256").update(lock).digest("hex").slice(0, 32);
    return `${lockPath()}.takeover-${key}`;
  }

  // A file system may list claims in any order, so each case runs with the lowest number first
  // and last.
  const LISTINGS = [
    ["lowest first", (names: readonly string[]) => [...names].sort()],
    ["highest first", (names: readonly string[]) => [...names].sort().reverse()],
  ] as const;

  describe.each(LISTINGS)("with claims listed %s", (_, order) => {
    let base: string;

    beforeEach(() => {
      control.order = order;
      deadLock(root);
      base = claimBase();
    });

    it("makes no claim beside a live one, which could make its maker withdraw", () => {
      leftByDead(`${base}.0`);
      writeFileSync(`${base}.1`, another);
      const made = callsOf(() => expect(take()).toBeUndefined());
      expect(made.length).toBeGreaterThan(0);
      expect(made.filter((call) => /^writeFileSync \S+\.takeover-/.test(call))).toEqual([]);
    });

    it("withdraws when a live claim turns up beside its own", () => {
      const taken = interrupted(
        /^writeFileSync \S+\.takeover-\w+\.0\.\w+$/,
        () => {
          // Claimants that listed while claims since removed were there take later numbers.
          leftByDead(`${base}.1`);
          writeFileSync(`${base}.2`, another);
        },
        take,
      );
      expect(taken).toBeUndefined();
    });

    it("numbers its claim past every one there", () => {
      leftByDead(`${base}.0`);
      leftByDead(`${base}.1`);
      expect(take()?.held()).toBe(true);
    });
  });

  it("turns no taker away while it releases a lock it has lost", () => {
    const came: (boolean | undefined)[] = [];
    // A second taker before each file call the release makes, one call per run.
    for (let k = 0; k < 10; k += 1) {
      const dir = mkdtempSync(join(root, "r-"));
      const lost = takeLock(dir, Date.now());
      rmSync(join(dir, LOCK_FILE));
      deadLock(dir);
      const release = () => {
        lost?.release();
        return undefined;
      };
      const second = () => came.push(takeLock(dir, Date.now())?.held());
      schedule(dir, release, new Map([[k, second]]));
    }
    expect(came.length).toBeGreaterThan(0);
    expect(came.filter((held) => held !== true)).toEqual([]);
  });

  it("leaves the lock of a sender that took over while it was releasing", () => {
    const holder = take();
    age(root, LOCK_STALE_MS + 1000);
    let second: Lock | undefined;
    interrupted(
      /^openSync send\.lock\.takeover$/,
      () => {
        second = take();
      },
      () => holder?.release(),
    );
    expect(second?.held()).toBe(true);
  });
});

// While a session started before an update stays open, it runs the old release's sender. The new
// code stays on send.lock, so the old one sees every lock it holds. Neither takes the other's
// lock unless it is stale. Two old senders can still both come out holding when one stalls
// past the guard's 10 s, as they could before; the new code can't change the old one's steps.
const MIXES: Record<string, Taker[]> = {
  "new, old, old": [takeLock, takeOldLock, takeOldLock],
  "old, new, new": [takeOldLock, takeLock, takeLock],
  "new, old, new": [takeLock, takeOldLock, takeLock],
  "old, new, old": [takeOldLock, takeLock, takeOldLock],
  "new, new, old": [takeLock, takeLock, takeOldLock],
  "old, old, new": [takeOldLock, takeOldLock, takeLock],
};

describe("the lock, beside the release before it", () => {
  it("never lets an old and a new sender both come out holding, when none stalls", () => {
    const broken: string[] = [];
    for (const [mix, takers] of Object.entries(MIXES)) {
      for (const [start, setUp] of Object.entries(STARTS)) {
        for (let k = 0; k < 40; k += 1) {
          for (let j = k; j < 40; j += 1) {
            for (const order of ORDERS) {
              const dir = mkdtempSync(join(root, "m-"));
              setUp(dir);
              const broke = brokenBy(dir, { start, k, j, stall: 0 }, order, takers);
              if (broke !== undefined) broken.push(`${mix}: ${broke}`);
            }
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

// The memory stands in for the disk only while it answers the lock as the disk does. A sample of
// the scenarios above, across both starts, both stalls and every mix of old and new takers, runs
// on each, and must make the same calls with the same outcomes and end the same way.
describe("the file system the scenarios run on", () => {
  it("answers every call of a sample of scenarios as the disk does", () => {
    const mixes: Taker[][] = [[takeLock, takeLock, takeLock], ...Object.values(MIXES)];
    const starts = Object.entries(STARTS);
    const sample = Array.from({ length: 24 }, (_, i) => {
      const k = (i * 7) % 40;
      const [start, setUp] = starts[i % starts.length] as [string, (dir: string) => void];
      const scenario = { start, k, j: k + ((i * 11) % (40 - k)), stall: STALLS[(i >> 1) % 2] ?? 0 };
      return { scenario, setUp, takers: mixes[i % mixes.length] as Taker[] };
    });
    const run = (base: string) =>
      sample.flatMap(({ scenario, setUp, takers }) =>
        ORDERS.map((order) => {
          const dir = mkdtempSync(join(base, "s-"));
          control.trace = [];
          try {
            setUp(dir);
            const taken = play(dir, scenario, order, takers).filter((lock) => lock !== undefined);
            const holding = taken.filter((lock) => lock.held()).length;
            for (const lock of taken) lock.release();
            return { scenario, order, out: taken.length, holding, calls: control.trace };
          } finally {
            control.trace = undefined;
          }
        }),
      );
    const inMemory = run(root);
    control.disk = true;
    const disk = realpathSync(mkdtempSync(join(tmpdir(), "lock-disk-")));
    try {
      expect(inMemory).toEqual(run(disk));
    } finally {
      rmSync(disk, { recursive: true, force: true });
      control.disk = false;
    }
    // Every sample ran a takeover, so the comparison covers links, renames and claims.
    for (const { calls } of inMemory) {
      expect(calls.some((call) => call.startsWith("renameSync"))).toBe(true);
    }
  });
});
