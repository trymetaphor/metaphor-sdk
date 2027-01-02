// Turns that are the agent's, not the person's, and sessions the person keeps out by their
// environment: METAPHOR_CAPTURE=off (policy.ts) and the line before a message from another
// session (clean.ts).

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clean } from "../src/clean.ts";
import { CLAUDE_CODE, GrantStore, useHost } from "../src/core.ts";
import { markForgotten, wasForgotten } from "../src/ledger.ts";
import { hookInputOf, MAX_HOOK_TEXT, type SessionId } from "../src/payload.ts";
import {
  CAPTURE_ENV,
  captureEnvOff,
  decide,
  NO_EXCLUSIONS,
  SIGNED_IN_FILE,
} from "../src/policy.ts";
import { questionOf, RECALL_CACHE_DIR, setRecall } from "../src/recall.ts";
import { LATE_DIR } from "../src/recall-cache.ts";
import { TURN_SUFFIX } from "../src/recall-late.ts";
import { run, runHook } from "../src/run.ts";
import { sessionContextOf } from "../src/session-context.ts";
import { spooled, takeCounts } from "../src/spool.ts";
import { ATTENDED, gitRepo, promptPayload, SESSION, stopPayload } from "./fixtures.ts";
import recorded from "./other-session-prompts.json" with { type: "json" };
import {
  exampleGrant,
  fakeFetch,
  NOW,
  ORIGIN,
  recallAnswer,
  type Sent,
} from "./recall-fixtures.ts";

const OTHER_SESSION = "7a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const PEER_BLOCK = [
  '<cross-session-message from="uds:/tmp/cc-socks/1.sock" from-name="Captain" from-mode="bypass">',
  "#1135 round 5: please review head 19069db1.",
  "</cross-session-message>",
].join("\n");
const PEER = `Another Claude session sent a message:\n${PEER_BLOCK}`;

let root: string;
let dataDir: string;
let repo: string;
let env: Record<string, string>;

beforeEach(() => {
  useHost(CLAUDE_CODE);
  root = realpathSync(mkdtempSync(join(tmpdir(), "agent-turns-")));
  dataDir = join(root, "data");
  repo = gitRepo(join(root, "repo"));
  env = { CLAUDE_PLUGIN_DATA: dataDir, ...ATTENDED };
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function turnOn(): void {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "capture.json"), JSON.stringify({ on: true }));
  writeFileSync(join(dataDir, SIGNED_IN_FILE), "");
}

const hook = (payload: object, withEnv: Record<string, string> = env) =>
  run(JSON.stringify(payload), withEnv);

const prompt = (text: string, extra: Record<string, unknown> = {}) =>
  hook(promptPayload(text, { cwd: repo, ...extra }));

const userTexts = () => spooled(dataDir).flatMap((t) => (t.role === "user" ? [t.text] : []));

describe("METAPHOR_CAPTURE=off", () => {
  const where = () => {
    const input = hookInputOf(promptPayload("hello", { cwd: repo }));
    if (input === undefined || input.kind !== "prompt") throw new Error("fixture did not parse");
    return input;
  };
  const verdict = (value: string | undefined) => {
    const result = decide(
      where(),
      { on: true, exclusions: NO_EXCLUSIONS },
      { ...ATTENDED, [CAPTURE_ENV]: value },
      root,
      0,
    );
    return result.capture ? "capture" : result.skip;
  };

  it("keeps the session's turns out of capture, as a pause", () => {
    for (const value of ["off", "OFF", " off\n"]) expect(verdict(value), value).toBe("paused");
  });

  it("leaves capture as the controls say for any other value", () => {
    for (const value of [undefined, "", "on", "0", "false", "no", "of", "offf"]) {
      expect(verdict(value), String(value)).toBe("capture");
      expect(captureEnvOff({ [CAPTURE_ENV]: value })).toBe(false);
    }
  });

  it("spools nothing from the session and counts each turn as paused", () => {
    turnOn();
    const off = { ...env, [CAPTURE_ENV]: "off" };
    hook(promptPayload("The deploy runs on Fridays.", { cwd: repo }), off);
    hook(stopPayload("Noted.", { cwd: repo }), off);
    expect(spooled(dataDir)).toEqual([]);
    expect(takeCounts(dataDir)).toEqual({ skipped_paused: 2 });
    // Another session, started without it, is captured as before.
    prompt("The deploy runs on Fridays.", { session_id: OTHER_SESSION });
    expect(userTexts()).toEqual(["The deploy runs on Fridays."]);
  });

  it("is not told to the agent as capture running", () => {
    turnOn();
    expect(sessionContextOf(dataDir)).toContain("auto capture is on");
    expect(sessionContextOf(dataDir, { [CAPTURE_ENV]: "off" })).toBeUndefined();
  });

  it("still recalls for the session's prompts, and says recall is on", async () => {
    turnOn();
    setRecall(dataDir, true);
    const store = new GrantStore(dataDir, { system: undefined, slot: "recall" });
    await store.write(exampleGrant());
    const sent: Sent[] = [];
    const line = "- The billing repo runs its tests with pnpm test [from m2]";
    const options = {
      home: root,
      now: NOW,
      clock: () => performance.now(),
      startedAt: performance.now(),
      fetch: fakeFetch(sent, () => recallAnswer(line)),
      recallStore: store,
      origin: ORIGIN,
      startRefresh: () => {},
    };
    const off = { ...env, [CAPTURE_ENV]: "off" };
    const started = await runHook(
      JSON.stringify({
        session_id: SESSION,
        cwd: repo,
        hook_event_name: "SessionStart",
        source: "startup",
      }),
      off,
      options,
    );
    expect(started).toContain("Metaphor recall is on");
    expect(started).not.toContain("auto capture is on");
    const out = await runHook(
      JSON.stringify(promptPayload("Which test runner does the billing repo use?", { cwd: repo })),
      off,
      { ...options, startedAt: performance.now() },
    );
    // The prompt hook waits for no recall (D713): it names one for its background hook to ask.
    expect(out).toBeUndefined();
    const word = readFileSync(
      join(dataDir, RECALL_CACHE_DIR, LATE_DIR, `${SESSION}${TURN_SUFFIX}`),
      "utf8",
    );
    expect(word).toMatch(/^\S+ [0-9a-f]{32} /);
    expect(spooled(dataDir)).toEqual([]);
  });
});

