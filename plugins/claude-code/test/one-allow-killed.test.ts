// Two people on one machine (src/one-allow.ts, src/signed-in-since.ts). Ada is signed in, and Ben
// runs setup. Wherever setup's process dies, the grants left are Ada's, Ben's or none, never some of
// each, and what waits to be sent goes to no one but who typed it. And a session Ada left open
// neither captures nor recalls under Ben's sign-in.

import { execFile } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handle, setCapture } from "../src/capture.ts";
import { runCommand } from "../src/command.ts";
import { CLAUDE_CODE, type Host, useHost } from "../src/host.ts";
import { keepAll } from "../src/one-allow.ts";
import type { PromptId, SessionId } from "../src/payload.ts";
import { readControls } from "../src/policy.ts";
import { ask, recallAllowed, setRecall } from "../src/recall.ts";
import { runRecallCommand } from "../src/recall-command.ts";
import { runSender } from "../src/sender.ts";
import { mayUseSignIn, noteNewSession, SINCE_FILE } from "../src/signed-in-since.ts";
import { spooled } from "../src/spool.ts";
import { type Grant, GrantStore, type Slot } from "../src/token-store.ts";
import { capture403 } from "./fake-server.ts";
import type { Job } from "./grant-writer.ts";
import { j } from "./recall-fixtures.ts";

const WRITER = fileURLToPath(new URL("./grant-writer.ts", import.meta.url));
const run = promisify(execFile);
const SLOTS: readonly Slot[] = ["tools", "recall", "capture"];
const ORIGIN = "https://mcp.example";
const ADAS = "11111111-1111-4111-8111-111111111111" as SessionId;
const BENS = "22222222-2222-4222-8222-222222222222" as SessionId;
const HOUR = 60 * 60 * 1000;
/** When Ada's Claude Code started, and the one Ben runs setup in. */
const PROCESSES: Readonly<Record<string, number>> = {
  "100": Date.now() - 2 * HOUR,
  "200": Date.now() - HOUR,
};

let root: string;
let dataDir: string;
/** Where the processes keep the plugin's compiled code, so each starts in less than half the time. */
let compiled: string;
/** The steps being tried, which go on after a test that ran out of time. */
let walk: Promise<unknown> = Promise.resolve();
let over = false;

beforeAll(() => {
  compiled = mkdtempSync(join(tmpdir(), "plugin-compiled-"));
});
afterAll(() => {
  rmSync(compiled, { recursive: true, force: true });
});

const HOST: Host = {
  ...CLAUDE_CODE,
  agentStarted: (env) => PROCESSES[env.CLAUDE_PID ?? ""],
};

beforeEach(() => {
  over = false;
  useHost(HOST);
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-killed-")));
  dataDir = join(root, "data");
  mkdirSync(dataDir, { mode: 0o700 });
  // The sender checks a turn's folder again, and holds one it can't find.
  mkdirSync(join(root, "work"));
  mkdirSync(join(root, "home"));
});

afterEach(async () => {
  // No process may still be writing in the folder as it is deleted.
  over = true;
  await walk;
  useHost(CLAUDE_CODE);
  rmSync(root, { recursive: true, force: true });
});

const grant = (person: string, slot: Slot): Grant => ({
  origin: ORIGIN,
  clientId: `client-${person}`,
  tokenEndpoint: `${ORIGIN}/auth/oauth2/token`,
  revocationEndpoint: `${ORIGIN}/auth/oauth2/revoke`,
  refreshToken: j("mtph", "_rt_", `${person}-${slot}`),
  accessToken: j("mtph", "_at_", `${person}-${slot}`),
  accessExpiresAt: Date.now() + HOUR,
  grantedAt: Date.now(),
});
const grantsOf = (person: string): Record<Slot, Grant> => ({
  tools: grant(person, "tools"),
  recall: grant(person, "recall"),
  capture: grant(person, "capture"),
});
const storeOf = (dir: string) => (slot: Slot) =>
  new GrantStore(dir, { system: undefined, slot, warn: () => {} });
