// The words a person typed after `/metaphor:capture`, carried from a hook to the skill's program
// without a shell.
//
// Claude Code pastes a skill's arguments into its `!` command line unescaped, so typed text
// could close the line's quotes and run a command of its own (seen on 2.1.348 to 2.1.351 under
// bypassPermissions), and an apostrophe made the line run nothing. So the line holds none of the
// person's words. Claude Code hands them to the UserPromptExpansion hook as JSON on stdin, in
// `command_args`, before the skill's `!` command runs (hooks reference,
// https://code.claude.com/docs/en/hooks.md, read on 2026-12-17; the order was seen on 2.1.348 to
// 2.1.351). The hook keeps them here, in the session's own file, and the program takes them:
// it claims the file by renaming it, then reads and deletes it, so each set of words is read at
// most once, by one program.
//
// Words kept for a run whose program never ran (a declined prompt, an Esc) must never stand in
// for a later run's. So the session's file is deleted before each run's words are kept: by the
// prompt's own hook (run.ts), which Claude Code runs first, and by this hook before it keeps
// anything, even when it can't read its input. A file older than TYPED_FRESH_MS is never read
// either. The file holds at most MAX_TYPED_CHARS of the person's text and stays on this machine.
// It is deleted when read, when its session ends, and by the first hook to run once it is stale.

import { randomUUID } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import { type SessionId, sessionIdOf } from "./payload.ts";
import { setupOffered } from "./setup-offered.ts";
import { writeAtomic } from "./spool.ts";
import { parsed } from "./stdin.ts";

export const TYPED_DIR = "typed";

/** The most characters the controls read. A request to them is a short sentence. */
export const MAX_TYPED_CHARS = 1_000;

/** Whether `text` is longer than MAX_TYPED_CHARS characters (code points, not UTF-16 units). */
export function overMax(text: string): boolean {
  if (text.length <= MAX_TYPED_CHARS) return false;
  let count = 0;
  for (const _ of text) {
    count += 1;
    if (count > MAX_TYPED_CHARS) return true;
  }
  return false;
}

/** How long kept words wait for the program. It runs right after the hook, in well under this. */
export const TYPED_FRESH_MS = 120_000;

/** What the program finds of the words typed in its session. */
export type Typed =
  | { readonly kind: "words"; readonly words: string[] }
  | { readonly kind: "too-long" }
  | { readonly kind: "missing" };

/** The folder, made 0700 if missing. Refuses one that is a link, which could point elsewhere. */
function typedDir(dataDir: string): string {
  const dir = join(dataDir, TYPED_DIR);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!lstatSync(dir).isDirectory()) throw new Error("The typed folder is not a directory");
  return dir;
}

const fileOf = (dataDir: string, session: SessionId): string =>
  join(dataDir, TYPED_DIR, `${session}.json`);

