// The one line a session's start may show the person about setup: that Metaphor isn't set up, that
// it can now do more, or that it is signed out. Claude Code shows a hook's `systemMessage` to the
// person and doesn't give it to the agent. Local files only: a session start waits on this.

import { lstatSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { agentSetup } from "./host.ts";
import { anyFile, OLDER_SIGNED_IN_FILE, signedIn, turnedOff } from "./policy.ts";
import { writeAtomic } from "./spool.ts";
import {
  CAPTURE_LOST_FILE,
  OLDER_RECALL_SIGNED_IN_FILE,
  RECALL_LOST_FILE,
  recallSignedIn,
  TOOLS_SIGNED_IN_FILE,
} from "./token-store.ts";
import { toolsOwner } from "./tools-owner.ts";

export { setupOffered } from "./setup-offered.ts";

/** What `/metaphor:setup` answers where it isn't offered, whatever was typed after it. */
export const NOT_OFFERED =
  "/metaphor:setup works only on macOS for now, so nothing has changed. To sign in here, run /mcp.";

/** Present once someone who had the plugin before setup was told of it. */
const OFFERED_FILE = "setup-offered";
/** Present once the person was told they are signed out, or signed out themselves. */
const SIGNED_OUT_TOLD_FILE = "signed-out-told";
/** Present once setup has signed the tools in on this machine. */
const SET_UP_FILE = "set-up";

export const notSetUpText = (): string =>
  `Metaphor isn't set up yet. Run ${agentSetup().command} to sign in.`;
export const newSetupText = (): string =>
  `Metaphor can now recall and save by itself. Run ${agentSetup().command} to see what it sends and turn it on.`;
export const signedOutText = (): string =>
  `Metaphor is signed out, so it isn't recalling or saving. Run ${agentSetup().command} to sign in again.`;

/** Said once when auto recall or auto capture is signed out and the memory tools are not. */
export const lostText = (uses: string): string =>
  `Metaphor is signed out of ${uses}. Run ${agentSetup().command} to sign in again.`;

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
  noteSignedIn(dataDir);
}

/** Drops what was noted of a sign-in that ended: it is not the one kept now. */
export function noteSignedIn(dataDir: string): void {
  for (const file of [SIGNED_OUT_TOLD_FILE, RECALL_LOST_FILE, CAPTURE_LOST_FILE]) {
    rmSync(join(dataDir, file), { force: true });
  }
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

/** The line about a use whose sign-in ended by itself, or undefined with none. */
function lostLine(dataDir: string): SetupLine | undefined {
  const uses = [
    ...(present(dataDir, RECALL_LOST_FILE) && !recallSignedIn(dataDir) ? ["auto recall"] : []),
    // Off too: a sender that died as it signed out may have left the note of the sign-in.
    ...(present(dataDir, CAPTURE_LOST_FILE) && (!signedIn(dataDir) || turnedOff(dataDir))
      ? ["auto capture"]
      : []),
  ];
  if (uses.length === 0) return undefined;
  return {
    line: lostText(uses.join(" and ")),
    done(shown) {
      if (!shown) return;
      for (const file of [RECALL_LOST_FILE, CAPTURE_LOST_FILE]) {
        rmSync(join(dataDir, file), { force: true });
      }
    },
  };
}

const once = (dataDir: string, line: string, file: string): SetupLine | undefined =>
  present(dataDir, file)
    ? undefined
    : {
        line,
        done(shown) {
          if (shown) writeAtomic(join(dataDir, file), "");
        },
      };

/** Whether someone was signed in here and nobody is now. */
function signedOutHere(dataDir: string): boolean {
  if (present(dataDir, TOOLS_SIGNED_IN_FILE)) return false;
  if (present(dataDir, SET_UP_FILE)) return true;
  // Signed in with an earlier version, whose sign-in isn't used any more.
  const older = [OLDER_SIGNED_IN_FILE, OLDER_RECALL_SIGNED_IN_FILE];
  return anyFile(dataDir, older) && !signedIn(dataDir) && !recallSignedIn(dataDir);
}

/**
 * The line that says so, until it has been said once or the person signed out themselves. It says
 * that recall and capture are off too, so with one of theirs lost as well there is one line, not two.
 */
export function signedOutLine(dataDir: string): SetupLine | undefined {
  const lost = lostLine(dataDir);
  const all = signedOutHere(dataDir)
    ? once(dataDir, signedOutText(), SIGNED_OUT_TOLD_FILE)
    : undefined;
  if (all === undefined) return lost;
  return {
    line: all.line,
    done(shown) {
      all.done(shown);
      lost?.done(shown);
    },
  };
}

/** The line for a session starting now, or undefined when there is nothing to say. */
export function setupLine(dataDir: string, pluginRoot: string): SetupLine | undefined {
  const line = signedOutLine(dataDir);
  if (line !== undefined || present(dataDir, TOOLS_SIGNED_IN_FILE) || signedOutHere(dataDir)) {
    return line;
  }
  if (
    toolsOwner(dataDir, pluginRoot) === "claude" ||
    signedIn(dataDir) ||
    recallSignedIn(dataDir)
  ) {
    return once(dataDir, newSetupText(), OFFERED_FILE);
  }
  // Signed out by hand before ever setting up: they know.
  if (present(dataDir, SIGNED_OUT_TOLD_FILE)) return undefined;
  return { line: notSetUpText(), done: () => {} };
}
