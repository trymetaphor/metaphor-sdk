// Synthetic hook payloads, shaped as https://code.claude.com/docs/en/hooks.md shows them.
// Every credential is made up and joined from parts at run time, so this file holds no string
// a secret scanner would report.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LEDGER_DIR } from "../src/ledger.ts";
import { TOLD_FILE } from "../src/told.ts";

export const j = (...parts: string[]) => parts.join("");

/**
 * The environment Claude Code 2.1.334 gives a hook in an interactive terminal session. The process
 * that started this one stands for Claude Code's.
 */
export const ATTENDED = {
  CLAUDE_CODE_ENTRYPOINT: "cli",
  CLAUDE_CODE_SESSION_ATTENDED: "1",
  CLAUDE_PID: String(process.ppid),
};

/** The ledger files in `dataDir`, without the notes that outlive a sign-in (ledger.ts, dropAsked). */
export function ledgersIn(dataDir: string): string[] {
  const dir = join(dataDir, LEDGER_DIR);
  return existsSync(dir) ? readdirSync(dir).filter((name) => !name.endsWith(".earlier")) : [];
}

/** Runs git in `dir`, with a made-up identity and no global or system config. */
export function runGit(dir: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-C", dir, "-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
    {
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", HOME: dir, GIT_CONFIG_NOSYSTEM: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
}

/** A real repo at `path`, made with `git init`, with `remote` as origin when given. */
export function gitRepo(path: string, remote?: string): string {
  mkdirSync(path, { recursive: true });
  runGit(path, "init", "-q");
  if (remote !== undefined) runGit(path, "remote", "add", "origin", remote);
  return path;
}

export const SESSION = "6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f";
export const PROMPT_ID = "0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d";

/** A GitHub token shape, and a PEM private key block. */
export const GITHUB_TOKEN = j("gh", "p_", "Ab3dE6gH9jK2mN5pQ8sT1vW4yZ7bC0eF3hJ6");
export const PEM = j(
  "-----",
  "BEGIN RSA ",
  "PRIVATE",
  " KEY-----\n",
  "MIIEow",
  "abcdefghijklmnopqrstuvwxyz".repeat(12),
  "\n-----",
  "END RSA ",
  "PRIVATE",
  " KEY-----",
);

export function promptPayload(prompt: string, extra: Record<string, unknown> = {}) {
  return {
    session_id: SESSION,
    prompt_id: PROMPT_ID,
    transcript_path: "/home/someone/.claude/projects/p/s.jsonl",
    cwd: "/",
    permission_mode: "default",
    hook_event_name: "UserPromptSubmit",
    prompt,
    ...extra,
  };
}

export function stopPayload(reply: string, extra: Record<string, unknown> = {}) {
  return {
    session_id: SESSION,
    prompt_id: PROMPT_ID,
    transcript_path: "/home/someone/.claude/projects/p/s.jsonl",
    cwd: "/",
    permission_mode: "default",
    hook_event_name: "Stop",
    stop_hook_active: false,
    last_assistant_message: reply,
    background_tasks: [],
    session_crons: [],
    ...extra,
  };
}

export function subagentStopPayload() {
  return {
    session_id: SESSION,
    prompt_id: PROMPT_ID,
    transcript_path: "/home/someone/.claude/projects/p/s.jsonl",
    cwd: "/",
    hook_event_name: "SubagentStop",
    stop_hook_active: false,
    agent_id: "def456",
    agent_type: "Explore",
    agent_transcript_path: "/home/someone/.claude/projects/p/s/subagents/agent-def456.jsonl",
    last_assistant_message: "Analysis complete.",
  };
}

export function sessionEndPayload() {
  return {
    session_id: SESSION,
    transcript_path: "/home/someone/.claude/projects/p/s.jsonl",
    cwd: "/",
    hook_event_name: "SessionEnd",
    reason: "prompt_input_exit",
  };
}

/** Marks the person as told long ago what capture sends (src/told.ts). */
export function toldLongAgo(dataDir: string): void {
  writeFileSync(join(dataDir, TOLD_FILE), "told 1\n");
}
