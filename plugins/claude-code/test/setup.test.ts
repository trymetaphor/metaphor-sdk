// `/metaphor:setup` (src/setup-command.ts, src/setup-controls.ts) against a server on this machine:
// one page, then each thing on or off as the page was left, and `off` ends all of it. Then the line
// a session's start shows about it (src/setup-line.ts), and that only macOS offers setup.

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CLAUDES_SIGN_IN,
  LOGOUT_COMMAND,
  OLD_TOOLS_SIGN_IN,
  RECONNECT_COMMAND,
  RESTART_OTHERS,
  RESTART_OTHERS_FIRST,
} from "../src/agent-setup.ts";
import { setCapture } from "../src/capture.ts";
import { FIRST_PAGE, runCommand, turnCaptureOn } from "../src/command.ts";
import { type ControlsContext, runControls } from "../src/controls.ts";
import { TOOLS_LOCK } from "../src/grant-locks.ts";
import { CLAUDE_CODE, useHost } from "../src/host.ts";
import type { Notice } from "../src/notice.ts";
import { signIn } from "../src/oauth.ts";
import type { PromptId, SessionId } from "../src/payload.ts";
import { CONFIG_FILE, readControls } from "../src/policy.ts";
import { recallOn, setRecall, usableGrant } from "../src/recall.ts";
import { runRecallCommand } from "../src/recall-command.ts";
import { refreshRecall } from "../src/refresh.ts";
import { runHook } from "../src/run.ts";
import type { SetupContext } from "../src/setup-command.ts";
import { setupOutput } from "../src/setup-controls.ts";
import {
  lostText,
  NOT_OFFERED,
  newSetupText,
  notSetUpText,
  setupOffered,
  signedOutText,
} from "../src/setup-line.ts";
import { markSignIn } from "../src/signed-in-since.ts";
import { type SpooledTurn, spool, spooled } from "../src/spool.ts";
import {
  GRANT_FILE,
  GrantStore,
  RECALL_GRANT_FILE,
  recallSignedIn,
  type Slot,
  TOOLS_SIGNED_IN_FILE,
} from "../src/token-store.ts";
import { readTold } from "../src/told.ts";
import { renewTools, toolsToken } from "../src/tools.ts";
import { toolsOwner } from "../src/tools-owner.ts";
import { keepFromHook, keepTyped, TYPED_DIR } from "../src/typed.ts";
import { browser, type FakeServer, fakeServer } from "./fake-server.ts";

const SESSION = "11111111-1111-4111-8111-111111111111";
const SLOTS: readonly Slot[] = ["tools", "recall", "capture"];
const ALL_ON = `Metaphor is on: memory tools, auto recall and auto capture (Beta). To use the memory tools in this session, run ${RECONNECT_COMMAND}.`;

let root: string;
let dataDir: string;
let pluginRoot: string;
let server: FakeServer;
let notices: Notice[];

const platform = Object.getOwnPropertyDescriptor(process, "platform");
const runOn = (value: NodeJS.Platform): void => {
  Object.defineProperty(process, "platform", { ...platform, value });
};

beforeEach(async () => {
  // Setup is offered on macOS alone, whatever these tests run on.
  runOn("darwin");
  useHost(CLAUDE_CODE);
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-setup-")));
  dataDir = join(root, "data");
  pluginRoot = join(root, "plugins", "0.3.0");
  mkdirSync(pluginRoot, { recursive: true });
  server = await fakeServer();
  notices = [];
});

