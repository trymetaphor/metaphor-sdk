// The built hook and workers (dist/), run as Claude Code runs them: each exits 0, prints only
// the JSON it means to, and never writes to stderr. Each case is set up so nothing reads the
// keychain or reaches a server: the brief is fresh in the cache, the prompt is small talk, and
// the late recall's token is stale.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BRIEF_NOTE } from "../src/brief.ts";
import { CARRIED_NOTE, setRecall } from "../src/recall.ts";
import { grantIdOf, projectIdOf, putBrief, putCarry, useGrantId } from "../src/recall-cache.ts";
import { RECALL_SIGNED_IN_FILE } from "../src/token-store.ts";
import { ATTENDED } from "./fixtures.ts";
import { exampleGrant, SESSION } from "./recall-fixtures.ts";

const dist = (name: string): string => fileURLToPath(new URL(`../dist/${name}`, import.meta.url));
const GID = grantIdOf(exampleGrant());
const LINE = "- Ana prefers short answers [from m1]";

let root: string;
let dataDir: string;
let folder: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-hook-process-")));
  dataDir = join(root, "data");
  folder = join(root, "code");
  mkdirSync(folder, { recursive: true });
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function signIn(): void {
  setRecall(dataDir, true);
  writeFileSync(join(dataDir, RECALL_SIGNED_IN_FILE), "", { mode: 0o600 });
}

function spawn(file: string, input: string, args: string[] = []) {
  const started = performance.now();
  const result = spawnSync(process.execPath, [dist(file), ...args], {
    input,
    env: { ...ATTENDED, CLAUDE_PLUGIN_DATA: dataDir, PATH: process.env.PATH ?? "", HOME: root },
    encoding: "utf8",
    timeout: 30_000,
  });
  return { ...result, took: performance.now() - started };
}

const hook = (payload: Record<string, unknown>) => spawn("hook.mjs", JSON.stringify(payload));

describe("dist/hook.mjs", () => {
  it("prints nothing on SessionStart while recall is off", () => {
    const result = hook({
      session_id: SESSION,
      cwd: folder,
      hook_event_name: "SessionStart",
      source: "startup",
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
  });

  it("adds the cached brief on SessionStart as hidden context, and exits", () => {
    signIn();
    putBrief(dataDir, GID, projectIdOf(folder), [LINE], Date.now());
    const result = hook({
      session_id: SESSION,
      cwd: folder,
      hook_event_name: "SessionStart",
      source: "startup",
    });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const json: unknown = JSON.parse(result.stdout);
    expect(Object.keys(Object(json))).toEqual(["hookSpecificOutput"]);
    const context = String(
      Reflect.get(Reflect.get(Object(json), "hookSpecificOutput"), "additionalContext"),
    );
    expect(context).toContain(BRIEF_NOTE);
    expect(context).toContain(LINE);
  });

  it("adds carried lines to a small-talk prompt without asking, and exits", () => {
    signIn();
    useGrantId(dataDir, GID);
    putCarry(dataDir, SESSION as Parameters<typeof putCarry>[1], GID, [LINE], Date.now());
    const result = hook({
      session_id: SESSION,
      cwd: folder,
      hook_event_name: "UserPromptSubmit",
      prompt: "ok",
    });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain(CARRIED_NOTE);
    expect(result.stdout.endsWith("}\n")).toBe(true);
  });

  it("exits 0 with nothing printed for input that is not a hook's", () => {
    for (const input of ["", "not json", "[]"]) {
      const result = spawn("hook.mjs", input);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe("");
    }
  });
});

describe("the detached workers", () => {
  it("dist/background-main.mjs exits 0, printing nothing, for input that is not a hook's", () => {
    signIn();
    for (const input of ["", "not json", "[]"]) {
      const result = spawn("background-main.mjs", input);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe("");
    }
  });

  it("dist/background-main.mjs exits by its bound when the prompt hook left no word", () => {
    signIn();
    const result = spawn(
      "background-main.mjs",
      JSON.stringify({
        session_id: SESSION,
        prompt_id: "0b6f3c1e-9a52-4d0e-8f3a-2c7d5e1b9a40",
        cwd: root,
        hook_event_name: "UserPromptSubmit",
        prompt: "What runs the tests?",
      }),
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
    // The 1-second wait for the verdict, with room for Node's start on a loaded machine.
    expect(result.took).toBeLessThan(1000 + 4000);
  });

  it("dist/refresh-main.mjs exits without a data folder", () => {
    const result = spawnSync(process.execPath, [dist("refresh-main.mjs")], {
      env: { PATH: process.env.PATH ?? "" },
      encoding: "utf8",
      timeout: 30_000,
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
  });
});
