import { describe, expect, it } from "vitest";
import {
  HOOK_NAMES,
  HOOK_OUTCOMES,
  type HookRun,
  hookRunOf,
  hookStatsHeader,
  hookStatsOf,
  MAX_HOOK_COUNT,
  MAX_HOOK_RUNS,
  MAX_HOOK_STATS_BYTES,
} from "../src/hooks.ts";

const run = (over: Partial<HookRun> = {}): HookRun => ({
  hook: "prompt",
  outcome: "answered",
  ms: 212,
  lines: 3,
  chars: 640,
  ...over,
});

const header = (runs: readonly HookRun[], dropped = 0): string | undefined =>
  hookStatsHeader({ client: "claude-code", version: "0.1.0", dropped, runs });

describe("a hook run", () => {
  it("takes every hook and outcome on the lists, with whole counts in range", () => {
    for (const hook of HOOK_NAMES) {
      for (const outcome of HOOK_OUTCOMES) {
        expect(hookRunOf([hook, outcome, 0, 0, MAX_HOOK_COUNT])).toEqual({
          hook,
          outcome,
          ms: 0,
          lines: 0,
          chars: MAX_HOOK_COUNT,
        });
      }
    }
  });

  it("refuses a name off the lists, a count out of range and any other shape", () => {
    for (const other of [
      ["Prompt", "answered", 1, 1, 1],
      ["prompt", "ok", 1, 1, 1],
      ["prompt", "answered", -1, 1, 1],
      ["prompt", "answered", 1.5, 1, 1],
      ["prompt", "answered", 1, MAX_HOOK_COUNT + 1, 1],
      ["prompt", "answered", 1, 1, "640"],
      ["prompt", "answered", 1, 1, Number.NaN],
      ["prompt", "answered", 1, 1],
      ["prompt", "answered", 1, 1, 1, "extra"],
      { hook: "prompt", outcome: "answered", ms: 1, lines: 1, chars: 1 },
      "prompt answered 1 1 1",
      null,
    ]) {
      expect(hookRunOf(other)).toBeUndefined();
    }
  });
});

describe("the header a plugin sends", () => {
  it("is compact ASCII JSON of fixed names and numbers", () => {
    const text = header([run(), run({ hook: "session-start", outcome: "cached", ms: 9 })], 2);
    expect(text).toBe(
      '{"c":"claude-code","v":"0.1.0","d":2,"r":[["prompt","answered",212,3,640],["session-start","cached",9,3,640]]}',
    );
    expect(text).toMatch(/^[\x20-\x7e]+$/);
  });

  it("says nothing when there is nothing to say", () => {
    expect(header([])).toBeUndefined();
    expect(header([], 1)).toBeDefined();
  });

  it("reads each reason a session start added nothing as a run, never as dropped", () => {
    const outcomes = ["cached", "empty", "uncached", "failed", "nothing"] as const;
    const runs = outcomes.map((outcome) => run({ hook: "session-start", outcome, lines: 0 }));
    const read = hookStatsOf(
      JSON.stringify({
        c: "claude-code",
        v: "0.1.0",
        d: 0,
        r: runs.map((each) => [each.hook, each.outcome, each.ms, each.lines, each.chars]),
      }),
    );
    expect(read?.runs.map((each) => each.outcome)).toEqual([...outcomes]);
    expect(read?.dropped).toBe(0);
  });

  it("keeps the newest MAX_HOOK_RUNS runs and counts the rest as dropped", () => {
    const runs = Array.from({ length: MAX_HOOK_RUNS + 7 }, (_, at) => run({ ms: at }));
    const read = hookStatsOf(header(runs, 1));
    expect(read?.runs).toHaveLength(MAX_HOOK_RUNS);
    expect(read?.runs[0]?.ms).toBe(7);
    expect(read?.runs.at(-1)?.ms).toBe(MAX_HOOK_RUNS + 6);
    expect(read?.dropped).toBe(8);
  });

  it("fits MAX_HOOK_RUNS of the largest runs within MAX_HOOK_STATS_BYTES", () => {
    const big = run({
      hook: "session-start",
      outcome: "asked-before",
      ms: MAX_HOOK_COUNT,
      lines: MAX_HOOK_COUNT,
      chars: MAX_HOOK_COUNT,
    });
    const runs = Array.from({ length: MAX_HOOK_RUNS }, () => big);
    const text = header(runs, MAX_HOOK_COUNT);
    expect(text).toBeDefined();
    expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(MAX_HOOK_STATS_BYTES);
    const read = hookStatsOf(text);
    // The dropped count never goes past its cap, however many runs fold into it.
    expect(read?.dropped).toBe(MAX_HOOK_COUNT);
    expect(read?.runs).toHaveLength(MAX_HOOK_RUNS);
  });

  it("counts a run out of range as dropped rather than sending it", () => {
    const read = hookStatsOf(header([run(), run({ ms: -5 }), run({ chars: 1.5 })]));
    expect(read?.runs).toEqual([run()]);
    expect(read?.dropped).toBe(2);
  });

  it("names an unknown client or version as unknown", () => {
    const text = hookStatsHeader({
      client: "claude-code",
      version: "1.2.3-myname",
      dropped: 0,
      runs: [run()],
    });
    expect(hookStatsOf(text)?.version).toBe("unknown");
  });
});

