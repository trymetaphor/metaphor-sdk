// Fuzzes codexInputOf with 20,000 seeded, mutated copies of the valid fixtures in fixtures.ts.
//
// The oracle is independent of payload.ts: SCHEMA below is copied from the SHAPES table there,
// and the ID rule is claude-code's payload.ts rule that codexInputOf applies through sessionIdOf
// and promptIdOf. The expected outcome follows the intent: a non-matching input is "unreadable";
// a matching one is a HookInput, "ignore" (SessionStart, an over-long prompt or reply, a Stop with
// no reply), or "unreadable" when an ID is refused.

import { MAX_HOOK_TEXT } from "@metaphoriclabs/claude-code-plugin/core";
import { describe, expect, it } from "vitest";
import { codexInputOf } from "../src/payload.ts";
import { CWD, SESSION, sessionEnd, stop, subagentStop, userPromptSubmit } from "./fixtures.ts";

const CASES = 20_000;
const SEED = 0x5eed_c0de;

type Obj = Record<string, unknown>;
type Kind = "string" | "nullable-string" | "boolean" | "permission-mode";
interface Shape {
  readonly required: Record<string, Kind>;
  readonly optional: Record<string, Kind>;
}

const PERMISSION_MODES: readonly string[] = [
  "default",
  "acceptEdits",
  "plan",
  "dontAsk",
  "bypassPermissions",
];
const COMMON: Record<string, Kind> = {
  session_id: "string",
  transcript_path: "nullable-string",
  cwd: "string",
  hook_event_name: "string",
};
const TURN_FIELDS: Record<string, Kind> = {
  ...COMMON,
  turn_id: "string",
  model: "string",
  permission_mode: "permission-mode",
};

const SCHEMA: Record<string, Shape> = {
  SessionStart: {
    required: { ...COMMON, model: "string", permission_mode: "permission-mode", source: "string" },
    optional: {},
  },
  UserPromptSubmit: {
    required: { ...TURN_FIELDS, prompt: "string" },
    optional: { agent_id: "string", agent_type: "string" },
  },
  Stop: {
    required: {
      ...TURN_FIELDS,
      stop_hook_active: "boolean",
      last_assistant_message: "nullable-string",
    },
    optional: {},
  },
  SubagentStop: {
    required: {
      ...TURN_FIELDS,
      stop_hook_active: "boolean",
      last_assistant_message: "nullable-string",
      agent_id: "string",
      agent_type: "string",
      agent_transcript_path: "nullable-string",
    },
    optional: {},
  },
  SessionEnd: { required: { ...COMMON, reason: "string" }, optional: {} },
};

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const LONG = "a".repeat(MAX_HOOK_TEXT + 1);
const AT_LIMIT = "b".repeat(MAX_HOOK_TEXT);

const SESSION_START = (): Obj => ({
  session_id: SESSION,
  transcript_path: null,
  cwd: CWD,
  hook_event_name: "SessionStart",
  model: "example-model",
  permission_mode: "default",
  source: "startup",
});

interface Base {
  readonly name: string;
  readonly make: () => Obj;
}
// SessionStart has no fixture in fixtures.ts, so its valid base is written here from SCHEMA.
const BASES: readonly Base[] = [
  { name: "SessionStart", make: SESSION_START },
  { name: "UserPromptSubmit", make: () => userPromptSubmit() },
  {
    name: "UserPromptSubmit in a subagent",
    make: () => userPromptSubmit({ agent_id: "agent-1", agent_type: "explorer" }),
  },
  { name: "Stop", make: () => stop() },
  { name: "SubagentStop", make: () => subagentStop() },
  { name: "SessionEnd", make: () => sessionEnd() },
];

const VALUES: ReadonlyArray<readonly [string, () => unknown]> = [
  ["null", () => null],
  ["undefined", () => undefined],
  ["array", () => ["x"]],
  ["object", () => ({ nested: true })],
  ["number", () => 7],
  ["boolean", () => false],
  ["long string", () => LONG],
  ["string at the limit", () => AT_LIMIT],
  ["string", () => "x"],
  ["unknown permission mode", () => "yolo"],
];

