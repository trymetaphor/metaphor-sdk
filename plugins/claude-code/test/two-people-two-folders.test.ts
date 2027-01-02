// Two people at one computer login, each with a data folder of their own, as two CLAUDE_CONFIG_DIRs
// give, and one login keychain. The keychain code is the real one: only `security` is a stand-in.

import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { disconnectCapture } from "../src/account.ts";
import { handle, setCapture } from "../src/capture.ts";
import { UNCONFIRMED } from "../src/command.ts";
import { runControls } from "../src/controls.ts";
import { CLAUDE_CODE, useHost } from "../src/host.ts";
import { ENTRY_FILE } from "../src/keychain-entry.ts";
import { RECALL_REQUESTED_SCOPE, REQUESTED_SCOPE, refresh, revoke, signIn } from "../src/oauth.ts";
import type { PromptId, SessionId } from "../src/payload.ts";
import {
  CONFIG_FILE,
  GRANT_FILE,
  OFF_FILE,
  OLDER_SIGNED_IN_FILE,
  readControls,
  signedIn,
} from "../src/policy.ts";
import { recallOn, setRecall } from "../src/recall.ts";
import { refreshRecall } from "../src/refresh.ts";
import { runSender } from "../src/sender.ts";
import { runSetupCommand } from "../src/setup-command.ts";
import { setupLine, signedOutText } from "../src/setup-line.ts";
import { deleteSpool } from "../src/spool.ts";
import {
  type Grant,
  GrantStore,
  grantOf,
  MAX_GRANT_AGE_MS,
  OLDER_RECALL_SIGNED_IN_FILE,
  type Slot,
  systemBackend,
} from "../src/token-store.ts";
import { browser, type FakeServer, fakeServer } from "./fake-server.ts";

/** The login keychain: each item's secret, by its account. */
const keychain = vi.hoisted(() => new Map<string, string>());
/** Accounts the keychain won't read just now. */
const locked = vi.hoisted(() => new Set<string>());
vi.mock("node:child_process", async (load) => {
  const real = await load<typeof import("node:child_process")>();
  const security = (args: readonly string[], stdin: string): { code: number; out: string } => {
    const words = args[0] === "-i" ? stdin.trim().split(" ") : [...args];
    const after = (flag: string): string => words[words.indexOf(flag) + 1] ?? "";
    const account = after("-a");
    switch (words[0]) {
      case "add-generic-password":
        keychain.set(account, after("-w"));
        return { code: 0, out: "" };
      case "find-generic-password": {
        if (locked.has(account)) return { code: 36, out: "" };
        const found = keychain.get(account);
        return found === undefined ? { code: 44, out: "" } : { code: 0, out: `${found}\n` };
      }
      case "delete-generic-password":
        if (locked.has(account)) return { code: 36, out: "" };
        return { code: keychain.delete(account) ? 0 : 44, out: "" };
      default:
        throw new Error("not a keychain command");
    }
  };
  return {
    ...real,
    execFile: (
      file: string,
      args: readonly string[],
      _options: unknown,
      done: (error: object | null, out: string, err: string) => void,
    ) => {
      if (file !== "/usr/bin/security") throw new Error(`nothing may run ${file}`);
      return {
        stdin: {
          on: () => {},
          end: (stdin: string) => {
            const { code, out } = security(args, stdin);
            setImmediate(() => done(code === 0 ? null : { code }, out, ""));
          },
        },
      };
    },
  };
});

const ADAS = "11111111-1111-4111-8111-111111111111" as SessionId;
const BENS = "22222222-2222-4222-8222-222222222222" as SessionId;
const SLOTS: readonly Slot[] = ["tools", "recall", "capture"];

let root: string;
let server: FakeServer;
let owner: Map<string, string>;
const platform = Object.getOwnPropertyDescriptor(process, "platform");

beforeEach(async () => {
  Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
  // Each window started after the last sign-in in its folder.
  useHost({ ...CLAUDE_CODE, agentStarted: () => Date.now() + 1000 });
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-two-folders-")));
  for (const name of ["ada", "ben", "work", "home"]) mkdirSync(join(root, name), { mode: 0o700 });
  server = await fakeServer();
  owner = new Map();
  keychain.clear();
  locked.clear();
  folders = "";
  where = {};
});