afterEach(async () => {
  if (platform !== undefined) Object.defineProperty(process, "platform", platform);
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

// The file store: tests never touch the machine's keychain.
const storeOf = (dir: string, slot: Slot) => new GrantStore(dir, { system: undefined, slot });

const env = (part: Record<string, string> = {}) => ({
  CLAUDE_PLUGIN_DATA: dataDir,
  CLAUDE_PLUGIN_ROOT: pluginRoot,
  CLAUDE_CODE_ENTRYPOINT: "cli",
  CLAUDE_CODE_SESSION_ATTENDED: "1",
  ...part,
});

const setup = (
  words: readonly string[] = [],
  part: Omit<Partial<SetupContext>, "env"> = {},
  more: Record<string, string> = {},
) =>
  setupOutput(
    words[0] === "--data" ? words : ["--", ...words],
    env(more),
    (notice) => notices.push(notice),
    storeOf,
    {
      origin: server.origin,
      open: browser(),
      ...part,
    },
  );

/** A keychain in memory. Locked, it reads as unreadable and keeps what it is told to delete. */
function lockable() {
  const items = new Map<Slot, string>();
  const chain = { locked: false };
  const store = (dir: string, slot: Slot) =>
    new GrantStore(dir, {
      slot,
      system: {
        kind: "keychain",
        async read() {
          if (chain.locked) return { status: "unreadable" };
          const record = items.get(slot);
          return record === undefined ? { status: "missing" } : { status: "kept", record };
        },
        async write(record) {
          if (!chain.locked) items.set(slot, record);
          return !chain.locked;
        },
        async remove() {
          if (!chain.locked) items.delete(slot);
        },
      },
    });
  const run = (words: readonly string[] = [], part: Omit<Partial<SetupContext>, "env"> = {}) =>
    setupOutput(["--", ...words], env(), undefined, store, {
      origin: server.origin,
      open: browser(),
      ...part,
    });
  return { chain, items, run };
}

const live = (): string[] =>
  server.issued.map((each) => each.refreshToken).filter((each) => !server.revoked.includes(each));

const kept = async (): Promise<Slot[]> => {
  const found: Slot[] = [];
  for (const slot of SLOTS) {
    if ((await storeOf(dataDir, slot).read(Date.now())) !== undefined) found.push(slot);
  }
  return found;
};

describe("/metaphor:setup", () => {
  it("turns everything on after one page, on a machine with nothing kept", async () => {
    const text = await setup();
    expect(text.split("\n")[0]).toBe(ALL_ON);
    expect(text).not.toMatch(/ is off/);
    expect(await kept()).toEqual(SLOTS);
    expect(recallOn(dataDir)).toBe(true);
    expect(readControls(dataDir).on).toBe(true);
    // One page for the person, then one silent request for each grant.
    expect(
      server.authorizeUrls.filter((url) => url.searchParams.get("prompt") !== "none"),
    ).toHaveLength(1);
    expect(toolsOwner(dataDir, pluginRoot)).toBe("plugin");
  });

  it("counts the person as told what capture sends only once the answer is out", async () => {
    const text = await setup();
    expect(notices).toHaveLength(1);
    expect(text).toContain(notices[0]?.line);
    expect(readTold(dataDir)).toBe(false);
    notices[0]?.done(true);
    expect(readTold(dataDir)).toBe(true);
  });

  it.each([
    { left: ["capture"], says: "memory tools and auto recall", off: ["Auto capture"] },
    { left: ["recall"], says: "memory tools and auto capture (Beta)", off: ["Auto recall"] },
    { left: ["recall", "capture"], says: "memory tools", off: ["Auto recall", "Auto capture"] },
  ])("leaves off what the page left off: $left", async ({ left, says, off }) => {
    server.leftOff = left;
    const text = await setup();
    expect(text).toContain(`Metaphor is on: ${says}. `);
    for (const name of off) expect(text).toContain(`${name} is off.`);
    expect(recallOn(dataDir)).toBe(!left.includes("recall"));
    expect(readControls(dataDir).on).toBe(!left.includes("capture"));
    expect(await kept()).toEqual(SLOTS.filter((slot) => !left.includes(slot)));
  });

  it("turns off, and signs out, what was on and is now left off", async () => {
    await setup();
    server.leftOff = ["recall", "capture"];
    await setup();
    expect(recallOn(dataDir)).toBe(false);
    expect(readControls(dataDir).on).toBe(false);
    expect(await kept()).toEqual(["tools"]);
    // Only the tools' new grant is left on the server.
    expect(live()).toHaveLength(1);
  });

  it("says to restart other open windows, the first time too", async () => {
    useHost({ ...CLAUDE_CODE, agentStarted: () => 1 });
    const agent = { CLAUDE_PID: "7" };
    expect(await setup([], {}, agent)).toContain(RESTART_OTHERS);
    expect(await setup([], {}, agent)).toContain(RESTART_OTHERS);
  });

  it("says how to end a sign-in made through /mcp, only where there may be one", async () => {
    expect(await setup()).not.toContain(LOGOUT_COMMAND);
    rmSync(dataDir, { recursive: true });
    mkdirSync(join(root, "plugins", "0.2.0"));
    expect(await setup()).toContain(OLD_TOOLS_SIGN_IN);
    // The tools are the plugin's from then on.
    expect(await setup()).not.toContain(LOGOUT_COMMAND);
  });

  it("doesn't count the next person as told what capture sends", async () => {
    await setup();
    notices[0]?.done(true);
    expect(readTold(dataDir)).toBe(true);
    await setup();
    expect(readTold(dataDir)).toBe(false);
    expect(notices).toHaveLength(2);
  });

  it("says the tools aren't kept from other windows where no one can say when one started", async () => {
    useHost({ ...CLAUDE_CODE, agentStarted: () => undefined });
    const text = await setup();
    expect(text).toContain(RESTART_OTHERS_FIRST);
    expect(text).not.toContain(RESTART_OTHERS);
  });

  it("signs the memory tools out though the signed-out note can't be written", async () => {
    await setup();
    rmSync(join(dataDir, "signed-out-told"), { force: true, recursive: true });
    mkdirSync(join(dataDir, "signed-out-told", "x"), { recursive: true });
    await setup(["off"]);
    expect([await kept(), live()]).toEqual([[], []]);
  });

  it("never says nothing has changed once it began to turn something off", async () => {
    await setup();
    server.leftOff = ["recall"];
    const failing = (dir: string, slot: Slot): GrantStore => {
      const store = storeOf(dir, slot);
      if (slot === "recall") {
        store.removeSurely = async () => {
          throw new Error("no");
        };
      }
      return store;
    };
    const text = await setupOutput(["--"], env(), undefined, failing, {
      origin: server.origin,
      open: browser(),
    });
    expect(text).toBe("The sign-in failed.");
  });

  it("ends capture's old sign-in through capture's own off, before the new ones are kept", async () => {
    await setup();
    const old = (await storeOf(dataDir, "capture").read(Date.now()))?.refreshToken;
    const tools = (await storeOf(dataDir, "tools").read(Date.now()))?.refreshToken;
    server.leftOff = ["capture"];
    const seen: { on: boolean; tools: string | undefined }[] = [];
    await setup([], {
      fetch: async (input, init) => {
        if (old !== undefined && String(init?.body).includes(old)) {
          const kept = await storeOf(dataDir, "tools").read(Date.now());
          seen.push({ on: readControls(dataDir).on, tools: kept?.refreshToken });
        }
        return fetch(input, init);
      },
    });
    // Off already when its grant is ended, with the last sign-in still in place.
    expect(seen[0]).toEqual({ on: false, tools });
  });

  it("says what is off now when the sign-in fails after the page was answered", async () => {
    await setup();
    server.leftOff = ["recall"];
    let writes = 0;
    const failing = (dir: string, slot: Slot): GrantStore => {
      const store = storeOf(dir, slot);
      return new Proxy(store, {
        get(target, name) {
          if (name === "write") {
            return async () => {
              writes += 1;
              throw new Error("no");
            };
          }
          const value: unknown = Reflect.get(target, name, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    };
    const text = await setupOutput(["--"], env(), undefined, failing, {
      origin: server.origin,
      open: browser(),
    });
    expect(writes).toBeGreaterThan(0);
    expect(text).toBe(
      "Your last sign-in was ended, but your keychain didn't keep the new one. You are signed out. Run /metaphor:setup again.\nAuto recall is off, as you chose on the page.",
    );
    expect(live()).toEqual([]);
  });

  it("says which sign-ins are still kept when the keychain locks while the page is open", async () => {
    const { chain, run } = lockable();
    await run();
    const before = live();
    server.leftOff = ["recall", "capture"];
    const real = browser();
    const text = await run([], {
      open: async (url) => {
        chain.locked = true;
        await real(url);
      },
    });
    expect(text.split("\n")).toEqual([
      "Your keychain is locked. Unlock it, then run /metaphor:setup again.",
      "Auto recall and Auto capture are off, as you chose on the page.",
      "The last sign-in for auto recall and auto capture is still kept here. /metaphor:setup off ends it.",
    ]);
    expect(live()).toEqual(before);
    chain.locked = false;
    await run(["off"]);
    expect(live()).toEqual([]);
  });

  it("ends recall alone with `recall off`, leaving the tools and capture as they are", async () => {
    await setup();
    const recall = (await storeOf(dataDir, "recall").read(Date.now()))?.refreshToken;
    const text = await runRecallCommand(["off"], { dataDir, store: storeOf(dataDir, "recall") });
    expect(text).toBe("Recall is off, and this machine is signed out of recall.");
    expect(server.revoked).toEqual([recall]);
    expect(await kept()).toEqual(["tools", "capture"]);
    expect(recallOn(dataDir)).toBe(false);
    expect(readControls(dataDir).on).toBe(true);
    expect(toolsOwner(dataDir, pluginRoot)).toBe("plugin");
  });

  it("changes nothing when the person says no", async () => {
    server.sayNo = true;
    expect(await setup()).toBe("You said no in the browser, so nothing has changed.");
    expect(recallOn(dataDir)).toBe(false);
    expect(readControls(dataDir).on).toBe(false);
    expect(await kept()).toEqual([]);
  });

  // The page's own request, then each of the three grants'.
  it.each([1, 2, 3, 4])(
    "never says they said no when the server turns away its request %i",
    async (at) => {
      server.tooManyAt = at;
      expect(await setup()).toBe(
        "Metaphor can't set this up just now. Nothing has changed. Try again later.",
      );
      expect(await kept()).toEqual([]);
    },
  );

  it("leaves what is on as it is when the person says no the second time", async () => {
    await setup();
    const before = live();
    server.sayNo = true;
    await setup();
    expect(live()).toEqual(before);
    expect(recallOn(dataDir)).toBe(true);
    expect(readControls(dataDir).on).toBe(true);
  });

  it("changes nothing on a server from before the recall scope", async () => {
    server.beforeRecall = true;
    expect(await setup()).toContain("can't set this up just now. Nothing has changed.");
    expect(await kept()).toEqual([]);
    expect(recallOn(dataDir)).toBe(false);
  });

  it("changes nothing for words it doesn't know", async () => {
    expect(await setup(["everything"])).toContain("Nothing has changed.");
    expect(server.requests).toEqual([]);
  });

  it("changes nothing for an off given in the wrong place", async () => {
    expect(await setup(["--data", dataDir, "off"])).toContain("Nothing has changed.");
    expect(server.requests).toEqual([]);
  });

  it("never prints a token", async () => {
    const text = `${await setup()}\n${await setup(["off"])}`;
    for (const { accessToken, refreshToken } of server.issued) {
      expect(text).not.toContain(accessToken);
      expect(text).not.toContain(refreshToken);
    }
  });
});

describe("/metaphor:setup off", () => {
  it.each([[["off"]], [["OFF."]], [["turn", "it", "off"]]])(
    "ends everything: %j",
    async (words) => {
      await setup();
      const text = await setup(words);
      expect(live()).toEqual([]);
      expect(await kept()).toEqual([]);
      expect(recallOn(dataDir)).toBe(false);
      expect(readControls(dataDir).on).toBe(false);
      expect(text).toContain("The memory tools are signed out.");
      expect(text).toContain(LOGOUT_COMMAND);
    },
  );

  it("deletes the sign-ins when the server can't be reached, and says it isn't confirmed", async () => {
    await setup();
    const text = await setup(["off"], {
      fetch: async () => {
        throw new Error("offline");
      },
    });
    expect(await kept()).toEqual([]);
    expect(text).toContain(
      "couldn't confirm the sign-in ended. End it in the console, under Agents & MCP.",
    );
  });

  it("says what is still kept while the keychain is locked, and ends it once it isn't", async () => {
    const { chain, items, run } = lockable();
    await run();
    chain.locked = true;
    const locked = `Your keychain is locked, so the sign-in couldn't be deleted. Unlock it, then run /metaphor:setup off again.`;
    expect((await run(["off"])).split("\n")).toEqual([
      `Recall is off. ${locked}`,
      `Auto capture is off. Nothing waiting here was sent. ${locked}`,
      "What was saved before stays in Metaphor. You can forget it in the console.",
      `The memory tools are still signed in. ${locked}`,
    ]);
    expect([recallOn(dataDir), readControls(dataDir).on]).toEqual([false, false]);
    expect(live()).toHaveLength(3);
    chain.locked = false;
    expect(await run(["off"])).toContain("The memory tools are signed out.");
    expect([live(), items.size]).toEqual([[], 0]);
  });

  it("names its own command when `off` or `recall off` finds the keychain locked", async () => {
    const { chain, run } = lockable();
    await run();
    chain.locked = true;
    const stuck = (slot: "capture" | "recall") =>
      new GrantStore(dataDir, {
        slot,
        system: {
          kind: "keychain",
          read: async () => ({ status: "unreadable" }),
          write: async () => false,
          remove: async () => {},
        },
      });
    const capture = await runCommand(["off"], {
      dataDir,
      session: undefined,
      store: stuck("capture"),
    });
    expect(capture).toContain("Unlock it, then run /metaphor:capture off again.");
    const recall = await runRecallCommand(["off"], { dataDir, store: stuck("recall") });
    expect(recall).toContain("Unlock it, then run /metaphor:capture recall off again.");
    for (const said of [capture, recall]) {
      expect(said).not.toContain("signed out");
      expect(said).not.toContain("It is deleted here");
    }
  });

  it("never says the tools are signed out where Claude Code's own sign-in may serve them", async () => {
    // Updated from a version before setup, which nobody has run since.
    mkdirSync(join(root, "plugins", "0.2.0"));
    const text = await setup(["off"]);
    expect(text).toContain(CLAUDES_SIGN_IN);
    expect(text).not.toContain("The memory tools are signed out.");
    await setup();
    expect(await setup(["off"])).toContain("The memory tools are signed out.");
  });

  it("works on a machine with nothing kept", async () => {
    expect(await setup(["off"])).toContain("The memory tools are signed out.");
  });

  it("leaves a sign-in made while it ran alone, once it lost the tools' lock", async () => {
    await setup();
    const ended = live();
    let theirs: string | undefined;
    await setup(["off"], {
      fetch: async (input, init) => {
        const tools = String(init?.body).includes(ended[0] ?? "none");
        if (tools && theirs === undefined) {
          theirs = "signing in";
          rmSync(join(dataDir, TOOLS_LOCK), { force: true });
          const next = await signIn({
            origin: server.origin,
            scope: "memory offline_access",
            open: browser(),
          });
          theirs = next.refreshToken;
          markSignIn(dataDir, Date.now(), next.clientId, {});
          await storeOf(dataDir, "tools").write(next);
        }
        return fetch(input, init);
      },
    });
    expect((await storeOf(dataDir, "tools").read(Date.now()))?.refreshToken).toBe(theirs);
    expect(live()).toEqual([theirs]);
  });
});

describe("a sign-in past its 90 days", () => {
  const LATER = 91 * 24 * 60 * 60 * 1000;
  const later = () => Date.now() + LATER;
  const marker = (name: string) => existsSync(join(dataDir, name));

  it("is deleted by the tools' renewer, which their helper starts", async () => {
    await setup();
    const store = storeOf(dataDir, "tools");
    let begun = 0;
    const startRenewal = () => {
      begun += 1;
    };
    expect(await toolsToken({ store, now: later, startRenewal })).toBeUndefined();
    expect([begun, marker(TOOLS_SIGNED_IN_FILE)]).toEqual([1, true]);
    expect(await renewTools({ dataDir, store, now: later })).toBe("none");
    expect(marker(TOOLS_SIGNED_IN_FILE)).toBe(false);
    expect(await toolsToken({ store, now: later, startRenewal })).toBeUndefined();
    expect(begun).toBe(1);
  });

  it("is deleted by recall's refresher, which a prompt starts", async () => {
    await setup();
    const store = storeOf(dataDir, "recall");
    let begun = 0;
    const ask = async () => {
      const context = {
        dataDir,
        env: env(),
        now: later(),
        store,
        startRefresh: () => {
          begun += 1;
        },
      };
      return usableGrant(context, store, server.origin, AbortSignal.timeout(5_000));
    };
    expect(await ask()).toBeUndefined();
    expect([begun, recallSignedIn(dataDir)]).toEqual([1, true]);
    expect(await refreshRecall({ dataDir, store, now: later })).toBe("none");
    expect(recallSignedIn(dataDir)).toBe(false);
    expect(await ask()).toBeUndefined();
    expect(begun).toBe(1);
  });

  it.each([
    ["capture", "past its days"],
    ["recall", "past its days"],
    ["capture", "damaged"],
    ["recall", "damaged"],
  ] as const)("is deleted by any command: %s, %s", async (slot, how) => {
    await setup();
    if (how === "damaged") {
      writeFileSync(join(dataDir, slot === "capture" ? GRANT_FILE : RECALL_GRANT_FILE), "{");
    }
    const part = { dataDir, store: storeOf(dataDir, slot), now: later };
    const said =
      slot === "capture"
        ? await runCommand(["status"], { ...part, session: undefined })
        : await runRecallCommand(["status"], part);
    expect(said).toContain("This machine is not signed in");
    expect(said).not.toContain("last setup");
    expect(await storeOf(dataDir, slot).spent(later())).toBe(false);
    // Off with it, or it would say on for good: nothing starts a sender with no sign-in noted.
    expect(said).toMatch(/^(Auto capture|Recall before each prompt) is off\./);
    expect(said).toContain("The sign-in it had can no longer be used. Run /metaphor:capture");
    expect([readControls(dataDir).on, recallOn(dataDir)]).toEqual([
      slot !== "capture",
      slot !== "recall",
    ]);
  });

  it("says no more of it once `allow` has signed in again", async () => {
    const part = {
      dataDir,
      session: undefined,
      store: storeOf(dataDir, "capture"),
      origin: server.origin,
      open: browser(),
    };
    await runCommand(["allow"], part);
    const text = await runCommand(["allow"], { ...part, now: later });
    expect(text).toContain("Auto capture (Beta) is on.");
    expect(text).not.toContain("run out");
    expect(readControls(dataDir).on).toBe(true);
  });
});

describe("an off typed elsewhere as setup ends", () => {
  /** Runs setup, with `meanwhile` as recall's first lines are fetched: its grants are kept. */
  const during = (meanwhile: () => Promise<unknown>, part: Partial<SetupContext> = {}) => {
    let ran = false;
    return setup([], {
      ...part,
      fetch: async (input, init) => {
        const own = /\/(token|revoke|register|authorize)$|well-known/.test(String(input));
        if (!ran && !own) {
          ran = true;
          await meanwhile();
        }
        return fetch(input, init);
      },
    });
  };
  const captureOff = () =>
    runCommand(["off"], { dataDir, session: undefined, store: storeOf(dataDir, "capture") });
  const recallOff = () => runRecallCommand(["off"], { dataDir, store: storeOf(dataDir, "recall") });

  it.each([
    {
      name: "capture",
      off: captureOff,
      on: "memory tools and auto recall",
      says: "Auto capture is off. To turn it on, run /metaphor:setup and use its switch on the page.",
    },
    {
      name: "recall",
      off: recallOff,
      on: "memory tools and auto capture (Beta)",
      says: "Auto recall is off. Run /metaphor:setup to turn it on.",
    },
  ])("setup says $name is off", async ({ name, off, on, says }) => {
    const text = await during(off);
    expect(text.split("\n")[0]).toContain(`Metaphor is on: ${on}. `);
    expect(text).toContain(says);
    expect(await kept()).toEqual(SLOTS.filter((slot) => slot !== name));
    expect({ capture: readControls(dataDir).on, recall: recallOn(dataDir) }).toEqual({
      capture: name !== "capture",
      recall: name !== "recall",
    });
  });

  it.each([
    {
      what: "recall",
      off: recallOff,
      says: "Metaphor is on: memory tools and auto capture (Beta). ",
    },
    { what: "setup", off: () => setup(["off"]), says: "so this sign-in has ended." },
    // Turned off after its own last read, with the grant still to be seen.
    { what: "capture", off: captureOff, says: "Metaphor is on: memory tools and auto recall. " },
  ])("counts a $what off that lands at setup's last keychain read", async (row) => {
    let briefed = false;
    let off: Promise<unknown> | undefined;
    const late = (dir: string, slot: Slot): GrantStore => {
      const store = storeOf(dir, slot);
      const read = store.read.bind(store);
      // Capture's read comes after recall's, the last wait before setup answers.
      store.read = async (at) => {
        const found = await read(at);
        if (slot === "capture" && briefed && off === undefined) {
          off = row.off();
          await off;
          // The capture row's off is after the grant was seen; the others' before.
          if (row.what !== "capture") return read(at);
        }
        return found;
      };
      return store;
    };
    const text = await setupOutput(["--"], env(), (notice) => notices.push(notice), late, {
      origin: server.origin,
      open: browser(),
      fetch: async (input, init) => {
        if (new URL(String(input)).pathname.startsWith("/recall")) briefed = true;
        return fetch(input, init);
      },
    });
    expect(off).toBeDefined();
    expect(text.split("\n")[0]).toContain(row.says);
    expect(row.what === "capture" ? readControls(dataDir).on : recallOn(dataDir)).toBe(false);
  });

  it("says it has all ended after `/metaphor:setup off`", async () => {
    const text = await during(() => setup(["off"]));
    expect(text).toBe(
      "Metaphor was turned off or set up in another session meanwhile, so this sign-in has ended. Run /metaphor:setup to sign in again.",
    );
    expect(live()).toEqual([]);
    expect([readControls(dataDir).on, recallOn(dataDir)]).toEqual([false, false]);
  });

  it("claims nothing of another setup's, and turns none of it off", async () => {
    let theirs = "";
    const text = await during(async () => {
      theirs = await setup();
    });
    expect(theirs).toContain(ALL_ON);
    expect(text).toContain("so this sign-in has ended.");
    expect(live()).toHaveLength(3);
    expect(await kept()).toEqual(SLOTS);
    expect([readControls(dataDir).on, recallOn(dataDir)]).toEqual([true, true]);
  });

  it.each([
    { name: "capture", off: captureOff, on: () => turnCaptureOn(dataDir) },
    { name: "recall", off: recallOff, on: () => setRecall(dataDir, true) },
  ])("stays off when setup turned $name on after it began", async ({ name, on }) => {
    await setup();
    const slot = name as "capture" | "recall";
    const real = storeOf(dataDir, slot);
    const store = new Proxy(real, {
      get(target, key) {
        if (key === "remove") {
          return async () => {
            on();
            await target.remove();
          };
        }
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    if (slot === "capture") await runCommand(["off"], { dataDir, session: undefined, store });
    else await runRecallCommand(["off"], { dataDir, store });
    expect(slot === "capture" ? readControls(dataDir).on : recallOn(dataDir)).toBe(false);
  });
});

describe("the words typed after the command", () => {
  const typed = (command: string, args: string) =>
    keepFromHook(
      {
        session_id: SESSION,
        hook_event_name: "UserPromptExpansion",
        expansion_type: "slash_command",
        command_name: command,
        command_args: args,
      },
      env(),
      Date.now(),
    );

  it("reach setup through the hook that keeps them", async () => {
    await setup();
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    typed("metaphor:setup", "off");
    await setup(["--data", dataDir, "--session", SESSION, "--typed"]);
    expect(await kept()).toEqual([]);
  });

  it("change nothing when none were kept", async () => {
    await setup();
    await setup(["--data", dataDir, "--session", SESSION, "--typed"]);
    expect(await kept()).toEqual(SLOTS);
  });
});

describe("`allow`, once setup is offered", () => {
  const BENS = "22222222-2222-4222-8222-222222222222" as SessionId;
  const allow = (words: string, part: Partial<ControlsContext> = {}) =>
    runControls(words.split(" "), {
      dataDir,
      session: SESSION as SessionId,
      store: storeOf(dataDir, "capture"),
      recallStore: storeOf(dataDir, "recall"),
      storeOf: (slot) => storeOf(dataDir, slot),
      env: env(),
      origin: server.origin,
      open: browser(),
      setupOffered: true,
      ...part,
    });
  const pages = (): (string | null)[] =>
    server.authorizeUrls
      .filter((url) => url.searchParams.get("prompt") === null)
      .map((url) => url.searchParams.get("scope"));
  const turn: SpooledTurn = {
    key: "30000000-0000-5000-8000-000000000001" as SpooledTurn["key"],
    role: "user",
    text: "Where is the orchard ladder?",
    at: Date.now(),
    session: SESSION as SessionId,
    turn: "10000000-0000-4000-8000-000000000001" as PromptId,
    cwd: "/",
  };

  it.each(["allow", "recall allow"])(
    "%s signs in for everything where nobody set up",
    async (words) => {
      const on = await allow(words.replace("allow", "on"));
      expect(on).toContain(FIRST_PAGE);
      expect(on).not.toContain("signs in on its own");
      expect(await allow(words)).toContain(ALL_ON);
      expect(pages()).toEqual(["memory recall capture offline_access"]);
      expect(await kept()).toEqual(SLOTS);
      expect(await allow("on")).not.toContain(FIRST_PAGE);
    },
  );

  it("asks for no memory tools until then", async () => {
    expect(await allow("allow", { setupOffered: false })).toContain(
      "Metaphor is on: auto recall and auto capture (Beta).",
    );
    expect(pages()).toHaveLength(1);
    expect(await kept()).toEqual(["recall", "capture"]);
  });

  it.each([
    { words: "allow", slot: "recall" },
    { words: "recall allow", slot: "capture" },
  ] as const)(
    "$words changes nothing on a server from before the recall scope",
    async ({ words, slot }) => {
      // Signed in as the release before did, for one use.
      const part = {
        dataDir,
        store: storeOf(dataDir, slot),
        origin: server.origin,
        open: browser(),
      };
      await (slot === "recall"
        ? runRecallCommand(["allow"], part)
        : runCommand(["allow"], { ...part, session: SESSION as SessionId }));
      const before = live();
      if (slot === "capture") spool(dataDir, turn);
      const waiting = spooled(dataDir);
      server.beforeRecall = true;
      const text = await allow(words);
      expect(text).toBe(
        "Metaphor can't set this up just now. Nothing has changed. Try again later.",
      );
      expect(live()).toEqual(before);
      expect(await kept()).toEqual([slot]);
      expect(spooled(dataDir)).toEqual(waiting);
      expect(waiting).toHaveLength(slot === "capture" ? 1 : 0);
      expect(recallOn(dataDir)).toBe(slot === "recall");
      expect(readControls(dataDir).on).toBe(slot === "capture");
    },
  );

  describe("with a sign-in kept already, which may be someone else's", () => {
    const uses = [
      { words: "allow", use: "Auto capture (Beta)" },
      { words: "recall allow", use: "Recall" },
    ];

    it.each(uses)("$words says whose account it goes by", async ({ words, use }) => {
      await setup(["--data", dataDir, "--session", SESSION, "--"]);
      const before = live();
      const text = await allow(words);
      expect(text).toContain(`${use} is on. `);
      expect(text).toContain("the account this computer is signed in to");
      expect(text).toContain("To change the account, run /metaphor:setup.");
      expect(text).not.toMatch(/\byour (Metaphor|memory|account|sign-in)\b|\byours\b/i);
      expect([live(), pages().length]).toEqual([before, 1]);
    });

    it.each(uses)("$words says a window left out of it saves nothing", async ({ words, use }) => {
      await setup(["--data", dataDir, "--session", SESSION, "--"]);
      const text = await allow(words, { session: BENS });
      expect(text).toContain(
        `${use} is on for the account this computer is signed in to, but not in this window, which was open before that sign-in.`,
      );
      expect(text).not.toContain("From your next prompt");
      expect(text).not.toContain("from your next message");
    });

    it.each(["status", "on", "recall status", "recall on"])(
      "%s says it is not on in a window left out of it",
      async (words) => {
        await setup(["--data", dataDir, "--session", SESSION, "--"]);
        const out = "Not in this window, which was open before the last sign-in.";
        expect(await allow(words, { session: BENS })).toContain(out);
        expect(await allow(words)).not.toContain(out);
        await allow("off");
        await allow("recall off");
        expect(await allow(words, { session: BENS })).not.toContain(out);
      },
    );

    it.each(uses)("$words says what is paused", async ({ words, use }) => {
      await setup(["--data", dataDir, "--session", SESSION, "--"]);
      writeFileSync(
        join(dataDir, CONFIG_FILE),
        JSON.stringify({ on: true, paused_session: SESSION }),
      );
      const text = await allow(words);
      expect(text).toContain(`${use} is on for the account this computer is signed in to. `);
      expect(text).toContain("is paused: nothing from it is captured or recalled.");
    });
  });
});

/** The line a session's start shows the person. */
async function line(part: { source?: string; entry?: string } = {}): Promise<string | undefined> {
  const out = await runHook(
    JSON.stringify({
      session_id: SESSION,
      cwd: root,
      hook_event_name: "SessionStart",
      source: part.source ?? "startup",
    }),
    env(part.entry === undefined ? {} : { CLAUDE_CODE_ENTRYPOINT: part.entry }),
    {
      home: root,
      recallStore: storeOf(dataDir, "recall"),
      startRefresh: () => {},
      fetch: async () => {
        throw new Error("a session start reached for the network");
      },
    },
  );
  if (out === undefined) return undefined;
  const answer = JSON.parse(out) as { systemMessage?: string };
  return answer.systemMessage;
}

describe("the line at a session's start", () => {
  it("asks a new person to set up, each time a session starts", async () => {
    expect(await line()).toBe(notSetUpText());
    expect(await line()).toBe(notSetUpText());
    for (const source of ["resume", "clear", "compact"]) {
      expect(await line({ source })).toBeUndefined();
    }
  });

  it("tells someone who had the plugin before of setup, once", async () => {
    mkdirSync(join(root, "plugins", "0.2.0"));
    expect(await line()).toBe(newSetupText());
    expect(await line()).toBeUndefined();
  });

  it.each([
    ["recall", () => setRecall(dataDir, true)],
    ["capture", () => setCapture(dataDir, true)],
  ])("tells someone with %s on already of setup, once", async (_name, turnOn) => {
    mkdirSync(dataDir, { mode: 0o700 });
    turnOn();
    expect(await line()).toBe(newSetupText());
    expect(await line()).toBeUndefined();
  });

  it("says nothing once set up, then says once that the sign-in ended", async () => {
    await setup();
    expect(await line()).toBeUndefined();
    await storeOf(dataDir, "tools").remove();
    expect(existsSync(join(dataDir, TOOLS_SIGNED_IN_FILE))).toBe(false);
    expect(await line()).toBe(signedOutText());
    expect(await line()).toBeUndefined();
    // Signed in and out again: said again.
    await setup();
    await storeOf(dataDir, "tools").remove();
    expect(await line()).toBe(signedOutText());
  });

  it("says once that recall's or capture's sign-in ended by itself, with the tools' still there", async () => {
    const lose = async (slot: "recall" | "capture"): Promise<void> => {
      const store = storeOf(dataDir, slot);
      await store.remove();
      store.markLost();
    };
    await setup();
    await lose("recall");
    expect(await line()).toBe(lostText("auto recall"));
    expect(await line()).toBeUndefined();
    await setup();
    await lose("recall");
    await lose("capture");
    expect(await line()).toBe(lostText("auto recall and auto capture"));
    // Signed in again before a session said it: nothing to say.
    await setup();
    await lose("capture");
    await setup();
    expect(await line()).toBeUndefined();
  });

  it("says that recall ended after it said the tools' sign-in had, and not in both", async () => {
    await setup();
    const recall = storeOf(dataDir, "recall");
    await storeOf(dataDir, "tools").remove();
    expect(await line()).toBe(signedOutText());
    await recall.remove();
    recall.markLost();
    expect(await line()).toBe(lostText("auto recall"));
    await setup();
    await storeOf(dataDir, "tools").remove();
    await recall.remove();
    recall.markLost();
    expect(await line()).toBe(signedOutText());
    expect(await line()).toBeUndefined();
  });

  it("says nothing to a person who turned it all off", async () => {
    await setup();
    await setup(["off"]);
    expect(await line()).toBeUndefined();
  });

  it("is for a person at a terminal alone", async () => {
    expect(await line({ entry: "sdk-cli" })).toBeUndefined();
  });
});

describe("where setup is offered", () => {
  it.each([
    ["darwin", true],
    ["win32", false],
    ["linux", false],
    ["freebsd", false],
  ] as const)("on %s: %s", (on, offered) => {
    expect(setupOffered(on)).toBe(offered);
  });

  it.each(["win32", "linux"] as const)(
    "changes nothing on %s, whatever is typed, and says how to sign in",
    async (on) => {
      runOn(on);
      setRecall(dataDir, true);
      for (const words of [[], ["off"], ["status"], ["please"]]) {
        expect(await setup(words)).toBe(NOT_OFFERED);
      }
      keepFromHook(
        {
          session_id: SESSION,
          hook_event_name: "UserPromptExpansion",
          expansion_type: "slash_command",
          command_name: "metaphor:setup",
          command_args: "off my secret plan",
        },
        { CLAUDE_PLUGIN_DATA: dataDir },
        Date.now(),
      );
      expect(existsSync(join(dataDir, TYPED_DIR))).toBe(false);
      // Words the hook of an earlier version kept go all the same.
      keepTyped(dataDir, SESSION as SessionId, "off my secret plan", Date.now());
      expect(await setup(["--data", dataDir, "--session", SESSION, "--typed"])).toBe(NOT_OFFERED);
      expect(readdirSync(join(dataDir, TYPED_DIR))).toEqual([]);
      expect(server.requests).toEqual([]);
      expect(recallOn(dataDir)).toBe(true);
      expect(await kept()).toEqual([]);
      expect(await line()).toBeUndefined();
    },
  );
});
