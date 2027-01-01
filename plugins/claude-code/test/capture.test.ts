import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handle, turnOff } from "../src/capture.ts";
import { CLAUDE_CODE, useHost } from "../src/host.ts";
import { turnKey } from "../src/keys.ts";
import { keysOf, LEDGER_DIR } from "../src/ledger.ts";
import { hookInputOf, promptIdOf, type SessionId, sessionIdOf } from "../src/payload.ts";
import { readControls, SIGNED_IN_FILE } from "../src/policy.ts";
import { run } from "../src/run.ts";
import {
  type CaptureBody,
  flush,
  heldKeys,
  MAX_BATCH_BYTES,
  MAX_BATCH_TURNS,
  type SendAnswer,
  type Sender,
} from "../src/send.ts";
import { COUNTS_FILE, SPOOL_DIR, spooled, takeCounts } from "../src/spool.ts";
import { PLUGIN_VERSION } from "../src/version.ts";
import {
  ATTENDED,
  GITHUB_TOKEN,
  gitRepo,
  j,
  PROMPT_ID,
  promptPayload,
  SESSION,
  sessionEndPayload,
  stopPayload,
  subagentStopPayload,
  toldLongAgo,
} from "./fixtures.ts";

let root: string;
let dataDir: string;
let repo: string;
let env: Record<string, string>;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "capture-hook-")));
  dataDir = join(root, "data");
  repo = gitRepo(join(root, "repo"), "git@git.example.com:acme/app");
  env = { CLAUDE_PLUGIN_DATA: dataDir, ...ATTENDED };
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** Capture on and signed in: the controls say on, and the grant store's marker is there. */
/** Every turn may go: what the person excludes is spooled-consent.test.ts's. */
const none = () => new Set<never>();

function turnOn(extra: Record<string, unknown> = {}): void {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "capture.json"), JSON.stringify({ on: true, ...extra }));
  writeFileSync(join(dataDir, SIGNED_IN_FILE), "");
}

/** What the data directory holds besides the signed-in marker, which the grant store owns. */
const files = () => readdirSync(dataDir).filter((name) => name !== SIGNED_IN_FILE);

const hook = (payload: object, withEnv: Record<string, string> = env) =>
  run(JSON.stringify(payload), withEnv);

const prompt = (text: string, extra: Record<string, unknown> = {}) =>
  hook(promptPayload(text, { cwd: repo, ...extra }));
const reply = (text: string, extra: Record<string, unknown> = {}) =>
  hook(stopPayload(text, { cwd: repo, ...extra }));

function keys(promptId = PROMPT_ID) {
  const input = hookInputOf(promptPayload("x", { prompt_id: promptId }));
  if (input === undefined || input.kind !== "prompt" || input.turn === undefined) {
    throw new Error("fixture did not parse");
  }
  return {
    user: turnKey(input.session, input.turn, "user"),
    assistant: turnKey(input.session, input.turn, "assistant"),
  };
}

/** A sender that records each body and answers with `answer`. */
function recording(answer: (body: CaptureBody) => SendAnswer) {
  const bodies: CaptureBody[] = [];
  const sender: Sender = {
    send: async (body) => {
      bodies.push(body);
      return answer(body);
    },
  };
  return { bodies, sender };
}

const acceptAll = (body: CaptureBody): SendAnswer => ({
  kind: "answered",
  turns: body.turns.map((t) => ({ key: t.key, status: "accepted" })),
});

describe("off by default", () => {
  it("writes nothing at all without a controls file", () => {
    prompt("Remember that the deploy runs on Fridays.");
    reply("Noted.");
    hook(subagentStopPayload());
    expect(existsSync(dataDir)).toBe(false);
  });

  it("writes nothing when CLAUDE_PLUGIN_DATA is missing or relative", () => {
    turnOn();
    run(JSON.stringify(promptPayload("hello", { cwd: repo })), ATTENDED);
    hook(promptPayload("hello", { cwd: repo }), { ...env, CLAUDE_PLUGIN_DATA: "data" });
    expect(files()).toEqual(["capture.json"]);
  });
});

