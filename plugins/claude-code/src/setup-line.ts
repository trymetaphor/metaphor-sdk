// The one line a session's start may show the person about setup: that Metaphor isn't set up, that
// it can now do more, or that it is signed out. Claude Code shows a hook's `systemMessage` to the
// person and doesn't give it to the agent. Local files only: a session start waits on this.

import { lstatSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { anyFile, OLDER_SIGNED_IN_FILE, signedIn } from "./policy.ts";
import { writeAtomic } from "./spool.ts";
import {
  OLDER_RECALL_SIGNED_IN_FILE,
  recallSignedIn,
  TOOLS_SIGNED_IN_FILE,
} from "./token-store.ts";
import { toolsOwner } from "./tools-owner.ts";

/**
 * Whether the plugin offers setup here: on macOS only, for now. Elsewhere the plugin can't always
 * tell which windows started after setup, and Claude Code hasn't been seen to run the tools' helper.
 */
export const setupOffered = (platform: NodeJS.Platform = process.platform): boolean =>
  platform === "darwin";

/** What `/metaphor:setup` answers where it isn't offered, whatever was typed after it. */
export const NOT_OFFERED =
  "/metaphor:setup works only on macOS for now, so nothing has changed. To sign in here, run /mcp.";

/** Present once someone who had the plugin before setup was told of it. */
const OFFERED_FILE = "setup-offered";
/** Present once the person was told they are signed out, or signed out themselves. */
const SIGNED_OUT_TOLD_FILE = "signed-out-told";
/** Present once setup has signed the tools in on this machine. */
const SET_UP_FILE = "set-up";

export const NOT_SET_UP = "Metaphor isn't set up yet. Run /metaphor:setup to sign in.";
export const NEW_SETUP =
  "Metaphor can now recall and save by itself. Run /metaphor:setup to see what it sends and turn it on.";
export const SIGNED_OUT =
  "Metaphor is signed out, so it isn't recalling or saving. Run /metaphor:setup to sign in again.";

const present = (dataDir: string, name: string): boolean => {
  try {
    return lstatSync(join(dataDir, name)).isFile();
  } catch {
    return false;
  }
};

/** Notes that setup signed this machine in, so a later sign-out is told of, once. */
export function noteSetUp(dataDir: string): void {
  writeAtomic(join(dataDir, SET_UP_FILE), "");
  rmSync(join(dataDir, SIGNED_OUT_TOLD_FILE), { force: true });
}

/** Notes that the person signed out themselves, so no session tells them they are. */
export function noteSignedOut(dataDir: string): void {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  writeAtomic(join(dataDir, SIGNED_OUT_TOLD_FILE), "");
}

export interface SetupLine {
  readonly line: string;
  /** Called once the line is out, or failed to go out. */
  readonly done: (shown: boolean) => void;
}

/** The line for a session starting now, or undefined when there is nothing to say. */
export function setupLine(dataDir: string, pluginRoot: string): SetupLine | undefined {
  const once = (line: string, file: string): SetupLine | undefined =>
    present(dataDir, file)
      ? undefined
      : {
          line,
          done(shown) {
            if (shown) writeAtomic(join(dataDir, file), "");
          },
        };
  if (present(dataDir, TOOLS_SIGNED_IN_FILE)) return undefined;
  if (present(dataDir, SET_UP_FILE)) return once(SIGNED_OUT, SIGNED_OUT_TOLD_FILE);
  // Signed in with an earlier version, whose sign-in isn't used any more.
  const older = [OLDER_SIGNED_IN_FILE, OLDER_RECALL_SIGNED_IN_FILE];
  if (anyFile(dataDir, older) && !signedIn(dataDir) && !recallSignedIn(dataDir)) {
    return once(SIGNED_OUT, SIGNED_OUT_TOLD_FILE);
  }
  if (
    toolsOwner(dataDir, pluginRoot) === "claude" ||
    signedIn(dataDir) ||
    recallSignedIn(dataDir)
  ) {
    return once(NEW_SETUP, OFFERED_FILE);
  }
  // Signed out by hand before ever setting up: they know.
  if (present(dataDir, SIGNED_OUT_TOLD_FILE)) return undefined;
  return { line: NOT_SET_UP, done: () => {} };
}