describe("a message from another session", () => {
  it("strips the line Claude Code puts before it, so nothing is left to keep", () => {
    expect(clean(PEER).kind).toBe("empty");
    expect(clean(`Another Claude session sent a message: ${PEER_BLOCK}`).kind).toBe("empty");
    expect(clean(`  Another Claude session sent a message:\r\n${PEER_BLOCK}`).kind).toBe("empty");
  });

  it("keeps what the person wrote around it", () => {
    expect(clean(`${PEER}\nAlso, we use pnpm.`)).toEqual({
      kind: "keep",
      text: "Also, we use pnpm.",
      truncated: false,
    });
    expect(clean(`We use pnpm.\n${PEER}`)).toEqual({
      kind: "keep",
      text: "We use pnpm.",
      truncated: false,
    });
  });

  it("keeps the sentence when the person types it with no message after it", () => {
    const typed = "Another Claude session sent a message: should I worry?";
    expect(clean(typed)).toEqual({ kind: "keep", text: typed, truncated: false });
    expect(clean("Another Claude session sent a message:\nwhat does that mean?").kind).toBe("keep");
  });

  it("keeps the sentence when a tag other than the message's follows it", () => {
    for (const tag of [
      "<div>hello</div>",
      "<cross-session-messages>x</cross-session-messages>",
      "<cross-session-message-log>x</cross-session-message-log>",
    ]) {
      const typed = `Another Claude session sent a message:\n${tag}`;
      expect(clean(typed), tag).toEqual({ kind: "keep", text: typed, truncated: false });
    }
  });

  it("keeps the sentence when a blank line parts it from the message", () => {
    // Claude Code puts one line break between them. A person's sentence, a blank line and a
    // pasted message are the person's words around a pasted block.
    expect(clean(`Another Claude session sent a message:\n\n${PEER_BLOCK}`)).toEqual({
      kind: "keep",
      text: "Another Claude session sent a message:",
      truncated: false,
    });
    expect(clean(`Another Claude session sent a message:\n \n${PEER_BLOCK}`).kind).toBe("keep");
  });

  it("strips it from replies too, as the message's block is", () => {
    expect(clean(PEER, "assistant").kind).toBe("empty");
    expect(clean(`Done.\n${PEER}`, "assistant")).toEqual({
      kind: "keep",
      text: "Done.",
      truncated: false,
    });
  });

  it("skips the turn and counts it", () => {
    turnOn();
    prompt(PEER);
    expect(spooled(dataDir)).toEqual([]);
    expect(takeCounts(dataDir)).toEqual({ skipped_injected: 1 });
  });

  it("keeps no reply to it", () => {
    turnOn();
    prompt(PEER);
    hook(stopPayload("The review of head 19069db1 is done.", { cwd: repo }));
    expect(spooled(dataDir)).toEqual([]);
  });

  it("keeps no reply to one too long to read", () => {
    turnOn();
    prompt(`${PEER}${" ".repeat(MAX_HOOK_TEXT)}`);
    hook(stopPayload("The review of head 19069db1 is done.", { cwd: repo }));
    expect(spooled(dataDir)).toEqual([]);
  });

  it.each([
    ["before", [PEER, "Which files are open?"]],
    ["after", ["Which files are open?", PEER]],
  ])("keeps what the person typed, and no reply, where it came %s that in one turn", (_, sent) => {
    turnOn();
    for (const text of sent) prompt(text);
    hook(stopPayload("Two files. The review of head 19069db1 is done.", { cwd: repo }));
    expect(spooled(dataDir).map(({ role, text }) => [role, text])).toEqual([
      ["user", "Which files are open?"],
    ]);
  });

  it("keeps what the person typed, and nothing else, of the turns Claude Code 2.1.358 gave", () => {
    turnOn();
    for (const input of recorded.inputs) {
      const { prompt: text, last_assistant_message: reply, prompt_id } = input;
      if (text !== undefined) prompt(text, { prompt_id });
      if (reply !== undefined) hook(stopPayload(reply, { cwd: repo, prompt_id }));
    }
    expect(spooled(dataDir).map(({ role, text }) => [role, text])).toEqual([
      ["user", "Please look SLOWLY for the green ladder."],
    ]);
  });

  it("keeps the reply to the person's next prompt", () => {
    turnOn();
    prompt(PEER);
    const next = { cwd: repo, prompt_id: "0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3e" };
    hook(promptPayload("Which files are open?", next));
    hook(stopPayload("Two files are open.", next));
    expect(
      spooled(dataDir)
        .map(({ role }) => role)
        .sort(),
    ).toEqual(["assistant", "user"]);
  });
});

