// An off is never worse than the released one, which writes nothing before it ends a sign-in: each
// way an off can fail, and what is left. The released hooks use a sign-in that is noted, and read no
// record of the off, so the note is what closes them.

import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handle } from "../src/capture.ts";
import { runCommand } from "../src/command.ts";
import { endKept } from "../src/grant-locks.ts";
import type { PromptId, SessionId } from "../src/payload.ts";
import { OLDER_SIGNED_IN_FILE, SIGNED_IN_FILE, signedIn } from "../src/policy.ts";
import { markRefused, recallOn, setRecall } from "../src/recall.ts";
import { runRecallCommand } from "../src/recall-command.ts";
import { refreshRecall } from "../src/refresh.ts";
import { renew, runSender, takeLock } from "../src/sender.ts";
import { SINCE_FILE } from "../src/signed-in-since.ts";
import {
  type Backend,
  GRANT_FILE,
  GrantReplacedError,
  GrantStore,
  OLDER_RECALL_SIGNED_IN_FILE,
  RECALL_SIGNED_IN_FILE,
} from "../src/token-store.ts";
import { renewTools } from "../src/tools.ts";
import { browser, type FakeServer, fakeServer } from "./fake-server.ts";
import { exampleGrant } from "./recall-fixtures.ts";

// Nothing can be written: a full disk, or a folder with no write permission. Removing still works.
const disk = vi.hoisted(() => ({ full: false }));
vi.mock("node:fs", async (load) => {
  const real = await load<typeof import("node:fs")>();
  const refuse = () => {
    if (disk.full) throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
  };
  return {
    ...real,
    openSync: ((path, flags, mode) => {
      if (flags !== undefined && flags !== "r" && typeof flags === "string") refuse();
      return real.openSync(path, flags, mode);
    }) as typeof real.openSync,
    writeFileSync: ((...args: Parameters<typeof real.writeFileSync>) => {
      refuse();
      return real.writeFileSync(...args);
    }) as typeof real.writeFileSync,
  };
});

let dataDir: string;
let server: FakeServer;
let record: string | undefined;
let stuck: "locked" | "timing out" | undefined;
/** Run once at the next keychain read, or write. */
let atRead: (() => Promise<void>) | undefined;
let atWrite: (() => Promise<void>) | undefined;
let atRemove: (() => Promise<void>) | undefined;