const EVENTS: readonly string[] = [
  "SessionStart",
  "UserPromptSubmit",
  "Stop",
  "SubagentStop",
  "SessionEnd",
  "PreToolUse",
  "stop",
  "",
  "Stop ",
  "constructor",
  "__proto__",
  "toString",
  "hasOwnProperty",
];

const ADD_KEYS: readonly string[] = [
  "extra",
  "reason",
  "prompt",
  "agent_id",
  "agent_type",
  "source",
  "last_assistant_message",
  "turn_id",
  "stop_hook_active",
  "agent_transcript_path",
  "__proto__",
  "constructor",
  "hasOwnProperty",
  "toJSON",
  "valueOf",
];

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function ownKeys(o: object): string[] {
  return Reflect.ownKeys(o).filter((k): k is string => typeof k === "string");
}

function defineOwn(o: Obj, key: string, value: unknown): void {
  Object.defineProperty(o, key, { value, writable: true, enumerable: true, configurable: true });
}

/** One random mutation of `o`, with a label for the failure report. */
function mutate(o: Obj, rand: () => number): [string, Obj] {
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)] as T;
  const keys = ownKeys(o);
  const op = pick(["delete", "add", "replace", "event", "proto", "accessor"]);
  if (op === "event") {
    const [label, make] = pick(VALUES);
    const useValue = rand() < 0.3;
    const value = useValue ? make() : pick(EVENTS);
    defineOwn(o, "hook_event_name", value);
    return [`hook_event_name = ${useValue ? label : JSON.stringify(value)}`, o];
  }
  if (op === "add" || keys.length === 0) {
    const key = pick(ADD_KEYS);
    const [label, make] = pick(VALUES);
    defineOwn(o, key, make());
    return [`add ${key} = ${label}`, o];
  }
  const key = pick(keys);
  if (op === "delete") {
    delete o[key];
    return [`delete ${key}`, o];
  }
  if (op === "replace") {
    const [label, make] = pick(VALUES);
    defineOwn(o, key, make());
    return [`set ${key} = ${label}`, o];
  }
  if (op === "accessor") {
    const value = o[key];
    Object.defineProperty(o, key, { get: () => value, enumerable: true, configurable: true });
    return [`make ${key} an accessor`, o];
  }
  // proto: the same value, but inherited rather than own.
  const value = o[key];
  const parent: Obj = {};
  defineOwn(parent, key, value);
  const next = Object.create(parent) as Obj;
  for (const other of keys) if (other !== key) defineOwn(next, other, o[other]);
  return [`move ${key} to the prototype`, next];
}

function shapeOf(raw: unknown): Shape | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const d = Object.getOwnPropertyDescriptor(raw, "hook_event_name");
  if (d === undefined || !("value" in d) || typeof d.value !== "string") return undefined;
  return Object.hasOwn(SCHEMA, d.value) ? (SCHEMA[d.value] as Shape) : undefined;
}

function fitsKind(v: unknown, kind: Kind): boolean {
  if (kind === "string") return typeof v === "string";
  if (kind === "nullable-string") return v === null || typeof v === "string";
  if (kind === "boolean") return typeof v === "boolean";
  return typeof v === "string" && PERMISSION_MODES.includes(v);
}

/** Every own field is a named data field of the event's shape, of the right type, and every required one is own. */
function matchesSchema(raw: unknown): boolean {
  const shape = shapeOf(raw);
  if (shape === undefined || typeof raw !== "object" || raw === null) return false;
  for (const key of Reflect.ownKeys(raw)) {
    if (typeof key !== "string") return false;
    let kind: Kind | undefined;
    if (Object.hasOwn(shape.required, key)) kind = shape.required[key];
    else if (Object.hasOwn(shape.optional, key)) kind = shape.optional[key];
    const d = Object.getOwnPropertyDescriptor(raw, key);
    if (kind === undefined || d === undefined || !("value" in d) || !fitsKind(d.value, kind)) {
      return false;
    }
  }
  return Object.keys(shape.required).every((key) => Object.hasOwn(raw, key));
}