describe("a captured turn", () => {
  it("spools the cleaned prompt and reply under the turn's keys", () => {
    turnOn();
    prompt(j("<system-reminder>files changed</system-reminder>", `Why does ${GITHUB_TOKEN} 401?`));
    reply("Because the token expired.");
    const turns = spooled(dataDir);
    expect(turns.map((t) => [t.key, t.role])).toEqual([
      [keys().user, "user"],
      [keys().assistant, "assistant"],
    ]);
    expect(turns[0]?.text).toBe("Why does [secret] 401?");
    expect(turns[1]?.text).toBe("Because the token expired.");
  });

  it("keeps a slash command's typed line only", () => {
    turnOn();
    prompt(
      "<command-name>/review</command-name><command-args>412</command-args>\nExpanded skill text.",
    );
    expect(spooled(dataDir).map((t) => t.text)).toEqual(["/review 412"]);
  });

  it("drops a mostly secret prompt and counts it", () => {
    turnOn();
    const env = Array.from(
      { length: 8 },
      (_, i) => `API_${i}_SECRET=${j("sk_", "live_", "Zx9", "Ab3dE6gH9jK2mN5pQ8sT1")}`,
    ).join("\n");
    prompt(env);
    expect(spooled(dataDir)).toEqual([]);
    expect(takeCounts(dataDir)).toEqual({ skipped_secret: 1 });
  });

  it("counts a subagent's reply and never spools it", () => {
    turnOn();
    hook(subagentStopPayload());
    reply("From inside a subagent.", { agent_id: "def456", agent_type: "Explore" });
    expect(spooled(dataDir)).toEqual([]);
    expect(takeCounts(dataDir)).toEqual({ skipped_subagent: 2 });
  });

  it("skips and counts a headless run and an unknown entry point", () => {
    turnOn();
    hook(promptPayload("hi there", { cwd: repo }), { CLAUDE_PLUGIN_DATA: dataDir });
    hook(promptPayload("hi there", { cwd: repo }), {
      ...env,
      CLAUDE_CODE_ENTRYPOINT: "something-new",
    });
    expect(spooled(dataDir)).toEqual([]);
    expect(takeCounts(dataDir)).toEqual({ skipped_headless: 2 });
  });

  it("skips and counts a denied repo and a paused session", () => {
    turnOn({ deny: ["git.example.com/acme"] });
    prompt("Something about acme.");
    turnOn({ paused_session: SESSION });
    prompt("Something while paused.");
    expect(spooled(dataDir)).toEqual([]);
    expect(takeCounts(dataDir)).toEqual({ skipped_denied: 1, skipped_paused: 1 });
  });

  it("skips and counts a prompt that is only image placeholders, and keeps one with words", () => {
    turnOn();
    prompt("[Image #11]");
    prompt("[Image #1] here are some more memories", {
      prompt_id: "1a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d",
    });
    expect(spooled(dataDir).map((t) => [t.role, t.text])).toEqual([
      ["user", "here are some more memories"],
    ]);
    expect(takeCounts(dataDir)).toEqual({ skipped_empty: 1 });
  });

  it("skips and counts a prompt Claude Code made itself, and strips injected output from a reply", () => {
    turnOn();
    prompt("<teammate-message>Status from the other agent.</teammate-message>");
    prompt("<some-future-wrapper>Made by Claude Code.</some-future-wrapper>", {
      prompt_id: "1a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d",
    });
    reply("Done.\n<persisted-output>Output saved to a file.</persisted-output>");
    expect(spooled(dataDir).map((t) => [t.role, t.text])).toEqual([["assistant", "Done."]]);
    // The teammate's message leaves nothing once stripped; the unknown wrapper is skipped whole.
    expect(takeCounts(dataDir)).toEqual({ skipped_empty: 1, skipped_injected: 1 });
  });

  it("skips and counts a prompt that is only small talk", () => {
    turnOn();
    for (const [at, text] of ["ok", "thanks!", "continue"].entries()) {
      prompt(text, { prompt_id: `1a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3${at}` });
    }
    expect(spooled(dataDir)).toEqual([]);
    expect(takeCounts(dataDir)).toEqual({ skipped_small_talk: 3 });
  });

  it("tests the cleaned prompt for small talk, so an acknowledgement with an image is skipped", () => {
    turnOn();
    prompt("thanks [Image #1]");
    expect(spooled(dataDir)).toEqual([]);
    expect(takeCounts(dataDir)).toEqual({ skipped_small_talk: 1 });
  });

  it("keeps a short prompt that says anything more than an acknowledgement", () => {
    turnOn();
    const texts = ["I'm vegan", "use pnpm", "yes, use port 4200"];
    for (const [at, text] of texts.entries()) {
      prompt(text, { prompt_id: `1a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c4${at}` });
    }
    // The spool lists turns by key, not in the order they came.
    expect(
      spooled(dataDir)
        .map((t) => [t.role, t.text])
        .sort(),
    ).toEqual(texts.map((t) => ["user", t]).sort());
    expect(takeCounts(dataDir)).toEqual({});
  });

  it("keeps a short fact given in answer to the agent's question", () => {
    turnOn();
    prompt("ok");
    reply("Which port should the dev server use?");
    prompt("Port 4200", { prompt_id: "1a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c51" });
    expect(
      spooled(dataDir)
        .map((t) => [t.role, t.text])
        .sort(),
    ).toEqual([
      ["assistant", "Which port should the dev server use?"],
      ["user", "Port 4200"],
    ]);
    expect(takeCounts(dataDir)).toEqual({ skipped_small_talk: 1 });
  });

  it("keeps a reply however short: only the person's prompts are tested for small talk", () => {
    turnOn();
    prompt("ok");
    reply("Done.");
    expect(spooled(dataDir).map((t) => [t.role, t.text])).toEqual([["assistant", "Done."]]);
    expect(takeCounts(dataDir)).toEqual({ skipped_small_talk: 1 });
  });

  it("still captures and sends the reply to a skipped small-talk prompt", async () => {
    turnOn();
    prompt("go ahead");
    reply("Renamed parseConfig to readConfig in three files.");
    expect(spooled(dataDir).map((t) => [t.key, t.role])).toEqual([[keys().assistant, "assistant"]]);
    const { bodies, sender } = recording(acceptAll);
    expect(await flush(dataDir, sender, none)).toBe("answered");
    expect(bodies.map((b) => b.turns.map((t) => [t.role, t.text]))).toEqual([
      [["assistant", "Renamed parseConfig to readConfig in three files."]],
    ]);
    expect(bodies[0]?.counts).toMatchObject({ skipped_small_talk: 1 });
    expect(spooled(dataDir)).toEqual([]);
  });

  it("skips a background job that reports the cli entry point", () => {
    turnOn();
    hook(promptPayload("hi there", { cwd: repo }), {
      ...env,
      CLAUDE_CODE_SESSION_ATTENDED: "0",
      CLAUDE_JOB_DIR: join(root, "job"),
    });
    expect(spooled(dataDir)).toEqual([]);
    expect(takeCounts(dataDir)).toEqual({ skipped_headless: 1 });
  });

  it("skips a turn with no prompt_id, since it has no key", () => {
    turnOn();
    prompt("Fix the build.", { prompt_id: undefined });
    expect(spooled(dataDir)).toEqual([]);
    expect(takeCounts(dataDir)).toEqual({ skipped_no_turn: 1 });
  });

  it("does nothing on SessionEnd but leave the spool for the sender", () => {
    turnOn();
    prompt("Fix the build.");
    hook(sessionEndPayload());
    expect(spooled(dataDir)).toHaveLength(1);
  });
});