describe("the header as the server reads it", () => {
  it("reads back what the plugin wrote", () => {
    const runs = [run(), run({ hook: "session-start", outcome: "nothing", lines: 0, chars: 0 })];
    expect(hookStatsOf(header(runs, 4))).toEqual({
      client: "claude-code",
      version: "0.1.0",
      dropped: 4,
      runs,
    });
  });

  it("ignores a header that is missing, too long or not the header's shape", () => {
    const long = `{"c":"claude-code","v":"0.1.0","d":0,"r":[],"x":"${"a".repeat(MAX_HOOK_STATS_BYTES)}"}`;
    for (const other of [undefined, null, "", "{", "[]", "1", '"text"', long, 5, {}]) {
      expect(hookStatsOf(other)).toBeUndefined();
    }
  });

  it("measures the header in bytes, not characters", () => {
    const shape = (pad: string) => `{"c":"claude-code","v":"0.1.0","d":1,"r":[],"x":"${pad}"}`;
    const room = MAX_HOOK_STATS_BYTES - shape("").length;
    // Two bytes a character: under the cap in characters, over it in bytes.
    const wide = shape("é".repeat(Math.ceil((room + 1) / 2)));
    expect(wide.length).toBeLessThan(MAX_HOOK_STATS_BYTES);
    expect(hookStatsOf(wide)).toBeUndefined();
    expect(hookStatsOf(shape("a".repeat(room)))).toMatchObject({ dropped: 1 });
  });

  it("counts runs it can't read, and every run past MAX_HOOK_RUNS, as dropped", () => {
    const good = ["prompt", "late", 301, 0, 0];
    const runs = [
      good,
      ["prompt", "text", 1, 1, 1],
      "a prompt",
      ...Array(MAX_HOOK_RUNS).fill(good),
    ];
    const read = hookStatsOf(JSON.stringify({ c: "claude-code", v: "0.1.0", d: 3, r: runs }));
    expect(read?.runs).toHaveLength(MAX_HOOK_RUNS - 2);
    expect(read?.dropped).toBe(3 + 2 + 3);
  });

  it("reads a field it doesn't know, or a missing one, as unknown or nothing", () => {
    expect(hookStatsOf('{"c":"me","v":"latest","d":-1,"r":"x","q":"why"}')).toEqual({
      client: "unknown",
      version: "unknown",
      dropped: 0,
      runs: [],
    });
  });

  it("never takes text from the person into what it returns", () => {
    // Every string in what it returns is from the fixed lists, whatever the header holds.
    const allowed = new Set<string>([...HOOK_NAMES, ...HOOK_OUTCOMES, "claude-code", "unknown"]);
    const strings = (value: unknown): string[] =>
      typeof value === "string"
        ? [value]
        : typeof value === "object" && value !== null
          ? Object.values(value).flatMap(strings)
          : [];
    for (const text of [
      '{"c":"my secret","v":"0.1.0","d":0,"r":[["prompt","answered",1,1,1,"my prompt"]]}',
      '{"c":"claude-code","v":"0.1.0","d":0,"r":[["my prompt","answered",1,1,1]]}',
      '{"c":"claude-code","v":"0.1.0","d":0,"r":[["prompt","answered",1,1,1]],"__proto__":{"c":"x"}}',
    ]) {
      const read = hookStatsOf(text);
      for (const value of strings(read)) {
        if (value !== "0.1.0") expect(allowed.has(value)).toBe(true);
      }
    }
  });
});
