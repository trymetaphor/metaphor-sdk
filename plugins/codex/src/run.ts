// What every Codex capture hook's command (src/hook.ts) does with the hook's JSON on stdin.
//
// As Claude Code's (open/plugins/claude-code/src/run.ts): it writes nothing to stdout or stderr,
// since Codex may hand a hook's output to the model, and always exits 0. An error is counted as
// `hook_errors` and the turn is skipped. No turn text is ever printed.
//
// An input that is not in the shape Codex publishes is counted as `skipped_unreadable` and sent
// nowhere, so a change on Codex's side shows in the counts instead of as a guess.

import { homedir } from "node:os";
import {
  count,
  dataDirOf,
  handle,
  processStarted,
  readControls,
  signedIn,
  useHost,
} from "@metaphorlabs/claude-code-plugin/core";
import { CODEX } from "./host.ts";
import { codexInputOf } from "./payload.ts";

/** The most stdin a hook reads. More is not a hook input this plugin captures from. */
const MAX_STDIN_BYTES = 8 * 1024 * 1024;

type Env = Readonly<Record<string, string | undefined>>;

async function readStdin(): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buffer.byteLength;
    if (size > MAX_STDIN_BYTES) return undefined;
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Counts an unreadable input, only while capture is on, so nothing piles up while it is off. */
function countUnreadable(env: Env): void {
  const dataDir = dataDirOf(env);
  if (dataDir === undefined) return;
  if (!readControls(dataDir).on || !signedIn(dataDir)) return;
  count(dataDir, "skipped_unreadable");
}

/** Runs the hook on `stdin`. Never throws. */
export function run(stdin: string | undefined, env: Env): void {
  try {
    useHost(CODEX);
    if (stdin === undefined) {
      countUnreadable(env);
      return;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(stdin);
    } catch {
      countUnreadable(env);
      return;
    }
    const input = codexInputOf(raw);
    if (input === "ignore") return;
    if (input === "unreadable") {
      countUnreadable(env);
      return;
    }
    handle(input, { env, home: homedir(), now: Date.now(), started: processStarted() });
  } catch {
    // The turn is lost; the count says so. The error may hold a path or text, so it is not
    // written anywhere.
    try {
      const dataDir = dataDirOf(env);
      if (dataDir !== undefined) count(dataDir, "hook_errors");
    } catch {
      // Nothing more can be done without printing, which a hook must not.
    }
  }
}

/** Reads the hook's input and runs it. Never rejects. */
export async function main(): Promise<void> {
  let stdin: string | undefined;
  try {
    stdin = await readStdin();
  } catch {
    stdin = undefined;
  }
  run(stdin, process.env);
  process.exitCode = 0;
}
