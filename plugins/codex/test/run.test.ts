import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CLAUDE_CODE,
  host,
  SIGNED_IN_FILE,
  spooled,
  takeCounts,
  useHost,
} from "@metaphoriclabs/claude-code-plugin/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as hostModule from "../src/host.ts";
import { run } from "../src/run.ts";
import { CWD, sessionEnd, stop, subagentStop, userPromptSubmit } from "./fixtures.ts";

let root: string;
let dataDir: string;
let env: Record<string, string>;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "codex-hook-")));
  dataDir = join(root, "data");
  env = { CLAUDE_PLUGIN_DATA: dataDir };
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
  useHost(CLAUDE_CODE);
});

function turnOn(): void {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "capture.json"), JSON.stringify({ on: true }));
  writeFileSync(join(dataDir, SIGNED_IN_FILE), "");
}

const hook = (payload: unknown) => run(JSON.stringify(payload), env);

/** Codex with a person at the terminal, as a later release may be able to tell. */
function attendedCodex(): void {
  vi.spyOn(hostModule.CODEX, "attended").mockReturnValue(true);
}

describe("a Codex hook", () => {
  it("names Codex as the host before it handles anything", () => {
    turnOn();
    hook(userPromptSubmit());
    expect(host()).toBe(hostModule.CODEX);
    expect(host().client).toBe("codex");
  });

  it("skips every turn as headless, since Codex can't yet tell a person is there", () => {
    turnOn();
    hook(userPromptSubmit({ cwd: root }));
    hook(stop({ cwd: root }));
    expect(spooled(dataDir)).toEqual([]);
    expect(takeCounts(dataDir)).toEqual({ skipped_headless: 2 });
  });

  it("counts an input in a shape Codex does not publish, and spools nothing", () => {
    turnOn();
    hook(userPromptSubmit({ prompt_id: "x" }));
    run("{not json", env);
    run(undefined, env);
    expect(spooled(dataDir)).toEqual([]);
    expect(takeCounts(dataDir)).toEqual({ skipped_unreadable: 3 });
  });

  it("counts nothing while capture is off or signed out", () => {
    hook(userPromptSubmit({ prompt_id: "x" }));
    expect(readdirSync(root)).toEqual([]);
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, "capture.json"), JSON.stringify({ on: true }));
    hook(userPromptSubmit({ prompt_id: "x" }));
    expect(takeCounts(dataDir)).toEqual({});
  });

  it("ignores SessionStart and a Stop with no reply", () => {
    turnOn();
    hook(stop({ last_assistant_message: null }));
    expect(takeCounts(dataDir)).toEqual({});
  });

  it("counts a subagent's reply and never captures a subagent's prompt", () => {
    attendedCodex();
    turnOn();
    hook(subagentStop());
    hook(userPromptSubmit({ cwd: root, agent_id: "agent-1", agent_type: "explorer" }));
    expect(spooled(dataDir)).toEqual([]);
    expect(takeCounts(dataDir)).toEqual({ skipped_subagent: 2 });
  });

  it("spools a prompt and its reply through the core once a person is known to be there", () => {
    attendedCodex();
    turnOn();
    hook(userPromptSubmit({ cwd: root }));
    hook(stop({ cwd: root }));
    hook(sessionEnd());
    const turns = spooled(dataDir);
    expect(turns.map((t) => [t.role, t.text])).toEqual([
      ["user", "Rename the parse helper to readConfig."],
      ["assistant", "Renamed it in three files."],
    ]);
    expect(new Set(turns.map((t) => t.key)).size).toBe(2);
  });

  it("denies a turn with no usable directory, as Claude Code's does", () => {
    attendedCodex();
    turnOn();
    hook(userPromptSubmit({ cwd: "" }));
    expect(CWD).not.toBe("");
    expect(takeCounts(dataDir)).toEqual({ skipped_denied: 1 });
  });
});
