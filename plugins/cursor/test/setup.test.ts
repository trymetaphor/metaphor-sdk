// Setup for Cursor (src/setup.ts, src/controls.ts): one page for the memory tools, recall and
// capture, who may use the sign-in, and its off. It runs against the core's stand-in for the MCP
// host, on 127.0.0.1, with sign-ins kept in files, and a Cursor that started when each test says.

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CLAUDE_CODE,
  type Fetch,
  GrantStore,
  readControls,
  type Slot,
  SPOOL_DIR,
  spooled,
  useHost,
} from "@metaphorlabs/claude-code-plugin/core";
import { mayUseTools, signedOutText } from "@metaphorlabs/claude-code-plugin/setup";
import { recallOn } from "@metaphorlabs/plugin-core/recall";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { browser, type FakeServer, fakeServer } from "../../claude-code/test/fake-server.ts";
import { commandOutput } from "../src/controls.ts";
import { cursorDataDir } from "../src/data-dir.ts";
import { ATTENDED_ENV, CURSOR } from "../src/host.ts";
import { PENDING_DIR } from "../src/pending.ts";
import { type RunOptions, run } from "../src/run.ts";
import { cursorSetup, isCursorApp, LOCAL_TOOLS, SETUP_HOOKS, setUpHere } from "../src/setup.ts";
import {
  afterAgentResponse,
  beforeSubmitPrompt,
  FOLDER,
  SESSION,
  sessionStart,
  stop,
} from "./fixtures.ts";

const cursor = vi.hoisted(() => ({
  started: undefined as number | undefined,
  /** When the computer's first process started. */
  computer: undefined as number | undefined,
  /** The starts of what runs and seems to have started later than now. */
  ahead: [] as number[],
}));
vi.mock("@metaphorlabs/claude-code-plugin/setup", async (original) => ({
  ...(await original<object>()),
  startedAbove: () => cursor.started,
  computerStarted: () => cursor.computer,
  startedAhead: () => cursor.ahead,
}));

const SLOTS: readonly Slot[] = ["tools", "recall", "capture"];
const OURS = "https://mcp.metaphorlabs.io/mcp";
const ROOT = new URL("../", import.meta.url).pathname.replace(/\/$/, "");

let root: string;
let dataDir: string;
let server: FakeServer;

const storeOf = (dir: string, slot: Slot) => new GrantStore(dir, { system: undefined, slot });
const local: Fetch = async (input, init) => {
  if (new URL(String(input)).hostname !== "127.0.0.1") throw new Error("only localhost");
  return fetch(input, init);
};

beforeEach(async () => {
  useHost(CURSOR);
  root = realpathSync(mkdtempSync(join(tmpdir(), "cursor-setup-")));
  dataDir = cursorDataDir({}, "darwin", root) as string;
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  server = await fakeServer();
  cursor.started = undefined;
  cursor.computer = undefined;
  cursor.ahead = [];
});
afterEach(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true });
  useHost(CLAUDE_CODE);
});

const say = (words: string, offered = true, env: Record<string, string> = {}) =>
  commandOutput(words.split(" "), env, {
    home: root,
    platform: "darwin",
    storeOf,
    setupOffered: offered,
    part: { origin: server.origin, fetch: local, open: browser() },
  });

const hook = async (event: Record<string, unknown>, options: RunOptions = {}, env = {}) =>
  JSON.parse(
    await run(
      JSON.stringify(event),
      { [ATTENDED_ENV]: "1", CURSOR_PLUGIN_ROOT: ROOT, ...env },
      { home: root, platform: "darwin", setupOffered: true, startRefresh: () => {}, ...options },
    ),
  );

const kept = async () => {
  const grants = await Promise.all(SLOTS.map((slot) => storeOf(dataDir, slot).read(Date.now())));
  return grants.map((grant) => grant?.refreshToken);
};
const live = () =>
  server.issued.map((each) => each.refreshToken).filter((each) => !server.revoked.includes(each));