describe("turning capture off", () => {
  it("spools nothing while signed out, even with the controls on", () => {
    turnOn();
    prompt("Fix the build.");
    rmSync(join(dataDir, SIGNED_IN_FILE));
    prompt("signed out");
    reply("hi");
    hook(subagentStopPayload());
    expect(existsSync(join(dataDir, SPOOL_DIR))).toBe(false);
    expect(existsSync(join(dataDir, COUNTS_FILE))).toBe(false);
  });

  it("deletes the spool at the next hook when the controls say off", () => {
    turnOn();
    prompt("Fix the build.");
    reply("hi");
    hook(subagentStopPayload());
    writeFileSync(join(dataDir, "capture.json"), JSON.stringify({ on: false }));
    prompt("after off");
    expect(existsSync(join(dataDir, SPOOL_DIR))).toBe(false);
    expect(existsSync(join(dataDir, COUNTS_FILE))).toBe(false);
  });

  it("deletes counts and unanswered sends even when no spool is left", () => {
    turnOn();
    hook(subagentStopPayload());
    takeCounts(dataDir);
    hook(subagentStopPayload());
    expect(existsSync(join(dataDir, SPOOL_DIR))).toBe(false);
    writeFileSync(join(dataDir, "capture.json"), JSON.stringify({ on: false }));
    prompt("after off");
    // Only the prompt's key, which keeps its reply from whoever signs in next.
    expect(files()).toEqual(["capture.json", "sessions"]);
    expect(readdirSync(join(dataDir, "sessions"))).toEqual([expect.stringMatching(/\.earlier$/)]);
  });

  it("deletes the spool and counts, and keeps them off", () => {
    turnOn();
    prompt("Fix the build.");
    hook(subagentStopPayload());
    turnOff(dataDir);
    // The session ledger stays, so the person can still forget; only their off deletes it. The
    // off file keeps capture off until allow, even if capture.json can't be written.
    expect(files()).toEqual(["capture-off", "capture.json", "sessions"]);
    prompt("after off");
    expect(files()).toEqual(["capture-off", "capture.json", "sessions"]);
  });

  it("leaves the spool to the run when the server answers capture-off", async () => {
    turnOn();
    prompt("Fix the build.");
    hook(subagentStopPayload());
    const { sender } = recording(() => ({ kind: "capture-off" }));
    // The run knows whose sign-in was refused (sender.ts), so it deletes.
    expect(await flush(dataDir, sender, none)).toBe("capture-off");
    expect(spooled(dataDir)).toHaveLength(1);
  });
});

