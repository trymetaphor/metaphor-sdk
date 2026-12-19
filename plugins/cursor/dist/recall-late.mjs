// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   ../claude-code/src/prompt-wait.ts a37b06a563e233ec77fddd9f096762af8dd812fe
//   ../claude-code/src/recall-cache.ts aa50efe2498d7e0a2ec5a1b569fc0f52c9c0e0f3
//   ../claude-code/src/recall-late.ts 974ee10b98bea45c9d61edc4858993c3ffdb1a76

import { n as RECALL_CACHE_DIR } from "./recall.mjs";
import "./host.mjs";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomBytes } from "node:crypto";

// ../claude-code/src/recall-cache.ts
const GRANT_ID_FILE = "grant-id";
const CARRY_DIR = "carry";
const BRIEF_DIR = "brief";
const LATE_DIR = "late";
const HOOKS_DIR = "hooks";
/** Removes `path` whatever it is, link or folder, and never throws. */
function discard(path) {
	try {
		rmSync(path, {
			recursive: true,
			force: true
		});
	} catch {}
}
/**
* Removes every cached line, carried or brief, the hooks' counts, and the sign-in they belong
* to.
*/
function clearRecallContent(dataDir) {
	const root = join(dataDir, RECALL_CACHE_DIR);
	discard(join(root, CARRY_DIR));
	discard(join(root, BRIEF_DIR));
	discard(join(root, GRANT_ID_FILE));
	discard(join(root, HOOKS_DIR));
}
/** Removes a cache file or folder, never throwing. */
function removeCached(path) {
	discard(path);
}

// ../claude-code/src/prompt-wait.ts
/** When a prompt's recall stops waiting, from the hook process's start: at once. */
const PROMPT_DEADLINE_MS = 0;
/**
* The most the prompt hook waits for git to name the repo's remotes, from the process's start,
* when a deny or allow list names a remote (run.ts). Remotes not read by then deny the turn, for
* capture and recall alike. Git answers in a few milliseconds; this bounds one that hangs.
*/
const PROMPT_REMOTES_MS = 240;
/**
* What the hook keeps after its last wait: for writing the cache and its word to the background
* hook (recall-late.ts), and for its answer. Nothing it does then waits on the network or
* another process.
*/
const RESERVE_MS = 60;
/** The most time the prompt hook may take, from its process's start to its answer. */
const PROMPT_BUDGET_MS = Math.max(0, 240) + 60;

// ../claude-code/src/recall-late.ts
/** The suffix of the file holding the prompt hook's word on a session's last prompt. */
const TURN_SUFFIX = ".turn";
/**
* Stops the session's late recall and drops its verdict, or every session's without `session`.
* With its claim gone a late recall keeps nothing. Not part of clearRecallContent: a late recall
* clears the cache itself when its grant changes (useGrantId), and would end its own claim.
*/
function dropLate(dataDir, session) {
	const dir = join(dataDir, RECALL_CACHE_DIR, LATE_DIR);
	if (session === void 0) {
		removeCached(dir);
		return;
	}
	removeCached(join(dir, session));
	removeCached(join(dir, `${session}${TURN_SUFFIX}`));
}

export { clearRecallContent as n, dropLate as t };
//# sourceMappingURL=recall-late.mjs.map