/** A turn typed in Cursor, and what of it waits to be sent. */
async function turn(): Promise<number> {
  const recallStore = storeOf(dataDir, "recall");
  await hook(beforeSubmitPrompt(), {
    fetch: async () => Response.json({}, { status: 500 }),
    recallStore,
  });
  await hook(afterAgentResponse());
  await hook(stop());
  return existsSync(join(dataDir, SPOOL_DIR)) ? spooled(dataDir).length : 0;
}

/** What the command in hooks.json prints for a tool call, with no Node to be found. */
const refuse = (more: Record<string, unknown>, home = root) =>
  refuseText(
    JSON.stringify({
      hook_event_name: "beforeMCPExecution",
      conversation_id: SESSION,
      tool_name: "remember",
      ...more,
    }),
    home,
  );
const refuseText = (input: string, home = root) => {
  const done = spawnSync("/bin/sh", ["-c", SETUP_HOOKS.beforeMCPExecution], {
    env: { HOME: home, PATH: "", CURSOR_PLUGIN_ROOT: ROOT },
    input,
    encoding: "utf8",
  });
  expect({ status: done.status, stderr: done.stderr }).toEqual({ status: 0, stderr: "" });
  return JSON.parse(done.stdout);
};

describe("setup", () => {
  it("signs all three in through one page, each with a grant of its own", async () => {
    const said = await say("setup");
    expect(said.split("\n").slice(0, 3)).toEqual([
      "Metaphor is on: memory tools, auto recall and auto capture (Beta).",
      "Quit Cursor and open it again. Until then it recalls and saves nothing.",
      "In Cursor's MCP settings, sign out of the older metaphor server and turn it off. Setup adds its own.",
    ]);
    expect(said).not.toMatch(/Claude|\/mcp|metaphor:/);
    const pages = server.authorizeUrls.filter((url) => url.searchParams.get("prompt") !== "none");
    expect(pages).toHaveLength(1);
    const tokens = await kept();
    expect(new Set(tokens).size).toBe(3);
    expect(tokens).not.toContain(undefined);
    expect([recallOn(dataDir), readControls(dataDir).on]).toEqual([true, true]);
  });

  it("turns everything off and ends all three sign-ins", async () => {
    await say("setup");
    const said = await say("setup off");
    expect(said).toContain("The memory tools are signed out.");
    expect(said).not.toMatch(/Claude|\/mcp|metaphor:/);
    expect(await kept()).toEqual([undefined, undefined, undefined]);
    expect(live()).toEqual([]);
    expect([recallOn(dataDir), readControls(dataDir).on]).toEqual([false, false]);
    expect(await say("setup off")).toContain("The memory tools are signed out.");
  });

  it("changes nothing for words it doesn't know", async () => {
    expect(await say("setup please")).toBe(
      [
        "Nothing has changed.",
        "",
        "Usage: node <plugin>/dist/command.mjs setup [off]",
        "",
        "  node <plugin>/dist/command.mjs setup       Sign in and choose what to turn on.",
        "  node <plugin>/dist/command.mjs setup off   Turn everything off and sign out.",
      ].join("\n"),
    );
    expect(server.requests).toEqual([]);
  });

  it("says of an off before any setup that Cursor's own sign-in may serve the tools", async () => {
    expect(await say("setup off")).toContain(cursorSetup.oldMayServe);
  });

  it.each(["allow", "recall allow"])(
    "is what `%s` runs, so no use has one of its own",
    async (words) => {
      expect(await say(words)).toContain(
        "Metaphor is on: memory tools, auto recall and auto capture (Beta).",
      );
      const first = await kept();
      expect(await say(words)).toContain(`To change the account, run ${cursorSetup.command}.`);
      expect(await kept()).toEqual(first);
    },
  );
});