const quiet = async (): Promise<Response> => new Response("", { status: 200 });

const envOf = (dir: string, pid: string) => ({
  CLAUDE_PLUGIN_DATA: dir,
  CLAUDE_CODE_ENTRYPOINT: "cli",
  CLAUDE_CODE_SESSION_ATTENDED: "1",
  CLAUDE_PID: pid,
});

let turns = 0;
/** A whole turn typed in `session`: the prompt, and a reply that says it again. */
function type(dir: string, session: SessionId, pid: string, text: string): void {
  turns += 1;
  const turn = `10000000-0000-4000-8000-${String(turns).padStart(12, "0")}` as PromptId;
  const at = { env: envOf(dir, pid), home: join(root, "home"), now: Date.now() };
  const from = { session, turn, cwd: join(root, "work"), subagent: false };
  handle({ kind: "prompt", ...from, text }, at);
  handle({ kind: "reply", ...from, text: `Noted: ${text}` }, at);
}

/** Runs the sender on `dir`, and returns each request's token with what it carried. */
async function send(dir: string): Promise<{ as: string; body: string }[]> {
  const sent: { as: string; body: string }[] = [];
  await runSender({
    dataDir: dir,
    origin: ORIGIN,
    store: storeOf(dir)("capture"),
    home: join(root, "home"),
    sleep: async () => {},
    random: () => 0.5,
    fetch: async (_input, init) => {
      const body = String(init?.body);
      sent.push({ as: new Headers(init?.headers).get("authorization") ?? "", body });
      // A last answer, so the sender doesn't wait and try again.
      return capture403();
    },
  });
  return sent;
}

/** Ada signed in, with capture and recall on, and a turn of theirs not sent yet. */
async function adaSignedIn(): Promise<void> {
  await keepAll(dataDir, grantsOf("ada"), {
    storeOf: storeOf(dataDir),
    fetch: quiet,
    by: { session: ADAS, env: envOf(dataDir, "100") },
  });
  setCapture(dataDir, true);
  setRecall(dataDir, true);
  type(dataDir, ADAS, "100", "Ada's unsent turn about the lighthouse");
  expect(spooled(dataDir)).toHaveLength(2);
}

const benSetsUp = () =>
  keepAll(dataDir, grantsOf("ben"), {
    storeOf: storeOf(dataDir),
    fetch: quiet,
    by: { session: BENS, env: envOf(dataDir, "200") },
  });