/** Whether the typed folder is a real folder, not a link that could point elsewhere. */
function plainDir(dataDir: string): boolean {
  try {
    return lstatSync(join(dataDir, TYPED_DIR)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Deletes kept words older than TYPED_FRESH_MS, of any session. Never throws. Every capture hook
 * runs it (run.ts), so words whose command never ran don't outlast the next prompt by much.
 */
export function pruneStale(dataDir: string, now: number): void {
  if (!plainDir(dataDir)) return;
  const dir = join(dataDir, TYPED_DIR);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const path = join(dir, name);
    try {
      if (now - statSync(path).mtimeMs > TYPED_FRESH_MS) rmSync(path, { force: true });
    } catch {
      // Gone already, or another run's: the next prune tries again.
    }
  }
}

/**
 * Keeps `text`, what the person typed after the command in `session`, for the program. Text
 * longer than MAX_TYPED_CHARS is not kept, only that it was too long.
 */
export function keepTyped(dataDir: string, session: SessionId, text: string, now: number): void {
  typedDir(dataDir);
  pruneStale(dataDir, now);
  const kept = overMax(text) ? { at: now, long: true } : { at: now, text };
  writeAtomic(fileOf(dataDir, session), JSON.stringify(kept));
}

/**
 * Takes the words kept for `session`: claims the file by renaming it, so no other program can
 * read it too, then reads and deletes it. Never throws.
 */
export function takeTyped(dataDir: string, session: SessionId, now: number): Typed {
  if (!plainDir(dataDir)) return { kind: "missing" };
  const path = fileOf(dataDir, session);
  const claimed = `${path}.${randomUUID()}.taken`;
  try {
    renameSync(path, claimed);
  } catch {
    // None kept, or another program claimed them first.
    pruneStale(dataDir, now);
    return { kind: "missing" };
  }
  let raw: string | undefined;
  try {
    raw = readFileSync(claimed, "utf8");
  } catch {
    raw = undefined;
  }
  try {
    rmSync(claimed, { force: true });
  } catch {
    // Claimed, so no other program reads it; pruneStale deletes it once stale.
  }
  pruneStale(dataDir, now);
  if (raw === undefined) return { kind: "missing" };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { kind: "missing" };
  }
  if (typeof value !== "object" || value === null) return { kind: "missing" };
  const at = "at" in value ? value.at : undefined;
  // Kept in the future means a clock that moved: the words can't be placed, so they aren't read.
  if (typeof at !== "number" || !Number.isFinite(at) || at > now || now - at > TYPED_FRESH_MS) {
    return { kind: "missing" };
  }
  if ("long" in value && value.long === true) return { kind: "too-long" };
  const text = "text" in value ? value.text : undefined;
  if (typeof text !== "string" || overMax(text)) return { kind: "missing" };
  return { kind: "words", words: text.split(/\s+/).filter((word) => word.length > 0) };
}

/** The commands whose words the hook keeps: this plugin's capture and setup skills. */
export const COMMAND_NAMES: readonly string[] = ["metaphor:capture", "metaphor:setup"];

/** Setup answers the same whatever was typed where it isn't offered, so its words aren't kept there. */
const isKept = (command: string): boolean =>
  COMMAND_NAMES.includes(command) && (command !== "metaphor:setup" || setupOffered());

/**
 * Keeps the words `raw`, a UserPromptExpansion hook's input, carries for either skill. First
 * it deletes the words kept for the session's last run, so they can't be read as this run's.
 * False, keeping nothing, for any other input.
 */
export function keepFromHook(
  raw: unknown,
  env: Readonly<Record<string, string | undefined>>,
  now: number,
): boolean {
  if (typeof raw !== "object" || raw === null) return false;
  const field = (name: string): unknown =>
    Object.hasOwn(raw, name) ? Reflect.get(raw, name) : undefined;
  // As capture.ts's dataDirOf reads it, without loading capture into this hook.
  const dataDir = env.CLAUDE_PLUGIN_DATA;
  const session = sessionIdOf(field("session_id"));
  if (dataDir === undefined || !isAbsolute(dataDir) || session === undefined) return false;
  dropTyped(dataDir, session);
  if (field("hook_event_name") !== "UserPromptExpansion") return false;
  const command = field("command_name");
  if (typeof command !== "string" || !isKept(command)) return false;
  // No arguments, as in a bare `/metaphor:capture`, may come as no field at all.
  const args = field("command_args") ?? "";
  if (typeof args !== "string") return false;
  keepTyped(dataDir, session, args, now);
  return true;
}

/**
 * Deletes the words kept for `session`: as its session ends, and before each run's words are
 * kept. Never throws.
 */
export function dropTyped(dataDir: string, session: SessionId): void {
  if (!plainDir(dataDir)) return;
  try {
    rmSync(fileOf(dataDir, session), { force: true });
  } catch {
    // Left for pruneStale.
  }
}

/** Deletes the words kept for every session. Never throws. */
function dropAllTyped(dataDir: string): void {
  if (!plainDir(dataDir)) return;
  const dir = join(dataDir, TYPED_DIR);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    try {
      rmSync(join(dir, name), { force: true });
    } catch {
      // Left for pruneStale.
    }
  }
}

/**
 * What the UserPromptExpansion hook does with `stdin`, its input: keepFromHook, which deletes the
 * words kept for the session's last run before it keeps this run's. Input that names no session,
 * as when it can't be read, deletes every session's words: another session's command then says it
 * couldn't read its words, while words kept for an earlier run can never be read as this one's.
 * Never throws.
 */
export function keepFromStdin(
  stdin: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
  now: number,
): boolean {
  try {
    const dataDir = env.CLAUDE_PLUGIN_DATA;
    if (dataDir === undefined || !isAbsolute(dataDir)) return false;
    const raw = parsed(stdin)?.raw;
    const named =
      typeof raw === "object" && raw !== null && Object.hasOwn(raw, "session_id")
        ? sessionIdOf(Reflect.get(raw, "session_id"))
        : undefined;
    if (named === undefined) {
      dropAllTyped(dataDir);
      return false;
    }
    return keepFromHook(raw, env, now);
  } catch {
    return false;
  }
}
