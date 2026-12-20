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
import { turnOff } from "../src/capture.ts";
import { turnKey } from "../src/keys.ts";
import { hookInputOf } from "../src/payload.ts";
import { SIGNED_IN_FILE } from "../src/policy.ts";
import { run } from "../src/run.ts";
import {
  type CaptureBody,
  flush,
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
    expect(takeCounts(dataDir)).toEqual({});
  });

  it("keeps a reply however short: only the person's prompts are tested for small talk", () => {
    turnOn();
    reply("Done.");
    expect(spooled(dataDir).map((t) => [t.role, t.text])).toEqual([["assistant", "Done."]]);
    expect(takeCounts(dataDir)).toEqual({});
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
    expect(files()).toEqual(["capture.json"]);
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

  it("deletes the spool when the server answers capture-off", async () => {
    turnOn();
    prompt("Fix the build.");
    hook(subagentStopPayload());
    const { sender } = recording(() => ({ kind: "capture-off" }));
    expect(await flush(dataDir, sender, none)).toBe("capture-off");
    expect(files()).toEqual(["capture.json", "sessions"]);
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

    prompt("Fix the build.");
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