describe("sending", () => {
  it("resends a run killed halfway with the same keys, and each turn once", async () => {
    turnOn();
    prompt("Remember the deploy runs on Fridays.");
    // A hook can run twice for one turn; the spool still holds it once.
    prompt("Remember the deploy runs on Fridays.");
    reply("Noted: deploys run on Fridays.");

    // The run dies after the request left and before the answer was applied.
    const killed: CaptureBody[] = [];
    await expect(
      flush(
        dataDir,
        {
          send: async (body) => {
            killed.push(body);
            throw new Error("killed");
          },
        },
        none,
      ),
    ).rejects.toThrow("killed");
    expect(spooled(dataDir)).toHaveLength(2);

    const { bodies, sender } = recording(acceptAll);
    expect(await flush(dataDir, sender, none)).toBe("answered");
    expect(bodies[0]?.turns).toEqual(killed[0]?.turns);
    expect(bodies[0]?.turns.map((t) => t.key)).toEqual([keys().user, keys().assistant]);
    expect(spooled(dataDir)).toEqual([]);
    expect(await flush(dataDir, sender, none)).toBe("empty");
  });

  it("keeps the batch on a retry, sends the same counts again, and the retry with the next", async () => {
    turnOn();
    prompt("Fix the build.");
    hook(subagentStopPayload());
    const retry = recording(() => ({ kind: "retry" }));
    await flush(dataDir, retry.sender, none);
    // The anchor is the batch's last turn, so the server writes these counts only once.
    const frozen = { skipped_subagent: 1, anchor: retry.bodies[0]?.turns.at(-1)?.key };
    expect(retry.bodies[0]?.counts).toEqual(frozen);
    const ok = recording(acceptAll);
    await flush(dataDir, ok.sender, none);
    expect(ok.bodies[0]?.counts).toEqual(frozen);
    const again = "1a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d";
    prompt("again", { prompt_id: again });
    await flush(dataDir, ok.sender, none);
    expect(ok.bodies[1]?.counts).toEqual({ retries: 1, anchor: ok.bodies[1]?.turns.at(-1)?.key });
    prompt("once more", { prompt_id: "2a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d" });
    await flush(dataDir, ok.sender, none);
    expect(ok.bodies[2]?.counts).toBeUndefined();
  });

  it("drops a batch the server refuses for good, and a conflict", async () => {
    turnOn();
    prompt("Fix the build.");
    const { sender } = recording(() => ({ kind: "refused" }));
    await flush(dataDir, sender, none);
    expect(spooled(dataDir)).toEqual([]);
    expect(takeCounts(dataDir).spool_dropped).toBe(1);

    prompt("Fix the build again.");
    const conflict = recording((body) => ({
      kind: "answered",
      turns: body.turns.map((t) => ({ key: t.key, status: "conflict" })),
    }));
    await flush(dataDir, conflict.sender, none);
    expect(spooled(dataDir)).toEqual([]);
  });

  it("sends the body the server reads, within its limits", async () => {
    turnOn();
    for (let i = 0; i < 25; i += 1) {
      const id = `${String(i).padStart(8, "0")}-4e5f-4a6b-8c7d-8e9f0a1b2c3d`;
      prompt(`${"long words ".repeat(2_800)} ${i}`, { prompt_id: id });
    }
    const { bodies, sender } = recording(acceptAll);
    await flush(dataDir, sender, none);
    const body = bodies[0];
    expect(body?.client).toBe("claude-code");
    expect(body?.plugin_version).toBe(PLUGIN_VERSION);
    expect(body?.turns.length).toBeLessThanOrEqual(MAX_BATCH_TURNS);
    expect(new TextEncoder().encode(JSON.stringify(body)).byteLength).toBeLessThanOrEqual(
      MAX_BATCH_BYTES,
    );
    while ((await flush(dataDir, sender, none)) !== "empty");
    expect(new Set(bodies.flatMap((b) => b.turns.map((t) => t.key))).size).toBe(25);
  });
});