describe("Cursor's app", () => {
  /** An app's bundle in the test's folder, with `id` as its ID. */
  function bundle(name: string, id: string, more = ""): string {
    const path = join(root, `${name}.app`);
    mkdirSync(join(path, "Contents"), { recursive: true });
    writeFileSync(
      join(path, "Contents", "Info.plist"),
      `<plist><dict>\n\t<key>Other</key>\n\t<string>com.todesktop.230313mzl4w4u92</string>\n\t<key>CFBundleIdentifier</key>\n\t<string>${id}</string>\n</dict></plist>${more}`,
    );
    return path;
  }

  it("is known by its ID whatever it is called, and by its name", () => {
    expect(isCursorApp(bundle("Grok Build", "com.todesktop.230313mzl4w4u92"))).toBe(true);
    expect(isCursorApp("/Applications/Cursor.app")).toBe(true);
    expect(isCursorApp("/Users/ada/Applications/Cursor Nightly.app")).toBe(true);
  });

  it("is no app that only mentions it, has another ID or can't be read", () => {
    expect(isCursorApp(bundle("Python", "org.python.python"))).toBe(false);
    expect(isCursorApp(join(root, "None.app"))).toBe(false);
    expect(isCursorApp("/Applications/Cursory.app")).toBe(false);
    const ours = "com.todesktop.230313mzl4w4u92";
    expect(isCursorApp(bundle("Long", ours, " ".repeat(1024 * 1024)))).toBe(false);
    writeFileSync(join(bundle("Binary", ours), "Contents", "Info.plist"), `bplist00\u0000${ours}`);
    expect(isCursorApp(join(root, "Binary.app"))).toBe(false);
  });

  it("is none of its helpers, which may be newer than the app", () => {
    for (const name of ["Cursor Helper", "Cursor Helper (Plugin)"]) {
      expect(isCursorApp(bundle(name, "com.todesktop.230313mzl4w4u92.helper"))).toBe(false);
    }
  });
});

describe("a sign-in is for a Cursor that started after it", () => {
  it.each([
    ["before it", -60_000, false],
    ["after it", 60_000, true],
    ["at a time nobody can say", undefined, false],
  ])("one that started %s", async (_, after, may) => {
    await say("setup");
    cursor.started = after === undefined ? undefined : Date.now() + after;
    expect(mayUseTools(dataDir, {})).toBe(may);
    const { additional_context: told } = await hook(sessionStart());
    if (may) expect(told).toContain("auto capture is on in this session");
    else expect(told).toBeUndefined();
    expect(await turn()).toBe(may ? 2 : 0);
    expect(
      existsSync(join(dataDir, PENDING_DIR)) && readdirSync(join(dataDir, PENDING_DIR)),
    ).toEqual(may ? [] : false);
  });

  it.each([
    ["since", 60_000, true],
    ["before", -60_000, false],
  ])("one whose start can't be found, on a computer started %s", async (_, after, may) => {
    await say("setup");
    cursor.computer = Date.now() + after;
    expect(mayUseTools(dataDir, {})).toBe(may);
    expect(await turn()).toBe(may ? 2 : 0);
    // Its own start says more than the computer's.
    cursor.started = Date.now() - 1_000;
    cursor.computer = Date.now() + 60_000;
    expect(mayUseTools(dataDir, {})).toBe(false);
  });

  it("not by the computer's start, where the clock was set back since", async () => {
    const real = Date.now();
    cursor.computer = real;
    cursor.ahead = [real];
    vi.spyOn(Date, "now").mockReturnValue(real - 600_000);
    await say("setup");
    vi.restoreAllMocks();
    expect(mayUseTools(dataDir, {})).toBe(false);
  });

  it("not even where Claude Code's process is named, or the session starts anew", async () => {
    // Cursor opened from a terminal inside Claude Code has its variable.
    const env = { CLAUDE_PID: String(process.ppid) };
    await say("setup", true, env);
    cursor.started = Date.now() - 60_000;
    await hook(sessionStart(), {}, env);
    expect(mayUseTools(dataDir, env)).toBe(false);
    expect(await turn()).toBe(0);
  });

  it("not one open since before the clock was set back", async () => {
    const real = Date.now();
    cursor.started = real;
    cursor.ahead = [real, real + 86_400_000];
    vi.spyOn(Date, "now").mockReturnValue(real - 600_000);
    await say("setup");
    expect(mayUseTools(dataDir, {})).toBe(false);
    expect(await turn()).toBe(0);
    vi.restoreAllMocks();
    expect(mayUseTools(dataDir, {})).toBe(false);
    // One opened since may, though something else here started a day ahead.
    cursor.started = real + 1000;
    expect(mayUseTools(dataDir, {})).toBe(true);
  });

  it("nor is a reply held under the last one", async () => {
    await say("setup");
    cursor.started = Date.now() + 1000;
    await hook(afterAgentResponse());
    const path = join(dataDir, PENDING_DIR, `${SESSION}.json`);
    const held = readFileSync(path, "utf8");
    await say("setup");
    expect(existsSync(path)).toBe(false);
    // Written just after that setup, by a hook that checked just before it.
    mkdirSync(join(dataDir, PENDING_DIR), { recursive: true });
    writeFileSync(path, held);
    cursor.started = Date.now() + 5000;
    await hook(stop());
    expect(existsSync(join(dataDir, SPOOL_DIR)) ? spooled(dataDir) : []).toEqual([]);
  });

  it("never mixes two people: Ben's setup ends all Ada had, and her Cursor keeps out of his", async () => {
    await say("setup");
    const adas = live();
    cursor.started = Date.now() + 1_000;
    expect(await turn()).toBe(2);
    // Ben, in the same login, while Ada's Cursor is open.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5_000);
    await say("setup");
    vi.restoreAllMocks();
    const bens = await kept();
    expect(live().sort()).toEqual([...bens].sort());
    expect(live().filter((each) => adas.includes(each))).toEqual([]);
    // What she typed and wasn't sent never goes to him.
    expect(spooled(dataDir)).toHaveLength(0);
    expect(await turn()).toBe(0);
    expect(mayUseTools(dataDir, {})).toBe(false);
  });
});