beforeEach(async () => {
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), "off-failures-")));
  server = await fakeServer();
  record = undefined;
  stuck = undefined;
  atRead = undefined;
  atWrite = undefined;
  atRemove = undefined;
});
/** Moves on only as the code sleeps, and far each time, so a wait for a lock is a few polls. */
const clock = (pace = 20) => {
  let ahead = 0;
  return {
    now: () => Date.now() + ahead,
    sleep: async (ms: number) => {
      ahead += ms * pace;
    },
  };
};
afterEach(async () => {
  disk.full = false;
  await server.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const system: Backend = {
  kind: "keychain",
  read: async () => {
    const run = atRead;
    atRead = undefined;
    await run?.();
    if (stuck === "locked") return { status: "unreadable" };
    return record === undefined ? { status: "missing" } : { status: "kept", record };
  },
  write: async (next) => {
    const run = atWrite;
    atWrite = undefined;
    await run?.();
    record = next;
    return true;
  },
  remove: async () => {
    const run = atRemove;
    atRemove = undefined;
    await run?.();
    if (stuck === undefined) record = undefined;
  },
};

const rows = [
  // what fails, how, and what is true after: ended at the server, deleted here, the off throws
  { fails: "nothing", ended: true, deleted: true, throws: false, noted: false },
  // Setup never ran here, so these stop an off no more than they stop the released one.
  { fails: "another holds the lock", ended: true, deleted: true, throws: false, noted: false },
  { fails: "the lock is lost", ended: true, deleted: true, throws: false, noted: false },
  { fails: "the keychain is locked", ended: false, deleted: false, throws: false, noted: false },
  { fails: "the delete times out", ended: true, deleted: false, throws: false, noted: false },
  { fails: "nothing can be written", ended: true, deleted: true, throws: true, noted: false },
  // Nothing can be removed from it either, on the released version too: the note opens nothing,
  // with no grant kept.
  { fails: "the folder can't be written", ended: true, deleted: true, throws: true, noted: true },
  { fails: "the record can't be written", ended: true, deleted: true, throws: true, noted: false },
  { fails: "the server doesn't answer", ended: false, deleted: true, throws: false, noted: false },
] as const;
const uses = [
  { use: "capture", note: "sign-in" },
  { use: "recall", note: "recall-sign-in" },
] as const;

const lockOf = { capture: "send.lock", recall: "recall.lock" } as const;

/** Leaves the use's lock stale and lets another take and release it, so its holder has lost it. */
function lose(use: keyof typeof lockOf): void {
  const old = new Date(Date.now() - 3_600_000);
  utimesSync(join(dataDir, lockOf[use]), old, old);
  takeLock(dataDir, Date.now(), lockOf[use])?.release();
}

/** One use's commands, with what a test reads of them. */
function commands(
  use: keyof typeof lockOf,
  silent = () => false,
  onRevoke: () => Promise<void> = async () => {},
) {
  let pages = 0;
  let revoked = false;
  const open = browser();
  const context = {
    dataDir,
    session: undefined,
    store: new GrantStore(dataDir, { slot: use, system }),
    origin: server.origin,
    open: async (url: URL) => {
      pages += 1;
      await open(url);
    },
    fetch: (async (input, init) => {
      const url = new URL(String(input));
      if (url.hostname !== "127.0.0.1") throw new Error("only localhost may be reached");
      if (url.pathname.endsWith("/revoke")) {
        if (silent()) throw new Error("no answer");
        if (!revoked) {
          revoked = true;
          await onRevoke();
        }
      }
      return fetch(input, init);
    }) as typeof fetch,
    startRefresh: () => {},
    ...clock(),
  };
  return {
    context,
    pages: () => pages,
    say: (word: string) =>
      use === "capture" ? runCommand([word], context) : runRecallCommand([word], context),
  };
}

it.each(rows.flatMap((row) => uses.map((each) => ({ ...row, ...each }))))(
  "a $use off where $fails",
  async ({ fails, ended, deleted, throws, noted, use, note }) => {
    let silent = false;
    const { say, pages } = commands(use, () => silent);
    await say("allow");
    const { refreshToken } = JSON.parse(record ?? "{}");
    if (fails === "the keychain is locked") stuck = "locked";
    if (fails === "the delete times out") stuck = "timing out";
    if (fails === "nothing can be written") disk.full = true;
    if (fails === "the folder can't be written") chmodSync(dataDir, 0o500);
    // A folder in the record's place: writing it fails, and nothing else does.
    if (fails === "the record can't be written")
      mkdirSync(join(dataDir, `${use}-ended`, "x"), { recursive: true });
    silent = fails === "the server doesn't answer";
    const busy = fails === "another holds the lock";
    const locks = busy
      ? [lockOf[use], "tools.lock"].map((name) => takeLock(dataDir, Date.now() + 3_600_000, name))
      : [];
    if (fails === "the lock is lost") atRead = async () => lose(use);

    const threw = await say("off").then(
      () => false,
      () => true,
    );
    expect({
      ended: server.revoked.includes(refreshToken),
      deleted: record === undefined,
      noted: existsSync(join(dataDir, note)),
      throws: threw,
    }).toEqual({ ended, deleted, noted, throws });

    // Whoever comes next is asked: what an off left is never taken for theirs.
    stuck = undefined;
    disk.full = false;
    chmodSync(dataDir, 0o700);
    silent = false;
    for (const lock of locks) lock?.release();
    rmSync(join(dataDir, `${use}-ended`, "x"), { recursive: true, force: true });
    await say("allow");
    expect(pages()).toBe(2);
  },
);

it.each(uses)(
  "leaves a $use sign-in be: setup's mark unreadable, the lock held",
  async ({ use }) => {
    const { say } = commands(use);
    await say("allow");
    mkdirSync(join(dataDir, SINCE_FILE));
    for (const name of [lockOf[use], "tools.lock"]) takeLock(dataDir, Date.now() + 3_600_000, name);
    expect(await say("off")).toContain("again in a minute");
    expect([record === undefined, server.revoked]).toEqual([false, []]);
  },
);

// Ada's off stalls past its lock, and Ben signs in by `allow` before it goes on.
const stalls = uses.flatMap((each) => ["read", "revoke"].map((at) => ({ ...each, at })));
it.each(stalls)(
  "leaves Ben's $use sign-in alone where Ada's off stalls at its $at",
  async ({ use, note, at }) => {
    let bens = "";
    const ben = async () => {
      lose(use);
      await commands(use).say("allow");
      bens = record ?? "";
    };
    let armed = false;
    const ada = commands(use, undefined, async () => {
      if (armed && at === "revoke") await ben();
    });
    await ada.say("allow");
    const adas: string = JSON.parse(record ?? "{}").refreshToken;
    armed = true;
    if (at === "read") atRead = ben;
    const said = await ada.say("off");
    expect(said).toContain("Someone signed in here while this ran");
    expect(record).toBe(bens);
    expect(server.revoked).not.toContain(JSON.parse(bens).refreshToken);
    expect(existsSync(join(dataDir, note))).toBe(true);
    // Ada's is ended where the off had read it before Ben's took its place.
    if (at === "revoke") expect(server.revoked).toContain(adas);
  },
);

it.each(uses)(
  "leaves a $use sign-in to setup where setup marks it as the off runs",
  async ({ use }) => {
    const ada = commands(use, undefined, async () => {
      const { clientId } = JSON.parse(record ?? "{}");
      const mark = { id: "m", at: 1, client: clientId, sessions: [] };
      writeFileSync(join(dataDir, SINCE_FILE), JSON.stringify(mark));
    });
    await ada.say("allow");
    expect(await ada.say("off")).toContain("Metaphor was set up in another session meanwhile.");
    expect(record).toBeDefined();
  },
);

it("deletes what a capture renewal keeps after an off that couldn't wait for it", async () => {
  const { say, context } = commands("capture");
  await say("allow");
  const { fetch: fetchFn, store, origin } = context;
  const grant = JSON.parse(record ?? "{}");
  let off = "";
  atWrite = async () => {
    off = await say("off");
  };
  // Its lock is held all along, as far as it knows: only the off's record tells it.
  const later = Date.now() + 3_590_000;
  await renew(fetchFn, store, grant, later, origin, dataDir, { held: () => true });
  expect(off).toContain("this machine is signed out");
  expect([record, existsSync(join(dataDir, "sign-in"))]).toEqual([undefined, false]);
  // The renewal's own new token is ended with the one the off found.
  expect(server.revoked).toHaveLength(2);
});

it.each(uses)(
  "ends a $use sign-in where setup has run and nothing can be written",
  async ({ use }) => {
    const { say } = commands(use);
    await say("allow");
    const { clientId, refreshToken } = JSON.parse(record ?? "{}");
    const mark = { id: "m", at: 1, client: clientId, sessions: [] };
    writeFileSync(join(dataDir, SINCE_FILE), JSON.stringify(mark));
    disk.full = true;
    await expect(say("off")).rejects.toThrow("ENOSPC");
    expect([record, server.revoked.includes(refreshToken)]).toEqual([undefined, true]);
  },
);

/** A mark as setup leaves it. */
const marked = (client: string) =>
  writeFileSync(
    join(dataDir, SINCE_FILE),
    JSON.stringify({ id: "m", at: 1, client, sessions: [] }),
  );

it.each(uses)("ends nothing kept once setup has marked: $use, during the read", async ({ use }) => {
  const { say } = commands(use);
  await say("allow");
  atRead = async () => marked(JSON.parse(record ?? "{}").clientId);
  expect(await say("off")).toContain("Metaphor was set up in another session meanwhile.");
  expect([record === undefined, server.revoked]).toEqual([false, []]);
});

it("leaves a use unmarked when another person's setup marked before the off ends it", async () => {
  const store = new GrantStore(dataDir, { slot: "tools", system });
  marked("theirs");
  await endKept(dataDir, store, "tools.lock", "the mark as the off began", clock());
  expect(store.ended()).toBe(false);
});

it("gives no token and renews nothing from a tools sign-in that was turned off", async () => {
  const { say } = commands("capture");
  await say("allow");
  const store = new GrantStore(dataDir, { slot: "tools", system });
  record = JSON.stringify({ ...JSON.parse(record ?? "{}"), accessExpiresAt: Date.now() });
  store.markEnded();
  const asked = vi.fn<typeof fetch>();
  expect(await renewTools({ dataDir, store, fetch: asked })).toBe("none");
  expect(asked).not.toHaveBeenCalled();
});

describe("a late write of a grant, the lock lost", () => {
  const lost = () => false;
  const grant = () => ({ ...JSON.parse(record ?? "{}"), refreshToken: "renewed" });
  /** A store signed in by `allow`, whose note is then as `left`. */
  const signedIn = async (left: (note: string) => void) => {
    const { say, context } = commands("capture");
    await say("allow");
    left(join(dataDir, "sign-in"));
    return context.store;
  };

  it("keeps one person's, noted by another run of theirs after an empty note", async () => {
    let client = "";
    const store = await signedIn((note) => {
      client = readFileSync(note, "utf8");
    });
    await store.write(grant(), lost, { noted: "", ended: false });
    // The renewal names nothing: the other run's note stands.
    expect([JSON.parse(record ?? "{}").refreshToken, store.notedFor()]).toEqual([
      "renewed",
      client,
    ]);
  });

  it("is not kept where the note it was renewed under is gone", async () => {
    let client = "";
    const store = await signedIn((note) => {
      client = readFileSync(note, "utf8");
      rmSync(note);
    });
    const written = store.write(grant(), lost, { noted: client, ended: false });
    await expect(written).rejects.toBeInstanceOf(GrantReplacedError);
    expect(JSON.parse(record ?? "{}").refreshToken).not.toBe("renewed");
  });

  it("turns nothing off for a sign-in that isn't there", async () => {
    const note = join(dataDir, "recall-sign-in");
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(note, "mine");
    setRecall(dataDir, true);
    const store = new GrantStore(dataDir, {
      slot: "recall",
      system: {
        ...system,
        // Another signs in as this writes, and by the look back theirs is gone too.
        write: async () => {
          writeFileSync(note, "theirs");
          return true;
        },
        read: async () => ({ status: "missing" }),
      },
    });
    const late = exampleGrant({ clientId: "mine" });
    const written = store.write(late, lost, { noted: "mine", ended: false });
    await expect(written).rejects.toMatchObject({ overwrote: false });
    expect([recallOn(dataDir), store.notedFor()]).toEqual([true, "theirs"]);
  });
});

it("reads a note that can't be read as one that names nobody, not as none", () => {
  mkdirSync(join(dataDir, "sign-in"));
  expect(new GrantStore(dataDir).notedFor()).toBe("");
});

/** A turn of Ada's typed and sent here, which a capture off takes back before it ends the sign-in. */
const sent = async ({ context }: ReturnType<typeof commands>) => {
  const env = {
    CLAUDE_PLUGIN_DATA: dataDir,
    CLAUDE_CODE_ENTRYPOINT: "cli",
    CLAUDE_CODE_SESSION_ATTENDED: "1",
  };
  handle(
    {
      kind: "prompt",
      session: "11111111-1111-4111-8111-111111111111" as SessionId,
      turn: "10000000-0000-4000-8000-000000000001" as PromptId,
      cwd: dataDir,
      subagent: false,
      text: "sent",
    },
    { env, home: join(dataDir, "home"), now: Date.now() },
  );
  const { store, origin, fetch: fetchFn } = context;
  expect(await runSender({ dataDir, store, origin, fetch: fetchFn, home: dataDir })).toBe("sent");
};
const due = () => {
  record = JSON.stringify({ ...JSON.parse(record ?? "{}"), accessExpiresAt: Date.now() });
};

it.each([false, true])(
  "leaves Ben's sign-in alone, made as Ada's off takes her turns back: her lock held %s",
  async (held) => {
    const ada = commands("capture");
    await ada.say("allow");
    await sent(ada);
    let bens = "";
    // Another run has the lock as the off begins, or the off stalls past its own: both let Ben in.
    const other = held ? takeLock(dataDir, Date.now(), lockOf.capture) : undefined;
    // In step with the wait, so the lock the other run holds isn't found stale and taken over.
    let ahead = 0;
    ada.context.now = () => Date.now() + ahead;
    ada.context.sleep = async (ms: number) => {
      ahead += ms;
    };
    atRead = async () => {
      if (held) other?.release();
      else lose("capture");
      expect(await commands("capture").say("allow")).toContain("Signed in");
      bens = record ?? "";
    };
    const said = await ada.say("off");
    expect(said).toContain("Someone signed in here while this ran");
    expect(record).toBe(bens);
    expect(server.revoked).not.toContain(JSON.parse(bens).refreshToken);
    expect(existsSync(join(dataDir, "sign-in"))).toBe(true);
  },
);

/** Leaves an earlier version's note alone here. */
const leaveOlderNote = (use: "capture" | "recall"): void => {
  rmSync(join(dataDir, use === "capture" ? SIGNED_IN_FILE : RECALL_SIGNED_IN_FILE), {
    force: true,
  });
  const older = use === "capture" ? OLDER_SIGNED_IN_FILE : OLDER_RECALL_SIGNED_IN_FILE;
  writeFileSync(join(dataDir, older), "");
};

it("ends the sign-in an off renews, under an earlier version's note", async () => {
  const ada = commands("capture");
  const { say } = ada;
  await say("allow");
  await sent(ada);
  leaveOlderNote("capture");
  due();
  const said = await say("off");
  expect(said).toContain("this machine is signed out");
  expect([record, signedIn(dataDir)]).toEqual([undefined, false]);
});

it("takes an empty note for no new sign-in", async () => {
  const ada = commands("capture");
  const { say } = ada;
  await say("allow");
  await sent(ada);
  const adas: string = JSON.parse(record ?? "{}").refreshToken;
  stuck = "timing out";
  atRead = async () => leaveOlderNote("capture");
  expect(await say("off")).not.toContain("Someone signed in");
  expect([server.revoked.includes(adas), signedIn(dataDir)]).toEqual([true, false]);
});

it.each(uses)("renews and keeps a $use sign-in made since an off", async ({ use }) => {
  const { say, context } = commands(use);
  await say("allow");
  const { fetch: fetchFn, store, origin } = context;
  store.markEnded();
  leaveOlderNote(use);
  const before = record;
  if (use === "capture") {
    due();
    const grant = JSON.parse(record ?? "{}");
    await renew(fetchFn, store, grant, Date.now(), origin, dataDir, { held: () => true });
  } else {
    markRefused(dataDir, JSON.parse(record ?? "{}").accessToken);
    expect(await refreshRecall({ dataDir, store, fetch: fetchFn })).toBe("refreshed");
  }
  expect(record).toBeDefined();
  expect(record).not.toBe(before);
  expect(server.revoked).toEqual([]);
});

it.each(uses)(
  "touches nothing kept where setup has run and the $use lock is lost",
  async ({ use }) => {
    const { say } = commands(use);
    await say("allow");
    marked(JSON.parse(record ?? "{}").clientId);
    atRead = async () => lose(use);
    expect(await say("off")).toContain("again in a minute");
    expect([record === undefined, server.revoked]).toEqual([false, []]);
  },
);

it("deletes no grant file once setup has run and the lock is lost inside the delete", async () => {
  const { say } = commands("capture");
  await say("allow");
  marked(JSON.parse(record ?? "{}").clientId);
  writeFileSync(join(dataDir, GRANT_FILE), record ?? "", { mode: 0o600 });
  atRemove = async () => lose("capture");
  expect(await say("off")).toContain("again in a minute");
  expect(existsSync(join(dataDir, GRANT_FILE))).toBe(true);
});

it("keeps nothing of a tools renewal that a tools off overtook", async () => {
  // Signed in with the scope the tools renew under.
  const { say } = commands("recall");
  await say("allow");
  const store = new GrantStore(dataDir, { slot: "tools", system });
  due();
  atWrite = async () => {
    // Waits for the renewal's lock in real time, then goes on without it, as setup never ran.
    let ahead = 0;
    await endKept(dataDir, store, "tools.lock", undefined, {
      now: () => Date.now() + ahead,
      sleep: async (ms) => {
        ahead += ms;
      },
    });
  };
  await renewTools({ dataDir, store });
  expect(record).toBeUndefined();
  // The renewal's own new token is ended with the one the off found.
  expect(server.revoked).toHaveLength(2);
});

// Something else stands where the data folder was: no lock can even be looked for.
it.each(uses)("ends a $use sign-in where the data folder can't be made", async ({ use }) => {
  const { say } = commands(use);
  await say("allow");
  const { refreshToken } = JSON.parse(record ?? "{}");
  rmSync(dataDir, { recursive: true, force: true });
  writeFileSync(dataDir, "");
  await expect(say("off")).rejects.toThrow();
  expect([record, server.revoked.includes(refreshToken)]).toEqual([undefined, true]);
});