describe("the hook process", () => {
  it("prints nothing, whatever happens", () => {
    const out = vi.spyOn(process.stdout, "write");
    const err = vi.spyOn(process.stderr, "write");
    const log = vi.spyOn(console, "log");
    const error = vi.spyOn(console, "error");
    turnOn();
    prompt("Fix the build.");
    run("not json", env);
    run(undefined, env);
    // The spool's place is a file, so writing the turn fails.
    rmSync(join(dataDir, SPOOL_DIR), { recursive: true, force: true });
    writeFileSync(join(dataDir, SPOOL_DIR), "");
    prompt("this write fails");
    expect(takeCounts(dataDir).hook_errors).toBe(1);
    for (const spy of [out, err, log, error]) expect(spy).not.toHaveBeenCalled();
  });

  it("runs as a command: exit 0, no output, the turn spooled", () => {
    turnOn();
    toldLongAgo(dataDir);
    const hookFile = new URL("../src/hook.ts", import.meta.url);
    const result = spawnSync(process.execPath, [hookFile.pathname], {
      input: JSON.stringify(promptPayload("Run as a command.", { cwd: repo })),
      env: { ...env, PATH: process.env.PATH ?? "" },
      encoding: "utf8",
      timeout: 30_000,
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
    expect(spooled(dataDir).map((t) => t.text)).toEqual(["Run as a command."]);
  });

  it("names the version plugin.json gives", () => {
    const manifest: unknown = JSON.parse(
      readFileSync(new URL("../.claude-plugin/plugin.json", import.meta.url), "utf8"),
    );
    expect(manifest).toMatchObject({ version: PLUGIN_VERSION });
  });
});

describe("the pasted parts a turn is kept with", () => {
  const version = (agent: string) => ({ ...env, AI_AGENT: agent });
  /** What Claude Code 2.1.353 gives a hook in the terminal. */
  const marking = () => version("claude-code_2-1-353_harness");
  const PASTE = 'Why?\n\n<pasted_content id="3a56">\nthe log\n</pasted_content id="3a56">\n';

  function kept(text: string, withEnv: Record<string, string>) {
    turnOn();
    toldLongAgo(dataDir);
    hook(promptPayload(text, { cwd: repo }), withEnv);
    const [turn] = spooled(dataDir);
    if (turn === undefined) throw new Error("nothing was spooled");
    return turn;
  }

  it("are an empty list for a typed prompt, and the parts for a marked paste", () => {
    expect(kept("Use pnpm in this repo.", marking()).pasted).toEqual([]);
    rmSync(dataDir, { recursive: true });
    const turn = kept(PASTE, marking());
    expect(turn.text).toBe("Why?\n\nthe log");
    expect(turn.pasted).toHaveLength(1);
    const [part] = turn.pasted ?? [];
    expect(turn.text.slice(part?.from, part?.to).trim()).toBe("the log");
  });

  it.each([
    ["the oldest version seen to mark", "claude-code_2-1-348_harness", true],
    ["a later minor version", "claude-code_2-2-0_harness", true],
    ["a later major version", "claude-code_3-0-0_agent", true],
    ["the version before it", "claude-code_2-1-347_harness", false],
    ["an old version with a high patch number", "claude-code_1-9-999_harness", false],
    ["no version", undefined, false],
    ["another agent's name", "other-agent_2-1-353_harness", false],
    ["a version that can't be read", "claude-code_2-1_harness", false],
  ])("are known or not for %s", (_, agent, known) => {
    const withEnv = agent === undefined ? env : version(agent);
    expect("pasted" in kept("Use pnpm in this repo.", withEnv)).toBe(known);
    rmSync(dataDir, { recursive: true });
    expect("pasted" in kept(PASTE, withEnv)).toBe(known);
  });

  it("are left out for a slash command, where Claude Code marks no paste", () => {
    expect("pasted" in kept(`/review ${"x".repeat(900)}`, marking())).toBe(false);
    rmSync(dataDir, { recursive: true });
    const wrapped = "<command-name>/review</command-name><command-args>the parser</command-args>";
    const turn = kept(wrapped, marking());
    expect(turn.text).toBe("/review the parser");
    expect("pasted" in turn).toBe(false);
  });

  // Claude Code marks nothing in some sessions, such as one whose feature flags never loaded, and
  // never marks a paste that is the whole first prompt, or two pastes that are each short.
  const LONG = "x".repeat(801);
  const MARKED = 'Why?\n\n<pasted_content id="3a56">\na\nb\nc\nd\n</pasted_content id="3a56">\n';
  it.each([
    ["more than 800 units", LONG],
    ["800 units and a space that is trimmed off", `${"x".repeat(800)} `],
    ["401 characters past U+FFFF, which are 802 units", "𠮷".repeat(401)],
    ["more than two line breaks", "a\nb\nc\nd"],
    ["three line breaks that are trimmed off", "ask\n\n\n"],
    ["three line breaks of another kind", "a\r\nb\rc\u2028d"],
    ["a marked paste and a long text after it", `${MARKED}\n${LONG}`],
    ["a marked paste and a long text before it", `${LONG}${MARKED}`],
    ["a marked paste and lines after it", `${MARKED}\none\ntwo\nthree`],
    ["a marked paste and lines before it", `one\ntwo\nthree\n${MARKED}`],
    [
      "text over the limit only when both sides of a paste are counted",
      `${"x".repeat(500)}${MARKED}\n${"y".repeat(500)}`,
    ],
    ["a marker line with more after it", MARKED.replaceAll('id="3a56">', 'id="3a56"> x')],
    ["a marker by another name", MARKED.replaceAll("pasted_content", "pasted-content")],
    ["a marker in capitals", MARKED.replaceAll("pasted_content", "PASTED_CONTENT")],
    ["a short marker in capitals", 'Why? <PASTED_CONTENT id="1">the log'],
    // A session that marks no paste escapes no marker line in one, so these pairs may be copied.
    [
      "a long unmarked paste that holds a copied marker pair",
      `${"HEAD ".repeat(140)}\n<pasted_content id="x">\n${LONG}\n</pasted_content id="x">\n`,
    ],
    ["an opener after one line break", MARKED.replace("Why?\n\n", "Why?\n")],
    ["an opener that starts the prompt", MARKED.replace("Why?\n\n", "")],
    ["an opener after one line break that starts the prompt", MARKED.replace("Why?\n\n", "\n")],
    ["an opener after a line of spaces", MARKED.replace("Why?\n\n", "Why?\n \n")],
    ["a copied pair after a marked paste", `${MARKED}${MARKED.replace("Why?\n\n", "")}`],
    ["three typed line breaks right before a marked paste", MARKED.replace("Why?", "Why?\n\n\n")],
    ["a marker line inside a line", 'Why? <pasted_content id="1">the log</pasted_content id="1">'],
    ["a marker it can read and one it can't", `${MARKED}\n<pasted-content id="1">\nlog`],
    ["a close with no opener", 'the log\n</pasted_content id="1">\ntyped'],
    ["an opener with no close", 'Why?\n\n<pasted_content id="1">\nthe log'],
    [
      "a close with another paste's ID",
      MARKED.replace('</pasted_content id="3a56">', '</pasted_content id="1">'),
    ],
    [
      "another paste's close inside a marked paste",
      MARKED.replace("b\nc", '</pasted_content id="1">'),
    ],
    ["an opener inside a marked paste", MARKED.replace("b\nc", '<pasted_content id="1">')],
    ["an escaped marker outside a paste", 'Why? <\\/pasted_content id="1">'],
  ])("are left out for %s", (_, text) => {
    expect("pasted" in kept(text, marking())).toBe(false);
  });

  it.each([
    ["800 units", "x".repeat(800), 0],
    ["400 characters past U+FFFF", "𠮷".repeat(400), 0],
    ["two line breaks", "a\nb\nc", 0],
    ["two line breaks as CRLF, which count once each", "a\r\nb\r\nc", 0],
    ["a marked paste that starts the prompt", MARKED.replace("Why?", ""), 1],
    ["a marked paste right after another", `${MARKED}${MARKED.replace("Why?\n", "")}`, 2],
    ["a long marked paste and a short text", MARKED.replace("a\nb", LONG), 1],
    ["two typed line breaks before a marked paste", `one\ntwo\n${MARKED.replace("Why?", "")}`, 1],
    ["two typed line breaks after a marked paste", `${MARKED}\none\ntwo`, 1],
    [
      "an escaped marker inside a marked paste",
      MARKED.replace("b\nc", '<\\/pasted_content id="3a56">'),
      1,
    ],
  ])("are said for %s", (_, text, parts) => {
    expect(kept(text, marking()).pasted).toHaveLength(parts);
  });

  it("are left out when an opener sits inside a part that is still open", () => {
    const nested = `Why?\n\n<pasted_content id="3a56">\nlog\n\n<pasted_content id="77aa">\nq\n</pasted_content id="3a56">\n`;
    expect("pasted" in kept(nested, marking())).toBe(false);
  });

  it("are left out in the VS Code panel, which was not tried", () => {
    const panel = { ...marking(), CLAUDE_CODE_ENTRYPOINT: "claude-vscode" };
    expect("pasted" in kept("Use pnpm in this repo.", panel)).toBe(false);
  });

  it("are left out for a reply", () => {
    turnOn();
    toldLongAgo(dataDir);
    hook(promptPayload("Use pnpm in this repo.", { cwd: repo }), marking());
    hook(stopPayload("Done.", { cwd: repo }), marking());
    // The files themselves: reading them back would drop the field from a reply.
    const dir = join(dataDir, SPOOL_DIR);
    const files = readdirSync(dir).map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")));
    const reply = files.find((file) => file.role === "assistant");
    expect(files).toHaveLength(2);
    expect(reply.context).toBe(true);
    expect("pasted" in reply).toBe(false);
  });

  it("keep no turn at all while capture is off or signed out", () => {
    hook(promptPayload(PASTE, { cwd: repo }), marking());
    expect(existsSync(dataDir)).toBe(false);
    turnOn();
    rmSync(join(dataDir, SIGNED_IN_FILE));
    hook(promptPayload(PASTE, { cwd: repo }), marking());
    expect(spooled(dataDir)).toEqual([]);
  });
});

describe("two messages under one prompt_id, as Claude Code gives one sent while it replies", () => {
  const texts = () => spooled(dataDir).map((turn) => turn.text);
  const sessionOf = (): SessionId => {
    const session = sessionIdOf(SESSION);
    if (session === undefined) throw new Error("bad fixture");
    return session;
  };

  it("keeps both, under keys of their own, with the one reply", () => {
    turnOn();
    prompt("Use pnpm in this repo.");
    prompt("And deploy to the EU only.");
    prompt("The owner is the platform team.");
    reply("Noted, all three.");
    expect(texts().sort()).toEqual([
      "And deploy to the EU only.",
      "Noted, all three.",
      "The owner is the platform team.",
      "Use pnpm in this repo.",
    ]);
    const kept = spooled(dataDir).map((turn) => turn.key);
    expect(new Set(kept).size).toBe(4);
    // The first keeps the key it always had, so a turn sent by an older release is not sent twice.
    expect(kept).toContain(keys().user);
    // A forget of the session reaches every one.
    expect([...keysOf(dataDir, sessionOf(), undefined)].sort()).toEqual([...kept].sort());
  });

  it("keeps the second once the first was sent", async () => {
    turnOn();
    prompt("Use pnpm in this repo.");
    const { bodies, sender } = recording(acceptAll);
    await flush(dataDir, sender, none);
    prompt("And deploy to the EU only.");
    await flush(dataDir, sender, none);
    const sent = bodies.flatMap((body) => body.turns);
    expect(sent.map((turn) => turn.text)).toEqual([
      "Use pnpm in this repo.",
      "And deploy to the EU only.",
    ]);
    expect(new Set(sent.map((turn) => turn.key)).size).toBe(2);
  });

  it("keeps a hook that ran twice as one", () => {
    turnOn();
    for (const text of ["Use pnpm.", "Deploy to the EU.", "Use pnpm.", "Deploy to the EU."]) {
      prompt(`${text} It is a rule.`);
    }
    expect(texts()).toHaveLength(2);
  });

  it("keeps a hook that ran again once its message was sent as one", async () => {
    turnOn();
    const { bodies, sender } = recording(acceptAll);
    for (const text of [
      "Use pnpm here.",
      "Use pnpm here.",
      "Deploy to the EU.",
      "Use pnpm here.",
    ]) {
      prompt(text);
      await flush(dataDir, sender, none);
    }
    expect(bodies.flatMap((body) => body.turns).map((turn) => turn.text)).toEqual([
      "Use pnpm here.",
      "Deploy to the EU.",
    ]);
  });

  it("keeps the second when the first was sent before its hook could note its key", async () => {
    turnOn();
    prompt("Use pnpm here.");
    const { bodies, sender } = recording(acceptAll);
    await flush(dataDir, sender, none);
    // As left by a hook stopped between its spool and its ledger line.
    const [name] = readdirSync(join(dataDir, LEDGER_DIR));
    const ledger = join(dataDir, LEDGER_DIR, name ?? "");
    const lines = readFileSync(ledger, "utf8").split("\n");
    writeFileSync(ledger, `${lines.filter((line) => line.startsWith("said ")).join("\n")}\n`);
    prompt("Deploy to the EU.");
    await flush(dataDir, sender, none);
    expect(new Set(bodies.flatMap((body) => body.turns).map((turn) => turn.key)).size).toBe(2);
  });

  it("writes neither the text nor an ID in the ledger", () => {
    turnOn();
    prompt("Use pnpm here.");
    const text = readdirSync(join(dataDir, LEDGER_DIR))
      .map((name) => `${name}\n${readFileSync(join(dataDir, LEDGER_DIR, name), "utf8")}`)
      .join("");
    expect(text).toMatch(/^said \S+ [0-9a-f]{64}$/m);
    for (const secret of ["pnpm", SESSION, PROMPT_ID]) expect(text).not.toContain(secret);
  });

  it("holds the reply back while either message is held back", () => {
    turnOn();
    prompt("Use pnpm in this repo.");
    prompt("And deploy to the EU only.");
    reply("Noted, both.");
    const turns = spooled(dataDir);
    const second = turns.find((turn) => turn.text.startsWith("And"));
    const moved = turns.map((turn) =>
      turn === second ? { ...turn, cwd: join(root, "gone") } : turn,
    );
    const { exclusions } = readControls(dataDir);
    const held = heldKeys(moved, exclusions, root, Date.now());
    expect([...held].sort()).toEqual([second?.key, keys().assistant].sort());
  });

  it("replaces the first where a turn ID is one message's alone", () => {
    const { promptsShareTurn: _, ...others } = CLAUDE_CODE;
    useHost(others);
    try {
      turnOn();
      const input = { session: sessionOf(), turn: promptIdOf(PROMPT_ID), cwd: repo };
      for (const text of ["Use npm in this repo.", "Use pnpm in this repo."]) {
        handle(
          { kind: "prompt", subagent: false, text, ...input },
          { env, home: root, now: Date.now() },
        );
      }
      expect(texts()).toEqual(["Use pnpm in this repo."]);
    } finally {
      useHost(CLAUDE_CODE);
    }
  });
});
