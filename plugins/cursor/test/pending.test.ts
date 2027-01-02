// A reply held until its turn stops (src/pending.ts). Cursor sends each reply as it is written and
// says whether the turn completed only later, so the latest reply waits on disk until then.

import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type PromptId,
  promptIdOf,
  type SessionId,
  sessionIdOf,
} from "@metaphorlabs/claude-code-plugin/core";
import { signInMark } from "@metaphorlabs/claude-code-plugin/setup";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SINCE_FILE } from "../../claude-code/src/signed-in-since.ts";
import {
  dropAll,
  dropReply,
  holdReply,
  PENDING_DIR,
  PENDING_MAX_AGE_MS,
  takeReply,
} from "../src/pending.ts";
import { SESSION, TURN } from "./fixtures.ts";

const session = sessionIdOf(SESSION) as SessionId;
const other = sessionIdOf("0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e") as SessionId;
const turn = promptIdOf(TURN) as PromptId;

let dataDir: string;

beforeEach(() => {
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), "cursor-pending-")));
});

afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

describe("a held reply", () => {
  it("keeps only the latest reply, readable by the person alone, and is taken once", () => {
    holdReply(dataDir, session, { turn, text: "First draft." }, Date.now());
    holdReply(dataDir, session, { turn, text: "Renamed it." }, Date.now());
    const path = join(dataDir, PENDING_DIR, `${session}.json`);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(join(dataDir, PENDING_DIR)).mode & 0o777).toBe(0o700);
    expect(takeReply(dataDir, session)).toEqual({ turn, text: "Renamed it." });
    expect(takeReply(dataDir, session)).toBeUndefined();
    expect(readdirSync(join(dataDir, PENDING_DIR))).toEqual([]);
  });

  it("keeps each session's reply apart, and drops one or all", () => {
    holdReply(dataDir, session, { turn, text: "One." }, Date.now());
    holdReply(dataDir, other, { turn, text: "Two." }, Date.now());
    dropReply(dataDir, session);
    expect(takeReply(dataDir, session)).toBeUndefined();
    holdReply(dataDir, session, { turn, text: "One." }, Date.now());
    dropAll(dataDir);
    expect(takeReply(dataDir, other)).toBeUndefined();
    expect(readdirSync(dataDir)).toEqual([]);
  });

  it("reads nothing from a file in another shape, and removes it", () => {
    holdReply(dataDir, session, { turn, text: "x" }, Date.now());
    const path = join(dataDir, PENDING_DIR, `${session}.json`);
    for (const text of [
      "{not json",
      "null",
      JSON.stringify({ turn: "../x", text: "y" }),
      JSON.stringify({ turn, text: 4 }),
    ]) {
      writeFileSync(path, text);
      expect(takeReply(dataDir, session)).toBeUndefined();
      expect(readdirSync(join(dataDir, PENDING_DIR))).toEqual([]);
    }
  });

  it("is dropped once someone else has signed in, though no command ran here", () => {
    const signIn = (id: string) =>
      writeFileSync(
        join(dataDir, SINCE_FILE),
        JSON.stringify({ id, at: 1, client: `client-${id}`, sessions: [] }),
      );
    const hold = () =>
      holdReply(dataDir, session, { turn, text: "Ada's.", mark: signInMark(dataDir) }, Date.now());
    signIn("ada");
    hold();
    expect(takeReply(dataDir, session)?.text).toBe("Ada's.");
    hold();
    signIn("ben");
    expect(takeReply(dataDir, session)).toBeUndefined();
    expect(readdirSync(join(dataDir, PENDING_DIR))).toEqual([]);
  });

  it("drops a reply whose turn never stopped, once it is a day old", () => {
    const now = Date.now();
    holdReply(dataDir, other, { turn, text: "Left behind." }, now);
    const old = (now - PENDING_MAX_AGE_MS - 60_000) / 1000;
    utimesSync(join(dataDir, PENDING_DIR, `${other}.json`), old, old);
    writeFileSync(join(dataDir, PENDING_DIR, "x.json.abc.tmp"), "");
    utimesSync(join(dataDir, PENDING_DIR, "x.json.abc.tmp"), old, old);
    holdReply(dataDir, session, { turn, text: "Now." }, now);
    expect(readdirSync(join(dataDir, PENDING_DIR))).toEqual([`${session}.json`]);
    expect(
      JSON.parse(readFileSync(join(dataDir, PENDING_DIR, `${session}.json`), "utf8")).text,
    ).toBe("Now.");
  });
});