describe("the hooks setup adds", () => {
  const open = { hook_event_name: "workspaceOpen", workspace_roots: [FOLDER] };
  it("add nothing until setup has run, or where it isn't offered", async () => {
    expect(await hook(open)).toEqual({});
    await say("setup");
    expect(await hook(open, { setupOffered: false })).toEqual({});
  });

  it.each(["setup", "setup and setup off"])("name the local server after %s", async (when) => {
    await say("setup");
    if (when !== "setup") await say("setup off");
    expect(await hook(open)).toEqual({ pluginPaths: [join(ROOT, LOCAL_TOOLS)] });
    // Never from a folder Cursor didn't name, or one with no server in it.
    for (const path of ["", "relative", root]) {
      expect(await hook(open, {}, { CURSOR_PLUGIN_ROOT: path })).toEqual({});
    }
  });
});

describe("the hook that refuses the server in mcp.json", () => {
  const denied = (said: string) => ({
    permission: "deny",
    user_message: said,
    agent_message: said,
  });
  const USE_LOCAL =
    "Setup added its own Metaphor tools here. Use those. If there are none, open a folder, or quit Cursor and open it again.";

  it("refuses nothing until setup has run", () => {
    expect(refuse({ url: OURS })).toEqual({});
  });

  it("refuses the server that may be signed in as someone else, and no other", async () => {
    await say("setup");
    expect(refuse({ url: OURS })).toEqual(denied(USE_LOCAL));
    for (const url of [
      "https://mcp.metaphorlabs.io",
      `${OURS}?a=1`,
      "https://mcp.metaphorlabs.io./mcp",
      "https://MCP.METAPHORLABS.IO.:443/mcp",
      "https://ada@mcp.metaphorlabs.io:8443/mcp",
    ]) {
      expect(refuse({ mcp_server_url: url })).toEqual(denied(USE_LOCAL));
    }
    for (const other of [
      { url: "https://mcp.example.test/mcp" },
      { url: "https://mcp.metaphorlabs.io.example.test/mcp" },
      { url: "https://mcp-metaphorlabs.io/mcp" },
      { url: "https://example.test/?to=https://mcp.metaphorlabs.io/mcp" },
      { url: "not an address" },
      { url: 7 },
      { command: "node start.mjs" },
      // Words in the tool's input, as another server's tool may be given.
      { command: "x", tool_input: JSON.stringify({ url: OURS }) },
      {},
    ]) {
      expect(refuse(other)).toEqual({});
    }
  });

  it("reads the address however the event's JSON is written, and refuses one it can't read", async () => {
    await say("setup");
    const other = "https://mcp.example.test/mcp?a=1\\u0026b=2";
    for (const [url, said] of [
      [OURS, denied(USE_LOCAL)],
      [OURS.replaceAll("/", "\\/"), denied(USE_LOCAL)],
      // Letters as codes in the host, and before it.
      [OURS.replace("mcp.", "\\u006dcp."), denied(USE_LOCAL)],
      [OURS.replace("https:", "https\\u003a"), denied(USE_LOCAL)],
      [OURS.replaceAll("/", "\\u002f"), denied(USE_LOCAL)],
      // Another server's, with a code where some writers put one.
      [other, {}],
      [other.replaceAll("/", "\\/"), {}],
      ["https://\\u00e9t\\u00e9.example.test/mcp", {}],
    ] as const) {
      expect(refuseText(`{"url":"${url}"}`), url).toEqual(said);
      expect(refuseText(`{\r\n\t"url"\n:\n\t"${url}"\n}\n`), url).toEqual(said);
    }
    const tool_input = JSON.stringify({ url: OURS.replace("mcp.", "\\u006dcp.") }, null, 2);
    expect(refuseText(JSON.stringify({ command: "x", tool_input }, null, 2))).toEqual({});
  });

  it("knows the server by its name when Cursor couldn't read its address", async () => {
    const unread = (name: string) =>
      refuse({ mcp_server_name: name, command: name, tool_input: JSON.stringify({ text: "x" }) });
    expect(unread("plugin-metaphor-metaphor")).toEqual({});
    await say("setup");
    for (const name of [
      "plugin-metaphor-metaphor",
      "user-metaphor",
      "project-0-code-metaphor",
      "metaphor",
    ]) {
      expect(unread(name), name).toEqual(denied(USE_LOCAL));
    }
    // Setup's own server, and other people's.
    for (const name of [
      "plugin-metaphor-local-tools-metaphor",
      "plugin-linear-linear",
      "user-metaphors",
      "github",
    ]) {
      expect(unread(name), name).toEqual({});
    }
    // Setup's own as Cursor names it when all is well, and a server that only shares the name.
    for (const command of ["node /plugins/metaphor/local-tools/start.mjs", "npx metaphor"]) {
      expect(refuse({ mcp_server_name: "plugin-metaphor-metaphor", command }), command).toEqual({});
    }
    const tool_input = JSON.stringify({ command: "metaphor" });
    expect(refuse({ mcp_server_name: "user-x", command: "x", tool_input })).toEqual({});
  });

  it("goes by each file setup leaves on its own, even one that can't be read", async () => {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, "tools-owner"), "claude\n");
    expect(refuse({ url: OURS })).toEqual({});
    writeFileSync(join(dataDir, "tools-owner"), "plugin\n");
    expect(refuse({ url: OURS })).toHaveProperty("permission", "deny");
    rmSync(join(dataDir, "tools-owner"));
    symlinkSync(join(root, "nowhere"), join(dataDir, "signed-in-since.json"));
    expect(refuse({ url: OURS })).toHaveProperty("permission", "deny");
  });

  it("says to run setup again once Metaphor is signed out, and still refuses", async () => {
    await say("setup");
    await say("setup off");
    expect(refuse({ url: OURS })).toEqual(denied(signedOutText()));
  });

  it("refuses when the search itself fails, once setup has run", async () => {
    const broken = join(root, "broken");
    mkdirSync(join(broken, "hooks"), { recursive: true });
    const script = readFileSync(join(ROOT, "hooks/refuse.sh"), "utf8");
    expect(script).toContain("/usr/bin/grep -Ei");
    writeFileSync(
      join(broken, "hooks/refuse.sh"),
      script.replace("/usr/bin/grep -Ei", "/usr/bin/grep --no-such-option"),
    );
    const run = () =>
      JSON.parse(
        spawnSync("/bin/sh", ["-c", SETUP_HOOKS.beforeMCPExecution], {
          env: { HOME: root, PATH: "", CURSOR_PLUGIN_ROOT: broken },
          input: JSON.stringify({ url: OURS }),
          encoding: "utf8",
        }).stdout,
      );
    expect(run()).toEqual({});
    await say("setup");
    expect(run()).toHaveProperty("permission", "deny");
  });

  it("reads a long call to its end", async () => {
    await say("setup");
    const tool_input = "x".repeat(1024 * 1024);
    expect(refuse({ url: OURS, tool_input })).toHaveProperty("permission", "deny");
    expect(refuse({ command: "x", tool_input })).toEqual({});
  });
});