afterEach(async () => {
  if (platform !== undefined) Object.defineProperty(process, "platform", platform);
  useHost(CLAUDE_CODE);
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

type Who = "ada" | "ben";
/** Before each folder's name, so one test can use new ones. */
let folders = "";
/** Where a folder is, once it isn't under its first name. */
let where: Partial<Record<Who, string>> = {};
const dirOf = (who: Who): string => where[who] ?? join(root, `${folders}${who}`);
const sessionOf = (who: Who): SessionId => (who === "ada" ? ADAS : BENS);
const envOf = (who: Who) => ({
  CLAUDE_PLUGIN_DATA: dirOf(who),
  CLAUDE_CODE_ENTRYPOINT: "cli",
  CLAUDE_CODE_SESSION_ATTENDED: "1",
  CLAUDE_PID: who === "ada" ? "100" : "200",
});
const local: typeof fetch = async (input, init) => {
  if (new URL(String(input)).hostname !== "127.0.0.1") {
    throw new Error("only localhost may be reached");
  }
  return fetch(input, init);
};

const partOf = (who: Who) => ({
  dataDir: dirOf(who),
  session: sessionOf(who),
  storeOf: (slot: Slot) => new GrantStore(dirOf(who), { slot }),
  env: envOf(who),
  origin: server.origin,
  open: browser(),
  fetch: local,
});

/** Runs `task` with `who` at the browser. */
async function as(who: Who, task: () => Promise<string>): Promise<string> {
  const before = server.issued.length;
  const said = await task();
  for (const { refreshToken } of server.issued.slice(before)) owner.set(refreshToken, who);
  return said;
}
const setup = (who: Who, words: readonly string[] = []) =>
  as(who, () => runSetupCommand(words, { ...partOf(who), startRefresh: () => {} }));
const controls = (who: Who, words: string, setupOffered = true, fetchFn = local) => {
  const part = partOf(who);
  const stores = { store: part.storeOf("capture"), recallStore: part.storeOf("recall") };
  return as(who, () =>
    runControls(words.split(" "), { ...part, ...stores, setupOffered, fetch: fetchFn }),
  );
};

/** Where an earlier version notes and keeps each use. It has no tools of its own. */
const OLDER = {
  capture: { note: OLDER_SIGNED_IN_FILE, account: "claude-code", scope: REQUESTED_SCOPE },
  recall: {
    note: OLDER_RECALL_SIGNED_IN_FILE,
    account: "claude-code-recall",
    scope: RECALL_REQUESTED_SCOPE,
  },
} as const;
type OlderSlot = keyof typeof OLDER;
const OLDER_SLOTS = ["capture", "recall"] as const;

/**
 * What `allow` does in an earlier version: a page only where no sign-in is kept, for any folder. The
 * recall one always writes its setting, and renews what is kept when that is due.
 */
async function olderAllow(who: Who, slot: OlderSlot = "capture"): Promise<void> {
  const dir = dirOf(who);
  if ((await sharedGrant(slot)) === undefined) {
    await as(who, async () => {
      const { scope } = OLDER[slot];
      const grant = await signIn({ origin: server.origin, open: browser(), fetch: local, scope });
      await sharedEntry(slot)?.write(JSON.stringify(grant));
      return "";
    });
    writeFileSync(join(dir, OLDER[slot].note), "");
  } else if (slot === "recall") await olderRenew(who, slot);
  if (slot === "recall") setRecall(dir, true);
  else {
    if (!readControls(dir).on) setCapture(dir, true);
    rmSync(join(dir, OFF_FILE), { force: true });
  }
}

/** Whose sign-in a window on an earlier version has, or undefined for none. */
async function olderUses(who: Who, slot: OlderSlot): Promise<string | undefined> {
  const { note, account } = OLDER[slot];
  const dir = dirOf(who);
  const on = slot === "recall" ? recallOn(dir) : readControls(dir).on;
  if (!on || !existsSync(join(dir, note))) return undefined;
  const kept = await systemBackend("darwin", {}, undefined, account)?.read();
  const grant = kept?.status === "kept" ? grantOf(kept.record) : undefined;
  return grant === undefined ? undefined : (owner.get(grant.refreshToken) ?? "nobody known");
}

const sharedEntry = (slot: OlderSlot) =>
  systemBackend("darwin", {}, undefined, OLDER[slot].account);
const sharedGrant = async (slot: OlderSlot) => {
  const kept = await sharedEntry(slot)?.read();
  return kept?.status === "kept" ? grantOf(kept.record) : undefined;
};

/** Signs out as an earlier version does. */
async function olderOff(who: Who, slot: OlderSlot): Promise<void> {
  const grant = await sharedGrant(slot);
  if (grant !== undefined) await revoke(local, grant);
  await sharedEntry(slot)?.remove();
  rmSync(join(dirOf(who), OLDER[slot].note), { force: true });
  if (slot === "recall") setRecall(dirOf(who), false);
  else setCapture(dirOf(who), false);
}

/** Renews the kept sign-in when it is due, as an earlier version does: the folder is noted then. */
async function olderRenew(who: Who, slot: OlderSlot): Promise<void> {
  const grant = await sharedGrant(slot);
  if (grant === undefined || grant.accessExpiresAt - Date.now() > 10 * 60_000) return;
  const renewed = await refresh(
    local,
    grant,
    Date.now(),
    slot === "capture" ? "capture" : "memory",
  );
  if (renewed.kind !== "refreshed") throw new Error(`not renewed: ${renewed.kind}`);
  owner.set(renewed.grant.refreshToken, owner.get(grant.refreshToken) ?? "nobody known");
  await sharedEntry(slot)?.write(JSON.stringify(renewed.grant));
  writeFileSync(join(dirOf(who), OLDER[slot].note), "");
}

/** An hour goes by for what an earlier version keeps, so its next use renews it. */
async function anHourPasses(): Promise<void> {
  for (const slot of OLDER_SLOTS) {
    const grant = await sharedGrant(slot);
    if (grant === undefined) continue;
    const { grantedAt, accessExpiresAt } = grant;
    const hour = 60 * 60_000;
    const older = {
      ...grant,
      grantedAt: grantedAt - hour,
      accessExpiresAt: accessExpiresAt - hour,
    };
    await sharedEntry(slot)?.write(JSON.stringify(older));
  }
}

/** Ben signs in with an earlier version, and Ada, asked by no page, is noted as signed in too. */
async function bothOnOlder(): Promise<void> {
  await olderAllow("ada");
  await olderOff("ben", "capture");
  await olderAllow("ben");
  await olderAllow("ben", "recall");
  await anHourPasses();
  await olderRenew("ada", "capture");
  await olderAllow("ada", "recall");
}

/** A message typed in such a window. */
async function olderType(who: Who): Promise<void> {
  if ((await olderUses(who, "capture")) === undefined) deleteSpool(dirOf(who));
}

/** Whose sign-in the folder uses for each thing. */
async function holders(who: Who): Promise<(string | undefined)[]> {
  return Promise.all(
    SLOTS.map(async (slot) => {
      const grant = await new GrantStore(dirOf(who), { slot }).read(Date.now());
      return grant === undefined ? undefined : (owner.get(grant.refreshToken) ?? "nobody known");
    }),
  );
}

let turns = 0;
function type(who: Who, text: string): void {
  turns += 1;
  const turn = `10000000-0000-4000-8000-${String(turns).padStart(12, "0")}` as PromptId;
  const from = { session: sessionOf(who), turn, cwd: join(root, "work"), subagent: false };
  const at = { env: envOf(who), home: join(root, "home"), now: Date.now() };
  handle({ kind: "prompt", ...from, text }, at);
}

/** Runs the folder's sender, and says whose sign-in each request had, with what it carried. */
async function send(who: Who): Promise<{ as: string | undefined; body: string }[]> {
  const sent: { as: string | undefined; body: string }[] = [];
  await runSender({
    dataDir: dirOf(who),
    origin: server.origin,
    store: new GrantStore(dirOf(who)),
    home: join(root, "home"),
    sleep: async () => {},
    random: () => 0.5,
    fetch: async (input, init) => {
      if (new URL(String(input)).pathname === "/capture") {
        const token = new Headers(init?.headers).get("authorization")?.slice("Bearer ".length);
        const pair = server.issued.find(({ accessToken }) => accessToken === token);
        sent.push({ as: owner.get(pair?.refreshToken ?? ""), body: String(init?.body) });
      }
      return local(input, init);
    },
  });
  return sent;
}

describe("two people, two data folders, one keychain", () => {
  it("keeps each one's own sign-in when both set up", async () => {
    await setup("ada");
    await setup("ben");
    expect([await holders("ada"), await holders("ben")]).toEqual([
      ["ada", "ada", "ada"],
      ["ben", "ben", "ben"],
    ]);
    type("ada", "Ada's turn about the harbour");
    type("ben", "Ben's turn about the orchard");
    const sent = [await send("ada"), await send("ben")];
    expect(sent.map((each) => each.map((one) => one.as))).toEqual([["ada"], ["ben"]]);
    expect(sent[0]?.[0]?.body).not.toContain("orchard");
    expect(sent[1]?.[0]?.body).not.toContain("harbour");
  });

  it.each(["status", "off"])("leaves the other's sign-in alone at %s", async (words) => {
    await setup("ada");
    await setup("ben");
    await controls("ada", words);
    if (words === "off") await setup("ada", ["off"]);
    expect(await holders("ben")).toEqual(["ben", "ben", "ben"]);
    expect([recallOn(dirOf("ben")), readControls(dirOf("ben")).on]).toEqual([true, true]);
    type("ben", "Ben's turn about the orchard");
    expect((await send("ben")).map((each) => each.as)).toEqual(["ben"]);
  });

  it("keeps Ada's sign-in from an earlier version her own when Ben sets up", async () => {
    await olderAllow("ada");
    expect(readControls(dirOf("ada")).on).toBe(true);
    await setup("ben");
    type("ada", "Ada's turn about the harbour");
    expect((await send("ada")).filter((each) => each.as !== "ada")).toEqual([]);
    expect(await holders("ada")).not.toContain("ben");
    expect(await holders("ben")).toEqual(["ben", "ben", "ben"]);
  });

  it("keeps setup's sign-ins in the folder's own entries alone", async () => {
    await olderAllow("ben");
    const bens = keychain.get("claude-code");
    await setup("ada");
    expect(keychain.size).toBe(4);
    expect(keychain.get("claude-code")).toBe(bens);
    for (const account of ["claude-code-recall", "claude-code-tools"]) {
      expect(keychain.has(account)).toBe(false);
    }
  });

  it("finds the folder's own sign-in by another name of the folder", async () => {
    await setup("ada");
    const link = join(root, "link");
    symlinkSync(dirOf("ada"), link);
    const grant = await new GrantStore(link).read(Date.now());
    expect(owner.get(grant?.refreshToken ?? "")).toBe("ada");
  });

  it("has one sign-in for each use: with two noted, the use ends", async () => {
    await olderAllow("ada");
    const adas = keychain.get("claude-code");
    await setup("ben");
    writeFileSync(join(dirOf("ben"), OLDER_SIGNED_IN_FILE), "");
    type("ben", "Ben's turn about the orchard");
    expect(await send("ben")).toEqual([]);
    expect(readControls(dirOf("ben")).on).toBe(false);
    expect(keychain.get("claude-code")).toBe(adas);
    expect(await holders("ben")).toEqual(["ben", "ben", undefined]);
  });
});

it.each(["off", "recall off"])(
  "`%s` run again once the keychain opens says the server didn't confirm it",
  async (words) => {
    await setup("ada");
    const down: typeof fetch = async () => new Response(null, { status: 503 });
    for (const account of keychain.keys()) locked.add(account);
    expect(await controls("ada", words, true, down)).toContain("Your keychain is locked");
    locked.clear();
    expect(await controls("ada", words, true, down)).toContain(UNCONFIRMED);
    expect(keychain.size).toBe(2);
  },
);

it("each off says it can't confirm while the entry file is damaged, with no note left too", async () => {
  await setup("ada");
  writeFileSync(join(dirOf("ada"), ENTRY_FILE), "");
  for (let time = 0; time < 2; time += 1) {
    expect((await setup("ada", ["off"])).split(UNCONFIRMED).length - 1).toBe(3);
  }
});

describe("an off that doesn't find the sign-in made here", () => {
  /** Changes what the keychain keeps of one of Ada's uses, as a late command of another program does. */
  const change = (slot: Slot, to: (kept: Grant) => Grant | undefined): void => {
    const { id } = JSON.parse(readFileSync(join(dirOf("ada"), ENTRY_FILE), "utf8"));
    const account = `claude-code${slot === "capture" ? "" : `-${slot}`}-${id}`;
    const kept = grantOf(Buffer.from(keychain.get(account) ?? "", "hex").toString("utf8"));
    if (kept === undefined) throw new Error("nothing is kept");
    const next = to(kept);
    if (next === undefined) keychain.delete(account);
    else keychain.set(account, Buffer.from(JSON.stringify(next), "utf8").toString("hex"));
  };
  const unconfirmed = async (): Promise<number> =>
    (await setup("ada", ["off"])).split(UNCONFIRMED).length - 1;

  it.each(SLOTS)("says it isn't confirmed, once: %s", async (slot) => {
    await setup("ada");
    change(slot, () => undefined);
    expect(await unconfirmed()).toBe(1);
    expect(await unconfirmed()).toBe(0);
  });

  it.each(SLOTS)("says so where another sign-in is kept in its place: %s", async (slot) => {
    await setup("ada");
    change(slot, (kept) => ({ ...kept, clientId: "another-client" }));
    expect(await unconfirmed()).toBe(1);
  });

  it.each(SLOTS)("says nothing of one past its 90 days: %s", async (slot) => {
    await setup("ada");
    change(slot, (kept) => ({ ...kept, grantedAt: kept.grantedAt - MAX_GRANT_AGE_MS - 1000 }));
    expect(await unconfirmed()).toBe(0);
  });
});

describe("a folder that is moved or copied", () => {
  it("keeps its sign-in when it is renamed, and off still ends it", async () => {
    await setup("ada");
    folders = "new-";
    renameSync(join(root, "ada"), dirOf("ada"));
    expect(await holders("ada")).toEqual(["ada", "ada", "ada"]);
    await setup("ada", ["off"]);
    expect(keychain.size).toBe(0);
    expect(server.revoked).toHaveLength(3);
  });

  it("keeps two folders apart when each is renamed to the other's name", async () => {
    await setup("ada");
    await setup("ben");
    renameSync(join(root, "ada"), join(root, "aside"));
    renameSync(join(root, "ben"), join(root, "ada"));
    renameSync(join(root, "aside"), join(root, "ben"));
    // Ben's sign-in is in the folder called ada now.
    expect([await holders("ada"), await holders("ben")]).toEqual([
      ["ben", "ben", "ben"],
      ["ada", "ada", "ada"],
    ]);
    await setup("ada", ["off"]);
    expect(await holders("ben")).toEqual(["ada", "ada", "ada"]);
  });

  it("leaves the sign-in of a folder moved aside alone, when someone sets up in its place", async () => {
    await setup("ada");
    renameSync(dirOf("ada"), join(root, "aside"));
    mkdirSync(dirOf("ada"), { mode: 0o700 });
    await as("ben", () => setup("ada"));
    folders = "back-";
    renameSync(join(root, "aside"), dirOf("ada"));
    expect(await holders("ada")).toEqual(["ada", "ada", "ada"]);
  });

  const ALL = ["ada", "ada", "ada"];
  const NONE = [undefined, undefined, undefined];
  const copyOver = (from: string, to: string): void => {
    rmSync(to, { recursive: true, force: true });
    cpSync(from, to, { recursive: true, preserveTimestamps: true });
  };
  /** An off, and what is left: in the keychain, and not ended at the server. */
  const offLeaves = async (who: Who) => {
    const said = await setup(who, ["off"]);
    const live = server.issued.filter(({ refreshToken }) => !server.revoked.includes(refreshToken));
    return { said, kept: keychain.size, live: live.length };
  };

  it.each([
    ["with a link left at its old name", "ada", "new-ada", "ada"],
    ["in case alone", "ada", "ADA", undefined],
    ["in the form of a letter alone", "ad\u00e1", "ada\u0301", undefined],
  ])("keeps its sign-in when it is renamed %s", async (_how, from, to, link) => {
    const [old, name] = [join(root, from), join(root, to)];
    if (from !== "ada") renameSync(join(root, "ada"), old);
    where.ada = old;
    await setup("ada");
    renameSync(old, name);
    where.ada = name;
    if (link !== undefined) symlinkSync(name, join(root, link));
    expect(await holders("ada")).toEqual(ALL);
    expect(await offLeaves("ada")).toMatchObject({ kept: 0, live: 0 });
  });

  it("keeps its sign-in when the folder above it is renamed in case alone", async () => {
    mkdirSync(join(root, "above", "ada"), { recursive: true, mode: 0o700 });
    where.ada = join(root, "above", "ada");
    await setup("ada");
    renameSync(join(root, "above"), join(root, "ABOVE"));
    where.ada = join(root, "ABOVE", "ada");
    expect(await holders("ada")).toEqual(ALL);
    expect(await offLeaves("ada")).toMatchObject({ kept: 0, live: 0 });
  });

  it.each(["renamed", "deleted", "replaced by the copy", "renamed, and copied to its old name"])(
    "gives a copy no sign-in once the first is %s, and the copy's off leaves the first's",
    async (what) => {
      await setup("ada");
      const [first, aside] = [dirOf("ada"), join(root, "aside")];
      copyOver(first, dirOf("ben"));
      if (what === "deleted") rmSync(first, { recursive: true });
      else renameSync(first, aside);
      if (what === "replaced by the copy") {
        renameSync(dirOf("ben"), first);
        where.ben = first;
      }
      if (what === "renamed, and copied to its old name") {
        copyOver(aside, first);
        where.ben = first;
      }
      where.ada = aside;

      expect(await holders("ben")).toEqual(NONE);
      type("ben", "Ben's turn");
      expect(await send("ben")).toEqual([]);
      expect(await offLeaves("ben")).toMatchObject({ kept: 3, live: 3 });
      await setup("ben");
      expect(await holders("ben")).toEqual(["ben", "ben", "ben"]);
      expect(keychain.size).toBe(6);
      if (what !== "deleted") expect(await holders("ada")).toEqual(ALL);
    },
  );

  it("has no sign-in once it is restored from a backup, and takes a new one", async () => {
    await setup("ada");
    copyOver(dirOf("ada"), join(root, "backup"));
    // Moved aside, not deleted: Linux would give its number to the new one, and this one plays a Mac.
    renameSync(dirOf("ada"), join(root, "aside"));
    copyOver(join(root, "backup"), dirOf("ada"));
    expect(await holders("ada")).toEqual(NONE);
    await setup("ada");
    expect(await holders("ada")).toEqual(ALL);
  });

  it.each(["damaged", "empty", "a folder", "a link that leads nowhere", "without its folder"])(
    "says an off isn't confirmed where the file that names its entries is %s",
    async (what) => {
      await setup("ada");
      const path = join(dirOf("ada"), ENTRY_FILE);
      const { id } = JSON.parse(readFileSync(path, "utf8"));
      rmSync(path);
      if (what === "damaged") writeFileSync(path, `{"id":"${id}`);
      if (what === "empty") writeFileSync(path, "");
      if (what === "a folder") mkdirSync(path);
      if (what === "a link that leads nowhere") symlinkSync(join(root, "nowhere"), path);
      if (what === "without its folder") writeFileSync(path, JSON.stringify({ id }));
      expect(await holders("ada")).toEqual(NONE);
      const { said, kept, live } = await offLeaves("ada");
      expect([kept, live, said.split(UNCONFIRMED).length - 1]).toEqual([3, 3, 3]);
      expect(said).not.toContain("deleted here");
    },
  );

  it.each(["damaged", "without the sign-in"])(
    "says setup that leaves a use off can't confirm it ended, with its entry %s",
    async (what) => {
      for (const slot of ["capture", "recall"] as const) {
        await setup("ada");
        const path = join(dirOf("ada"), ENTRY_FILE);
        const { id } = JSON.parse(readFileSync(path, "utf8"));
        if (what === "damaged") writeFileSync(path, "");
        else keychain.delete(`claude-code${slot === "capture" ? "" : `-${slot}`}-${id}`);
        server.leftOff = [slot];
        const said = await setup("ada");
        server.leftOff = [];
        expect([slot, said]).toEqual([slot, expect.stringContaining(`ended the last sign-in`)]);
      }
    },
  );

  it("gives a copy no sign-in, and leaves the first folder's alone", async () => {
    await setup("ada");
    rmSync(dirOf("ben"), { recursive: true });
    cpSync(dirOf("ada"), dirOf("ben"), { recursive: true });
    expect(await holders("ben")).toEqual([undefined, undefined, undefined]);
    await setup("ben");
    expect([await holders("ada"), await holders("ben")]).toEqual([
      ["ada", "ada", "ada"],
      ["ben", "ben", "ben"],
    ]);
  });
});

describe("after an update, a sign-in made with an earlier version", () => {
  const recallRefresh = (who: Who) => {
    const dataDir = dirOf(who);
    return refreshRecall({
      dataDir,
      store: new GrantStore(dataDir, { slot: "recall" }),
      fetch: local,
    });
  };
  const line = (who: Who): string | undefined => {
    const found = setupLine(dirOf(who), join(root, "no-plugin"));
    found?.done(true);
    return found?.line;
  };
  /** Types in both folders and sends, and says whose sign-in anything used. */
  const uses = async (): Promise<unknown[]> => {
    const seen: unknown[] = [];
    for (const who of ["ada", "ben"] as const) {
      type(who, `${who}'s turn`);
      seen.push(...(await send(who)), await recallRefresh(who), ...(await holders(who)));
    }
    return seen.filter((each) => each !== undefined && each !== "none");
  };

  it("is used in no folder, whoever made it and however late it was renewed", async () => {
    await bothOnOlder();
    expect(await olderUses("ada", "capture")).toBe("ben");
    expect(await olderUses("ada", "recall")).toBe("ben");
    const before = [...keychain];
    for (const slot of OLDER_SLOTS) {
      const store = new GrantStore(dirOf("ada"), { slot });
      expect([store.noted(), store.notedFor()]).toEqual([false, undefined]);
    }
    const requests = server.requests.length;
    expect(await uses()).toEqual([]);
    expect([...keychain]).toEqual(before);
    expect(server.requests).toHaveLength(requests);
  });

  it("is used in no folder after the settings were changed by hand", async () => {
    await bothOnOlder();
    writeFileSync(join(dirOf("ada"), CONFIG_FILE), '{"on":true,"deny":["/secret"]}');
    expect(await uses()).toEqual([]);
  });

  it("is asked for once more, with one line, and what was typed before goes to nobody", async () => {
    for (const slot of OLDER_SLOTS) await olderAllow("ada", slot);
    expect([line("ada"), line("ada")]).toEqual([signedOutText(), undefined]);
    type("ada", "Ada's turn about the harbour");
    expect(await send("ada")).toEqual([]);

    await setup("ada");
    expect(line("ada")).toBeUndefined();
    type("ada", "Ada's turn about the orchard");
    const sent = await send("ada");
    expect(sent.map((each) => each.as)).toEqual(["ada"]);
    expect(sent[0]?.body).not.toContain("harbour");
    expect(await holders("ada")).toEqual(["ada", "ada", "ada"]);
  });

  it.each(["allow", "recall allow"])("is no reason for `%s` to open no page", async (words) => {
    await bothOnOlder();
    const pages = server.issued.length;
    // As where setup isn't offered: one page, which gives recall and capture a sign-in each.
    await controls("ada", words, false);
    expect(server.issued).toHaveLength(pages + 2);
    expect(await holders("ada")).toContain("ada");
    expect(await holders("ada")).not.toContain("ben");
    expect(server.revoked).toHaveLength(1);
  });

  it.each([
    { words: "off", slot: "capture" },
    { words: "recall off", slot: "recall" },
  ] as const)("is ended by `$words` where it was made", async ({ words, slot }) => {
    await olderAllow("ada", slot);
    const grant = await sharedGrant(slot);
    expect(await controls("ada", words)).toContain("this machine is signed out");
    expect(server.revoked).toEqual([grant?.refreshToken]);
    expect(keychain.size).toBe(0);
    expect(line("ada")).not.toBe(signedOutText());
  });

  it.each([
    { words: "off", slot: "capture" },
    { words: "recall off", slot: "recall" },
  ] as const)("is said not to be confirmed ended by `$words` where it isn't", async (each) => {
    await olderAllow("ada", each.slot);
    const dataDir = dirOf("ada");
    const store = new GrantStore(dataDir, { slot: each.slot });
    const other = new GrantStore(dataDir, { slot: each.slot === "capture" ? "recall" : "capture" });
    const said = await runControls(each.words.split(" "), {
      ...partOf("ada"),
      store: each.slot === "capture" ? store : other,
      recallStore: each.slot === "capture" ? other : store,
      fetch: async () => new Response(null, { status: 503 }),
    });
    expect(said).toContain("couldn't confirm the sign-in ended");
    expect(keychain.size).toBe(0);
  });

  it("is ended by an off after a new sign-in here, once", async () => {
    await olderAllow("ada");
    const adas = await sharedGrant("capture");
    await setup("ada");
    expect(server.revoked).toEqual([]);
    await setup("ada", ["off"]);
    expect(server.revoked).toContain(adas?.refreshToken);
    expect(keychain.size).toBe(0);

    await olderAllow("ben");
    await setup("ada", ["off"]);
    expect(await olderUses("ben", "capture")).toBe("ben");
  });

  it("is left alone by an off in a folder it wasn't made in", async () => {
    for (const slot of OLDER_SLOTS) await olderAllow("ben", slot);
    await controls("ada", "off");
    await controls("ada", "recall off");
    await setup("ada");
    await setup("ada", ["off"]);
    expect(await olderUses("ben", "capture")).toBe("ben");
    expect(await olderUses("ben", "recall")).toBe("ben");
    for (const slot of OLDER_SLOTS) {
      expect(server.revoked).not.toContain((await sharedGrant(slot))?.refreshToken);
    }
  });

  it("is confirmed ended where there is no keychain, though its note names nobody", async () => {
    const dataDir = dirOf("ada");
    const grant = await signIn({
      origin: server.origin,
      open: browser(),
      fetch: local,
      scope: REQUESTED_SCOPE,
    });
    writeFileSync(join(dataDir, GRANT_FILE), JSON.stringify(grant), { mode: 0o600 });
    writeFileSync(join(dataDir, OLDER_SIGNED_IN_FILE), "");
    setCapture(dataDir, true);
    const store = new GrantStore(dataDir, { system: undefined });
    expect(store.notedFor()).toBe("");
    const { confirmed } = await disconnectCapture(dataDir, {
      store,
      fetch: local,
      sleep: async () => {},
    });
    expect(confirmed).toBe(true);
    expect(server.revoked).toContain(grant.refreshToken);
    expect(existsSync(join(dataDir, GRANT_FILE))).toBe(false);
  });

  it("goes on where there is no keychain, as it is in the folder's own file", async () => {
    const dataDir = dirOf("ada");
    const grant = await signIn({
      origin: server.origin,
      open: browser(),
      fetch: local,
      scope: REQUESTED_SCOPE,
    });
    writeFileSync(join(dataDir, GRANT_FILE), JSON.stringify(grant), { mode: 0o600 });
    writeFileSync(join(dataDir, OLDER_SIGNED_IN_FILE), "");
    setCapture(dataDir, true);
    const store = new GrantStore(dataDir, { system: undefined });
    expect([signedIn(dataDir), store.noted(), store.notedFor()]).toEqual([true, true, ""]);
    expect((await store.read(Date.now()))?.refreshToken).toBe(grant.refreshToken);
    await store.remove();
    expect([signedIn(dataDir), existsSync(join(dataDir, GRANT_FILE))]).toEqual([false, false]);
  });
});

// Setup taken back: no session names it, and the sign-in stays as it is here.
describe("where setup is offered to nobody", () => {
  beforeEach(async () => {
    for (const slot of OLDER_SLOTS) await olderAllow("ben", slot);
    await anHourPasses();
  });
  afterEach(async () => {
    for (const slot of OLDER_SLOTS) expect(await olderUses("ben", slot)).toBe("ben");
  });

  it("`allow` signs in to the folder's own, one page for each use", async () => {
    const issued = server.issued.length;
    await controls("ada", "allow", false);
    await controls("ada", "recall allow", false);
    expect(server.issued).toHaveLength(issued + 2);
    expect(await holders("ada")).toEqual([undefined, "ada", "ada"]);
  });

  it("a folder that was set up keeps its sign-in, and `allow` makes a new one after an off", async () => {
    await setup("ada");
    type("ada", "Ada's turn");
    expect((await send("ada")).map((each) => each.as)).toEqual(["ada"]);
    await setup("ada", ["off"]);
    expect(await holders("ada")).toEqual([undefined, undefined, undefined]);
    await controls("ada", "allow", false);
    expect(await holders("ada")).toEqual(["ada", "ada", "ada"]);
  });
});

describe("a window on each version", () => {
  it("leaves the earlier one signed out once someone sets up in its folder", async () => {
    await olderAllow("ada");
    await olderAllow("ada", "recall");
    await setup("ben");
    const uses = [await olderUses("ben", "capture"), await olderUses("ben", "recall")];
    expect(uses).toEqual([undefined, undefined]);
    await setup("ada");
    expect(await olderUses("ada", "capture")).toBeUndefined();
    // And what is typed in it leaves the new sign-in on.
    await olderType("ada");
    expect([readControls(dirOf("ada")).on, recallOn(dirOf("ada"))]).toEqual([true, true]);
    expect(await holders("ada")).toEqual(["ada", "ada", "ada"]);
  });

  type Mixed = "setup" | "allow" | "off" | "send" | "an earlier renewal";
  const ACTS: readonly Mixed[] = ["setup", "allow", "off", "send", "an earlier renewal"];
  const run = async (who: Who, act: Mixed): Promise<(string | undefined)[]> => {
    switch (act) {
      case "setup":
        await setup(who);
        return [];
      case "send":
        type(who, `${who}'s turn`);
        return (await send(who)).map((each) => each.as);
      case "an earlier renewal":
        await olderType(who);
        await anHourPasses();
        for (const slot of OLDER_SLOTS) {
          if ((await olderUses(who, slot)) !== undefined) await olderRenew(who, slot);
        }
        return [];
      default:
        await controls(who, act, false);
        await controls(who, `recall ${act}`, false);
        return [];
    }
  };

  it.each([
    { start: "Ada alone", both: false },
    { start: "both, on Ben's", both: true },
  ])(
    "keeps each folder's sign-in its own, in every order of two steps: $start",
    {
      timeout: 60_000,
    },
    async ({ both }) => {
      const steps = (["ada", "ben"] as const).flatMap((who) =>
        ACTS.map((act): readonly [Who, Mixed] => [who, act]),
      );
      const all = steps.flatMap((one) => steps.map((two) => [one, two]));
      const crossed: string[] = [];
      let used = 0;
      for (const [at, order] of all.entries()) {
        keychain.clear();
        folders = `${at}-`;
        for (const who of ["ada", "ben"] as const) mkdirSync(dirOf(who), { mode: 0o700 });
        if (both) await bothOnOlder();
        else for (const slot of OLDER_SLOTS) await olderAllow("ada", slot);
        for (const [who, act] of order) {
          const seen = (await run(who, act)).map((as) => [who, as]);
          for (const one of ["ada", "ben"] as const) {
            for (const held of await holders(one)) seen.push([one, held]);
            // An earlier version's own use of what both share isn't this one's to change.
            if (both) continue;
            for (const slot of OLDER_SLOTS) seen.push([one, await olderUses(one, slot)]);
          }
          used += seen.filter(([one, as]) => one === as).length;
          if (seen.some(([one, as]) => as !== undefined && as !== one)) {
            crossed.push(order.map((step) => step.join(" ")).join(", "));
          }
        }
      }
      expect(all).toHaveLength(100);
      expect(crossed).toEqual([]);
      expect(used).toBeGreaterThan(100);
    },
  );
});

type Act = "allow" | "off" | "send";
type Step = readonly [Who, Act];

/** Every order of up to four steps that starts with Ada's `allow` and ends as someone types. */
function orders(): Step[][] {
  const steps = (["ada", "ben"] as const).flatMap((who) =>
    (["allow", "off", "send"] as const).map((act): Step => [who, act]),
  );
  const between: Step[][] = [[]];
  for (const one of steps) between.push([one]);
  for (const one of steps) for (const two of steps) between.push([one, two]);
  return between.flatMap((some) =>
    (["ada", "ben"] as const).map((who): Step[] => [["ada", "allow"], ...some, [who, "send"]]),
  );
}

describe.each([
  ["where `allow` signs in for everything", true],
  ["where each use signs in on its own", false],
] as const)("every order of allow, off and a message, %s", (_name, offered) => {
  it("keeps each folder's sign-in its own", { timeout: 60_000 }, async () => {
    const all = orders();
    expect(all).toHaveLength(86);
    const crossed: string[] = [];
    let own = 0;
    for (const [at, steps] of all.entries()) {
      keychain.clear();
      folders = `${at}-`;
      for (const who of ["ada", "ben"] as const) mkdirSync(dirOf(who), { mode: 0o700 });
      for (const [who, act] of steps) {
        if (act === "send") {
          type(who, `${who}'s turn`);
          const sent = await send(who);
          const held = await holders(who);
          own += sent.filter((each) => each.as === who).length;
          if ([...sent.map((each) => each.as), ...held].some((each) => (each ?? who) !== who)) {
            crossed.push(steps.map((step) => step.join(" ")).join(", "));
          }
          continue;
        }
        await controls(who, act, offered);
        await controls(who, `recall ${act}`, offered);
      }
    }
    expect(crossed).toEqual([]);
    expect(own).toBeGreaterThan(50);
  });
});