function expectedOutcome(raw: unknown): string {
  if (!matchesSchema(raw)) return "unreadable";
  const f = raw as Obj;
  const event = f.hook_event_name as string;
  if (!ID.test(f.session_id as string)) return "unreadable";
  if (event === "SessionStart") return "ignore";
  if (event === "SessionEnd") return "session-end";
  if (event === "SubagentStop") return "subagent-reply";
  if (!ID.test(f.turn_id as string)) return "unreadable";
  if (event === "UserPromptSubmit") {
    return (f.prompt as string).length > MAX_HOOK_TEXT ? "ignore" : "prompt";
  }
  const reply = f.last_assistant_message;
  return typeof reply !== "string" || reply.length > MAX_HOOK_TEXT ? "ignore" : "reply";
}

function outcomeOf(result: unknown): string {
  if (typeof result === "string") return result;
  if (typeof result === "object" && result !== null && "kind" in result) {
    return String((result as { kind: unknown }).kind);
  }
  return "not a result";
}

function textOk(result: unknown, raw: Obj): boolean {
  if (typeof result !== "object" || result === null || !("text" in result)) return true;
  const source = outcomeOf(result) === "prompt" ? raw.prompt : raw.last_assistant_message;
  return (result as { text: unknown }).text === source;
}

function show(value: unknown): string {
  return (
    JSON.stringify(value, (_key, v: unknown) => {
      if (v === undefined) return "<undefined>";
      if (typeof v === "string" && v.length > 80) return `${v.slice(0, 40)}...<${v.length} chars>`;
      return v;
    }) ?? "undefined"
  );
}

function inputText(raw: Obj): string {
  const proto = Object.getPrototypeOf(raw) as object | null;
  const inherited =
    proto === Object.prototype || proto === null ? "" : ` prototype: ${show(proto)}`;
  return `${show(raw)}${inherited}`;
}

describe("codexInputOf on the fixtures", () => {
  for (const base of BASES) {
    it(`reads the valid ${base.name} fixture`, () => {
      const raw = base.make();
      expect(matchesSchema(raw)).toBe(true);
      expect(outcomeOf(codexInputOf(raw))).toBe(expectedOutcome(raw));
    });
  }
});

describe("codexInputOf under fuzzing", () => {
  it(`never throws, and returns a HookInput only for a matching shape, over ${CASES} cases`, () => {
    const rand = mulberry32(SEED);
    const seen = new Set<string>();
    for (let i = 0; i < CASES; i++) {
      const base = BASES[Math.floor(rand() * BASES.length)] as Base;
      let raw: Obj = base.make();
      const ops: string[] = [];
      const count = 1 + Math.floor(rand() * 3);
      for (let j = 0; j < count; j++) {
        const [label, next] = mutate(raw, rand);
        ops.push(label);
        raw = next;
      }
      const where = `case ${i} (from ${base.name}: ${ops.join("; then ")})\ninput: ${inputText(raw)}`;

      let result: unknown;
      try {
        result = codexInputOf(raw);
      } catch (error) {
        throw new Error(`${where}\nthrew: ${String(error)}`);
      }
      const actual = outcomeOf(result);
      seen.add(actual);
      if (typeof result === "object" && result !== null && !matchesSchema(raw)) {
        throw new Error(
          `${where}\nreturned a HookInput for an input that does not match the schema`,
        );
      }
      const expected = expectedOutcome(raw);
      if (actual !== expected || !textOk(result, raw)) {
        throw new Error(
          `${where}\nexpected: ${expected}\nactual: ${show(result)}\ntext matches its source: ${textOk(result, raw)}`,
        );
      }
    }
    expect([...seen].sort()).toEqual(
      ["ignore", "prompt", "reply", "session-end", "subagent-reply", "unreadable"].sort(),
    );
  }, 120_000);
});