const LOG_LINES = (path: string): { path: string; token: string; body: string }[] =>
  existsSync(path)
    ? readFileSync(path, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : [];

/** A folder with the state one attempt starts from, and what its process left there. */
interface Left {
  readonly dir: string;
  readonly said: string;
  readonly requests: readonly { path: string; token: string; body: string }[];
}

/** Runs grant-writer.ts once on a copy of the data folder, to die or stall at `step`. */
async function attempt(
  does: Job["does"],
  how: Job["how"],
  person: string,
  step: number,
): Promise<Left> {
  const name = `${does.replace(" ", "-")}-${how}-${step}`;
  const dir = join(root, name);
  const log = join(root, `${name}.log`);
  cpSync(dataDir, dir, { recursive: true });
  const job = { does, how, dataDir: dir, home: join(root, "home"), cwd: join(root, "work"), log };
  const bens = join(root, `${name}-ben.json`);
  const ben: Job = {
    ...job,
    does: "setup",
    grants: grantsOf("ben"),
    types: { text: "Ben's turn about the orchard", session: BENS },
  };
  writeFileSync(bens, JSON.stringify(ben));
  const mine = join(root, `${name}.json`);
  writeFileSync(mine, JSON.stringify({ ...job, grants: grantsOf(person), meanwhile: bens }));
  const env = { ...process.env, NODE_COMPILE_CACHE: compiled };
  const said = await run(process.execPath, [WRITER, mine, `${step}`], { env }).then(
    ({ stdout }) => stdout.trim(),
    (error: { signal?: string; stderr?: string }) => error.signal ?? error.stderr ?? "failed",
  );
  return { dir, said, requests: LOG_LINES(log) };
}

/** The parts the steps are tried in, a test each: every fourth step from the first, second... */
const PARTS = [1, 2, 3, 4] as const;

/** Tries a part's steps in turn, six at a time, until one gets to the end without dying or stalling. */
async function walkPart(
  part: number,
  does: Job["does"],
  how: Job["how"],
  person: string,
  check: (left: Left, step: number) => Promise<void>,
): Promise<number[]> {
  const tried: number[] = [];
  for (let from = part; from < 400 && !over; from += 6 * PARTS.length) {
    const steps = Array.from({ length: 6 }, (_, at) => from + at * PARTS.length);
    // Each is waited for, also when another fails: they write in the same folder.
    const ended = await Promise.allSettled(
      steps.map(async (step) => {
        const left = await attempt(does, how, person, step);
        expect(left.said, `step ${step}`).toMatch(/^(done|stalled\ndone|SIGKILL)$/);
        if (left.said === "done") return true;
        await check(left, step);
        tried.push(step);
        return false;
      }),
    );
    for (const end of ended) if (end.status === "rejected") throw end.reason;
    if (ended.some((end) => end.status === "fulfilled" && end.value)) return tried;
  }
  throw new Error("it never finished");
}

function atEveryStep(...of: Parameters<typeof walkPart>): Promise<number[]> {
  const walked = walkPart(...of);
  walk = Promise.allSettled([walked]);
  return walked;
}

/** The parts' steps together are every step from the first to the last, each once. Returns how many. */
function allOf(tried: readonly number[]): number {
  expect(tried.toSorted((a, b) => a - b)).toEqual(tried.map((_, at) => at + 1));
  return tried.length;
}

/** The refresh tokens usable here, by slot: what GrantStore gives out. */
async function usable(dir: string): Promise<Partial<Record<Slot, string>>> {
  const found: Partial<Record<Slot, string>> = {};
  for (const slot of SLOTS) {
    const kept = await storeOf(dir)(slot).read(Date.now());
    if (kept !== undefined) found[slot] = kept.refreshToken;
  }
  return found;
}

const revokedIn = (requests: Left["requests"]): (string | null)[] =>
  requests
    .filter(({ path }) => path.endsWith("/revoke"))
    .map(({ body }) => new URLSearchParams(body).get("token"));

describe("setup killed part way, with another person signed in before", () => {
  const tried: number[] = [];
  const seen = new Set<string>();
  let adasSent = 0;
  let bensDeleted = 0;

  it.each(PARTS)(
    "never leaves grants of two people, dying at each change of part %i",
    async (part) => {
      await adaSignedIn();
      const steps = await atEveryStep(
        part,
        "setup",
        "dies",
        "ben",
        async ({ dir, requests }, step) => {
          const people = new Set<string>();
          const bens = grant("ben", "capture").refreshToken;
          const bensKept = async () =>
            (await storeOf(dir)("capture").readAll(Date.now())).grants.some(
              ({ refreshToken }) => refreshToken === bens,
            );
          const before = await bensKept();
          for (const slot of SLOTS) {
            const { grants } = await storeOf(dir)(slot).readAll(Date.now());
            for (const kept of grants) people.add(kept.clientId);
            // A grant of Ada's is still here to be ended by, or it was ended on the server.
            const adas = grant("ada", slot).refreshToken;
            const here = grants.some(({ refreshToken }) => refreshToken === adas);
            expect(here || revokedIn(requests).includes(adas), `step ${step}, ${slot}`).toBe(true);
          }
          expect([...people].length, `step ${step}: ${[...people]}`).toBeLessThan(2);
          seen.add([...people][0] ?? "none");
          // What each types next, in the sessions they have open, and what waits already.
          type(dir, ADAS, "100", "Ada's next turn about the harbour");
          const sent = await send(dir);
          // A sender that takes Ben's new sign-in out ends it first, or it would stay live.
          if (before && !(await bensKept())) {
            bensDeleted += 1;
            expect(
              sent.some(({ body }) => new URLSearchParams(body).get("token") === bens),
              `step ${step}`,
            ).toBe(true);
          }
          for (const { as, body } of sent) {
            if (as === "") continue;
            expect(body).toMatch(/lighthouse|harbour/);
            expect(as, `step ${step}`).toContain("ada-capture");
            adasSent += 1;
          }
        },
      );
      tried.push(...steps);
    },
    60_000,
  );

  it("was tried at every change, with Ada signed in, with no one, and with Ben", () => {
    allOf(tried);
    // While Ada was still signed in, their turns went to Ada: the check above looked at something.
    expect(adasSent).toBeGreaterThan(0);
    expect(bensDeleted).toBeGreaterThan(0);
    // It died with Ada signed in, with no one, and with Ben: the steps between were all tried.
    expect([...seen].toSorted()).toEqual(["client-ada", "client-ben", "none"]);
  });
});

// Each process that writes a grant, stalled at every change it makes for longer than its locks
// last, while Ben signs in and types a turn.
describe("a sign-in, renewal or send that stalls while another person sets up", () => {
  /** Steps at which Ben's turn was deleted before it was sent. */
  let dropped: number[] = [];

  /** Ben's sign-in alone is used, and Ada's new grants are ended. Returns whether Ben's is whole. */
  async function onlyBens(left: Left, step: number, adas: readonly Slot[]): Promise<boolean> {
    const bens = grantsOf("ben");
    const found = await usable(left.dir);
    if (adas.length === SLOTS.length && found.tools === grant("ada", "tools").refreshToken) {
      // It stalled before it took the locks, so it signed in second, and Ben's ended whole.
      for (const slot of SLOTS) {
        expect(found[slot], `step ${step}`).toBe(grant("ada", slot).refreshToken);
        expect(revokedIn(left.requests), `step ${step}`).toContain(bens[slot].refreshToken);
      }
      expect(await send(left.dir), `step ${step}`).toEqual([]);
      return true;
    }
    for (const slot of SLOTS) {
      const token = found[slot];
      if (token !== undefined) {
        expect(token, `step ${step}, ${slot}`).toBe(grant("ben", slot).refreshToken);
        // Ben's own is never ended by Ada's process.
        expect(revokedIn(left.requests)).not.toContain(bens[slot].refreshToken);
      }
    }
    for (const slot of adas) {
      expect(revokedIn(left.requests), `step ${step}`).toContain(grant("ada", slot).refreshToken);
    }
    // Nobody's words go out under the other's sign-in, from this process or the next sender.
    for (const { token, body } of left.requests) {
      if (token.includes("ada-")) expect(body, `step ${step}`).not.toContain("orchard");
      if (token.includes("ben-")) expect(body, `step ${step}`).not.toMatch(/lighthouse|harbour/);
    }
    const next = await send(left.dir);
    for (const { as, body } of next) {
      if (as.includes("ada-")) expect(body, `step ${step}`).not.toContain("orchard");
      if (as.includes("ben-")) expect(body, `step ${step}`).not.toMatch(/lighthouse|harbour/);
    }
    // Ben's own turn goes to Ben, so the checks above looked at something.
    if (found.capture !== undefined) {
      const all = [...left.requests.map(({ token, body }) => ({ as: token, body })), ...next];
      if (!all.some(({ as, body }) => as.includes("ben-") && body.includes("orchard"))) {
        dropped.push(step);
      }
    }
    return SLOTS.every((slot) => found[slot] !== undefined);
  }

  describe.each([
    { does: "setup", adas: SLOTS },
    { does: "capture allow", adas: ["capture"] },
    { does: "recall allow", adas: ["recall"] },
  ] as const)("$does: on a machine nobody had set up", ({ does, adas }) => {
    const tried: number[] = [];
    let whole = 0;
    let lost = 0;
    beforeAll(() => {
      dropped = [];
    });

    it.each(PARTS)(
      "leaves Ben's sign-in alone in use, at each change of part %i",
      async (part) => {
        const steps = await atEveryStep(part, does, "stalls", "ada", async (left, step) => {
          if (await onlyBens(left, step, adas)) whole += 1;
          else lost += 1;
        });
        tried.push(...steps);
      },
      120_000,
    );

    it("was tried at every change, and few cost Ben a use", () => {
      expect(allOf(tried)).toBeGreaterThan(5);
      // A stall inside the write or removal of one grant's file, or the removal of its note, past the
      // last check, costs Ben that one use, and no more: what is left there is never used.
      expect(lost, `${whole} whole`).toBeLessThanOrEqual(adas.length * 7);
      expect(whole).toBeGreaterThan(lost);
      // Setup deletes what waits in one call, which a stall can come just before.
      expect(dropped.length, `${dropped}`).toBeLessThanOrEqual(does === "setup" ? 1 : 0);
    });
  });

  describe.each([
    { does: "renew recall", slot: "recall" },
    { does: "renew tools", slot: "tools" },
    { does: "send", slot: "capture" },
  ] as const)("$does: under Ada's sign-in from setup", ({ does, slot }) => {
    const tried: number[] = [];
    let sent = 0;
    let lost = 0;
    beforeAll(() => {
      dropped = [];
    });

    it.each(PARTS)(
      "leaves Ben's sign-in alone in use, at each change of part %i",
      async (part) => {
        await adaSignedIn();
        // Near its end, so it is renewed.
        await storeOf(dataDir)(slot).write({
          ...grant("ada", slot),
          accessExpiresAt: Date.now() + 1,
        });
        const steps = await atEveryStep(part, does, "stalls", "ada", async (left, step) => {
          if (!(await onlyBens(left, step, []))) lost += 1;
          sent += left.requests.filter(({ body }) => body.includes("lighthouse")).length;
        });
        tried.push(...steps);
      },
      120_000,
    );

    it("was tried at every change, and few cost Ben a use", () => {
      expect(allOf(tried)).toBeGreaterThan(5);
      expect(lost).toBeLessThanOrEqual(6);
      expect(dropped).toEqual([]);
      if (does === "send") expect(sent).toBeGreaterThan(0);
    });
  });
});

describe("a session the last person left open", () => {
  const may = (session: SessionId, pid: string) =>
    mayUseSignIn(dataDir, session, envOf(dataDir, pid));

  it("captures nothing for the new person, whose own session does", async () => {
    await adaSignedIn();
    await benSetsUp();
    type(dataDir, ADAS, "100", "Ada's next turn about the harbour");
    expect(spooled(dataDir)).toHaveLength(0);
    type(dataDir, BENS, "200", "Ben's turn about the orchard");
    const sent = await send(dataDir);
    expect(sent.length).toBeGreaterThan(0);
    for (const { as, body } of sent) {
      expect(as).toContain("ben-capture");
      expect(body).toContain("orchard");
      expect(body).not.toMatch(/lighthouse|harbour/);
    }
  });

  it("sends nothing it spooled as the new sign-in was being kept", async () => {
    await adaSignedIn();
    // The hook checked while Ada was signed in, and its turn lands after Ben is.
    const [turn] = spooled(dataDir);
    await benSetsUp();
    const { spool } = await import("../src/spool.ts");
    if (turn === undefined) throw new Error("no turn");
    spool(dataDir, turn);
    expect(await send(dataDir)).toEqual([]);
    expect(spooled(dataDir)).toHaveLength(0);
  });

  it("recalls nothing from the new person's memory, whose own session does", async () => {
    await adaSignedIn();
    const at = (pid: string) => ({
      dataDir,
      env: envOf(dataDir, pid),
      home: join(root, "home"),
      now: Date.now(),
    });
    expect(recallAllowed(at("100"), ADAS, join(root, "work"))).toBe(true);
    await benSetsUp();
    expect(recallAllowed(at("100"), ADAS, join(root, "work"))).toBe(false);
    expect(recallAllowed(at("200"), BENS, join(root, "work"))).toBe(true);
  });

  it("asks nothing when the new person signs in between its check and its ask", async () => {
    await adaSignedIn();
    let asked = 0;
    const context = {
      dataDir,
      env: envOf(dataDir, "100"),
      home: join(root, "home"),
      now: Date.now(),
    };
    expect(recallAllowed(context, ADAS, join(root, "work"))).toBe(true);
    await benSetsUp();
    const answer = await ask(
      "Where is the lighthouse?",
      {
        ...context,
        origin: ORIGIN,
        store: storeOf(dataDir)("recall"),
        startRefresh: () => {},
        mayAsk: () => recallAllowed(context, ADAS, join(root, "work")),
        fetch: async () => {
          asked += 1;
          return new Response("", { status: 500 });
        },
      },
      AbortSignal.timeout(5_000),
      AbortSignal.timeout(5_000),
    );
    expect(answer).toEqual({ kind: "failed" });
    expect(asked).toBe(0);
  });

  it("stays out after a clear, and joins once Claude Code is started again", async () => {
    await adaSignedIn();
    await benSetsUp();
    // A clear gives the old process a new session.
    expect(may("33333333-3333-4333-8333-333333333333" as SessionId, "100")).toBe(false);
    expect(may("33333333-3333-4333-8333-333333333333" as SessionId, "200")).toBe(true);
    const restarted: Host = { ...HOST, agentStarted: () => Date.now() + 1_000 };
    useHost(restarted);
    expect(may(ADAS, "300")).toBe(true);
  });

  it("goes by the session where no one can say when the agent started", async () => {
    await adaSignedIn();
    useHost({ ...HOST, agentStarted: () => undefined });
    await benSetsUp();
    const next = "44444444-4444-4444-8444-444444444444" as SessionId;
    expect(may(ADAS, "100")).toBe(false);
    expect(may(BENS, "200")).toBe(true);
    expect(may(next, "300")).toBe(false);
    noteNewSession(dataDir, next, envOf(dataDir, "300"));
    expect(may(next, "300")).toBe(true);
  });

  it("is kept out when the mark can't be read", async () => {
    await adaSignedIn();
    writeFileSync(join(dataDir, SINCE_FILE), "{");
    expect(may(ADAS, "100")).toBe(false);
    expect(await send(dataDir)).toEqual([]);
    // What waits is kept: it goes once setup writes a mark, or is deleted by it.
    expect(spooled(dataDir)).toHaveLength(2);
  });
});

describe("the first setup on a machine", () => {
  it("leaves out the sessions already open, which may be someone else's", async () => {
    await benSetsUp();
    expect(mayUseSignIn(dataDir, ADAS, envOf(dataDir, "100"))).toBe(false);
    expect(mayUseSignIn(dataDir, BENS, envOf(dataDir, "200"))).toBe(true);
  });

  it("serves its own session where only a hook can say when the agent started", async () => {
    useHost({ ...HOST, agentStarted: () => undefined });
    await benSetsUp();
    useHost(HOST);
    expect(mayUseSignIn(dataDir, BENS, envOf(dataDir, "200"))).toBe(true);
    expect(mayUseSignIn(dataDir, ADAS, envOf(dataDir, "100"))).toBe(false);
  });

  it("isn't for a window open before it that resumes its session", async () => {
    await benSetsUp();
    expect(mayUseSignIn(dataDir, BENS, envOf(dataDir, "100"))).toBe(false);
  });
});

// After setup, only the client it registered counts.
describe("a grant of another client than setup's", () => {
  const plant = (slot: Slot) =>
    writeFileSync(
      join(dataDir, slot === "capture" ? "grant.json" : "recall-grant.json"),
      JSON.stringify(grant("ada", slot)),
      { mode: 0o600 },
    );

  beforeEach(async () => {
    await benSetsUp();
    setCapture(dataDir, true);
    setRecall(dataDir, true);
  });

  it("is sent nothing, and is ended", async () => {
    type(dataDir, BENS, "200", "Ben's turn about the orchard");
    plant("capture");
    const sent = await send(dataDir);
    expect(sent.filter(({ as }) => as !== "")).toEqual([]);
    expect(sent.map(({ body }) => new URLSearchParams(body).get("token"))).toEqual([
      grant("ada", "capture").refreshToken,
    ]);
    expect(await storeOf(dataDir)("capture").readAll(Date.now())).toMatchObject({ grants: [] });
    expect(readControls(dataDir).on).toBe(false);
  });

  it("is asked nothing", async () => {
    plant("recall");
    let asked = 0;
    const answer = await ask(
      "Where is the orchard?",
      {
        dataDir,
        env: envOf(dataDir, "200"),
        now: Date.now(),
        origin: ORIGIN,
        store: storeOf(dataDir)("recall"),
        startRefresh: () => {},
        mayAsk: () => true,
        fetch: async () => {
          asked += 1;
          return new Response("", { status: 500 });
        },
      },
      AbortSignal.timeout(5_000),
      AbortSignal.timeout(5_000),
    );
    expect(answer).toEqual({ kind: "failed" });
    expect(asked).toBe(0);
  });

  it("asks nothing with a grant read before setup, once setup has run", async () => {
    const stale = storeOf(dataDir)("recall");
    stale.read = async () => grant("ada", "recall");
    let asked = 0;
    const answer = await ask(
      "Where is the orchard?",
      {
        dataDir,
        env: envOf(dataDir, "200"),
        now: Date.now(),
        origin: ORIGIN,
        store: stale,
        startRefresh: () => {},
        mayAsk: () => true,
        fetch: async () => {
          asked += 1;
          return new Response("", { status: 500 });
        },
      },
      AbortSignal.timeout(5_000),
      AbortSignal.timeout(5_000),
    );
    expect([answer, asked]).toEqual([{ kind: "failed" }, 0]);
  });

  it.each(["capture", "recall"] as const)(
    "is never what %s's status or `on` calls on, and both say what to run",
    async (slot) => {
      const revoked: string[] = [];
      const say = async (verb: string) => {
        const context = {
          dataDir,
          session: BENS,
          store: storeOf(dataDir)(slot),
          fetch: async (_input: unknown, init?: RequestInit) => {
            revoked.push(new URLSearchParams(String(init?.body)).get("token") ?? "");
            return new Response("", { status: 200 });
          },
        };
        return slot === "capture" ? runCommand([verb], context) : runRecallCommand([verb], context);
      };
      const allow =
        slot === "capture" ? "/metaphor:capture allow" : "/metaphor:capture recall allow";
      for (const verb of ["status", "on"]) {
        setCapture(dataDir, true);
        setRecall(dataDir, true);
        plant(slot);
        const text = await say(verb);
        expect(text).not.toMatch(/ is on\b/);
        expect(text).toContain(`Run ${allow} to sign in again.`);
        // Off for good, and the grant ended: a second look says the same.
        expect(await say("status")).toMatch(/(capture|prompt) is off\./);
      }
      expect(revoked).toEqual([grant("ada", slot).refreshToken, grant("ada", slot).refreshToken]);
    },
  );
});