describe("whose words a prompt holds", () => {
  const kept = () =>
    spooled(dataDir)
      .map(({ role, text }) => `${role}: ${text}`)
      .sort();
  const turnOf = (text: string): string[] => {
    turnOn();
    prompt(text);
    hook(stopPayload("It is by the gate.", { cwd: repo }));
    return kept();
  };
  const block = (tag: string, attributes = "") =>
    `<${tag}${attributes}>\nThe ladder is red.\n</${tag}>`;

  it.each([
    block("cross-session-message", ' from="uds:/tmp/cc-socks/1.sock"'),
    block("channel", ' source="plugin:chat:chat" user="Ben"'),
    block("webhook-payload"),
    block("non-user-message", ' nonce="1"'),
    block("coordinator-task"),
    block("routine-fire-payload"),
    block("github-trigger-context"),
    `${block("cross-session-message")}\nThe rest.\n</cross-session-message>`,
    `Another Claude session sent a message while you were working:\n${block("cross-session-message")}\n\nThis came from another Claude session.`,
    `<system-reminder>\n${block("cross-session-message")}\n</system-reminder>`,
    block("channel", '\n  user="Ben"\n  source="chat"'),
    `<T>(ladder: T) => T\n${block("cross-session-message")}`,
  ])("keeps nothing of the turn, nor words beside it: %s", (text) => {
    expect(turnOf(text)).toEqual([]);
    expect(turnOf(`${text}\nWhere is the ladder?`)).toEqual([]);
  });

  it.each([
    block("system-reminder"),
    block("task-notification"),
    block("teammate-message", ' teammate_id="helper"'),
    block("agent-message", ' from="helper"'),
    block("bash-stdout"),
    block("ide_selection"),
    "<<autonomous-loop>>",
  ])("keeps the reply to this chat's own work: %s", (text) => {
    expect(turnOf(text)).toEqual(["assistant: It is by the gate."]);
  });

  it.each([
    "<div>\n<p>Where is the ladder?</p>\n</div>",
    '<?xml version="1.0"?>\n<ladder colour="red" />',
    "Why is this feed empty?\n<rss><channel><title>Ladders</title></channel></rss>",
    "Use <my-widget> for the ladder.",
    "<Button /> Why is it grey?",
  ])("keeps both sides of a prompt with the person's own markup: %s", (text) => {
    const both = turnOf(text);
    expect(both).toHaveLength(2);
    expect(both[0]).toBe("assistant: It is by the gate.");
  });

  it.each([
    "<T>(ladder: T) => T",
    "<https://example.com/ladder> Is this right?",
    "<my-widget>\n  red\n</my-widget>",
  ])("keeps the reply to a prompt that starts with a tag it doesn't know: %s", (text) => {
    expect(turnOf(text)).toEqual(["assistant: It is by the gate."]);
  });

  it("neither forgets the session nor holds back the next turn", () => {
    turnOn();
    markForgotten(dataDir, SESSION as SessionId);
    prompt(block("channel", ' source="chat"'));
    hook(stopPayload("It is red.", { cwd: repo }));
    expect(kept()).toEqual([]);
    expect(wasForgotten(dataDir, SESSION as SessionId)).toBe(true);
    const next = { cwd: repo, prompt_id: "0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3e" };
    hook(promptPayload("Where is the ladder?", next));
    hook(stopPayload("It is by the gate.", next));
    expect(kept()).toEqual(["assistant: It is by the gate.", "user: Where is the ladder?"]);
  });

  it("keeps a typed slash command and its reply", () => {
    const text =
      "<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>412</command-args>";
    expect(turnOf(text)).toEqual(["assistant: It is by the gate.", "user: /review 412"]);
  });

  it("asks recall nothing for what others sent", () => {
    expect(
      questionOf(`${block("channel", ' source="chat"')}\nWhere is the ladder?`),
    ).toBeUndefined();
    expect(questionOf("Where is the ladder?")).toBe("Where is the ladder?");
  });
});