describe("two people on one computer login", () => {
  it("share the sign-in in a Cursor opened after setup, as README.md says", async () => {
    await say("setup");
    // The other person quits Cursor, opens it again and runs nothing.
    cursor.started = Date.now() + 1_000;
    expect(mayUseTools(dataDir, {})).toBe(true);
    expect(await turn()).toBeGreaterThan(0);
  });

  it("are kept apart in a Cursor open since before setup", async () => {
    cursor.started = Date.now() - 60_000;
    await say("setup");
    expect(mayUseTools(dataDir, {})).toBe(false);
    expect(await turn()).toBe(0);
  });
});

describe("an off of one use, after setup", () => {
  it.each(["off", "recall off", "off everything"])(
    "%s says the memory tools stay",
    async (words) => {
      const line = `The memory tools are still signed in: ${cursorSetup.command} off signs them out.`;
      expect(await say(words)).not.toContain(line);
      await say("setup");
      expect((await say(words)).split("\n")).toContain(line);
      expect((await kept())[0]).toBeDefined();
      await say("setup off");
      expect(await say(words)).not.toContain("memory tools");
    },
  );
});

describe("a session's start", () => {
  it("tells once that Metaphor is signed out, and never after the person's own off", async () => {
    await say("setup");
    cursor.started = Date.now() + 1_000;
    // As the server's refusal leaves it.
    await Promise.all(SLOTS.map((slot) => storeOf(dataDir, slot).remove()));
    const { additional_context: told } = await hook(sessionStart());
    expect(told).toBe(
      `Tell the person: "Metaphor is signed out, so it isn't recalling or saving. Run ${cursorSetup.command} to sign in again."`,
    );
    expect(await hook(sessionStart())).not.toHaveProperty("additional_context");
    await say("setup");
    await say("setup off");
    expect(await hook(sessionStart())).not.toHaveProperty("additional_context");
  });
});

describe("where setup isn't offered", () => {
  it("is nowhere for now", () => {
    for (const platform of ["darwin", "linux", "win32"] as const) {
      expect(cursorSetup.offered(platform)).toBe(false);
    }
  });

  it("is a word like any other, and no line speaks of it", async () => {
    expect(await say("setup", false)).toMatch(/^Metaphor doesn't know that command/);
    expect(server.requests).toEqual([]);
    for (const words of ["help", "status", "on", "recall on", "recall status", "off"]) {
      expect(await say(words, false)).not.toMatch(/setup/i);
    }
    expect(await say("help", true)).toContain("setup off   Turn everything off and sign out.");
  });

  it("still ends a sign-in setup made while it was offered", async () => {
    await say("setup");
    const said = await say("setup off", false);
    expect(said).toContain("The memory tools are signed out.");
    expect(await kept()).toEqual([undefined, undefined, undefined]);
    expect(live()).toEqual([]);
    // Nothing else of setup's comes back with it.
    expect(await say("setup", false)).toMatch(/^Metaphor doesn't know that command/);
    expect(await say("setup now", false)).toMatch(/^Metaphor doesn't know that command/);
  });

  it("ends the tools' sign-in even with setup's own notes gone", async () => {
    await say("setup");
    rmSync(join(dataDir, "tools-owner"));
    rmSync(join(dataDir, "signed-in-since.json"));
    await say("setup off", false);
    expect(live()).toEqual([]);
  });

  it("signs recall and capture in through one page, and no memory tools", async () => {
    expect((await say("allow", false)).split("\n").slice(0, 2)).toEqual([
      "Metaphor is on: auto recall and auto capture (Beta).",
      "Start a new chat to use it.",
    ]);
    expect((await kept()).map((each) => each !== undefined)).toEqual([false, true, true]);
    // The other use's own command finds the same sign-in, and opens no page of its own.
    const first = await kept();
    await say("recall allow", false);
    expect(await kept()).toEqual(first);
  });

  it.each([false, true])(
    "leaves the server in mcp.json to whoever ran only `allow`, with setup offered: %s",
    async (offered) => {
      await say("allow", false);
      expect(setUpHere(dataDir)).toBe(false);
      expect(refuse({ url: OURS })).toEqual({});
      expect(await hook({ hook_event_name: "workspaceOpen" }, { setupOffered: offered })).toEqual(
        {},
      );
      // Setup, run later, takes the tools over.
      await say("setup");
      expect(setUpHere(dataDir)).toBe(true);
      expect(refuse({ url: OURS })).toHaveProperty("permission", "deny");
    },
  );

  it("counts a mark nobody can read as setup's, for the server in mcp.json too", () => {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, "signed-in-since.json"), "{");
    expect(setUpHere(dataDir)).toBe(true);
    expect(refuse({ url: OURS })).toHaveProperty("permission", "deny");
  });
});

describe("an off that can't do or say it all", () => {
  const TOOLS_STAY = `The memory tools are still signed in: ${cursorSetup.command} off signs them out.`;
  const TOOLS_MAY = `The memory tools may still be signed in: ${cursorSetup.command} off signs them out.`;
  const UNCONFIRMED =
    "Metaphor couldn't confirm the sign-in ended. End it in the console, under Agents & MCP.";
  const failing = (words: string, fetchFn: Fetch = local) =>
    commandOutput(
      words.split(" "),
      {},
      {
        home: root,
        platform: "darwin",
        storeOf: (dir, slot) => {
          const store = storeOf(dir, slot);
          if (slot === "capture") {
            vi.spyOn(store, "readAll").mockRejectedValue(new Error("/Users/ada: broken"));
          }
          return store;
        },
        setupOffered: true,
        part: { origin: server.origin, fetch: fetchFn, open: browser() },
      },
    );

  it("still says the memory tools stay when it fails", async () => {
    await say("setup");
    const said = await failing("off");
    expect(said.split("\n")).toContain(TOOLS_STAY);
    expect(said).not.toContain("/Users/ada");
  });

  it("keeps recall's unconfirmed line when capture's off fails", async () => {
    await say("setup");
    const away: Fetch = async (input, init) => {
      if (String(input).endsWith("/revoke")) throw new TypeError("fetch failed");
      return local(input, init);
    };
    expect(await failing("off everything", away)).toContain(UNCONFIRMED);
  });

  it("says the memory tools may stay where a setup was killed once the server gave them", async () => {
    expect(await say("everything off")).not.toContain("memory tools");
    // As such a setup leaves it: asked for, given, and never kept.
    writeFileSync(
      join(dataDir, `aside-tools-${"a".repeat(32)}.json`),
      JSON.stringify({ client: "client-1", pid: 0, at: Date.now(), asked: true }),
    );
    expect((await say("everything off")).split("\n")).toContain(TOOLS_MAY);
  });

  it("says the memory tools may stay where a stopped setup kept them and noted nothing", async () => {
    await say("setup");
    await say("off everything");
    rmSync(join(dataDir, "tools-signed-in"));
    expect((await say("off")).split("\n")).toContain(TOOLS_MAY);
    expect(await say("setup off", false)).toContain("The memory tools are signed out.");
    expect(live()).toEqual([]);
  });
});
