// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/prompt-wait.ts a37b06a563e233ec77fddd9f096762af8dd812fe
//   src/recall-cache.ts 2c69311098bed163158f8ed4d269415da5ecd33e
//   src/recall-late.ts 7c337cf25ea4c52c4c7799970675ae9d120b07ee

import { A as cutLine, C as signInNow, T as stillSignedIn, _t as madeCacheDir, gt as discardCached, ht as discard, j as fitLines, k as writeWhole, mt as cacheDir, o as ask, vt as posix, y as recallOn, yt as readChecked } from "./recall.mjs";
import { join } from "node:path";
import { closeSync, constants, fstatSync, ftruncateSync, linkSync, lstatSync, openSync, readdirSync, renameSync, writeSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";

// src/recall-cache.ts
const GRANT_ID_FILE = "grant-id";
const CARRY_DIR = "carry";
const BRIEF_DIR = "brief";
const LATE_DIR = "late";
const FORGOT_FILE = "forgot-at";
const HOOKS_DIR = "hooks";
const BRIEF_FAILED_FILE = "failed";
const SAYS_WHY_FILE = "says-why";
/** How long a late recall's lines wait for the next prompt. Older ones no longer bear on it. */
const CARRY_TTL_MS = 6e5;
/** How long a brief is shown without a newer one. The refresher replaces it each session. */
const BRIEF_TTL_MS = 6048e5;
/** The largest cache file read. A recall block is at most 1,600 characters. */
const MAX_CACHE_FILE_BYTES = 16384;
/** The most lines a cache file may hold, and the longest line. */
const MAX_CACHED_LINES = 40;
const MAX_LINE_CHARS = 2e3;
/** The most characters of lines kept: well over a block's, and within a file's bytes in any script. */
const MAX_CACHED_CHARS = 5e3;
/** What is kept of `lines`: long ones cut short, never left out while a later one is kept. */
const cachedLines = (lines) => fitLines(lines.slice(0, 40).map((line) => cutLine(line, MAX_LINE_CHARS)), MAX_CACHED_CHARS);
const ID_CHARS = 32;
const ID = /^[0-9a-f]{32}$/;
const SESSION$1 = /^[A-Za-z0-9_-]{1,128}$/;
const digest = (text) => createHash("sha256").update(text, "utf8").digest("hex").slice(0, 32);
/**
* The ID of the sign-in `grant` is: the same through every refresh of it, new with each sign-in.
* It names no person; the server's account and space stand behind the sign-in.
*/
function grantIdOf(grant) {
	return digest(`${grant.origin}\n${grant.clientId}\n${grant.grantedAt}`);
}
/** The text of the file at `path` when it passes every check. readChecked says what is removed. */
const readSafe = (path, platform) => readChecked(path, MAX_CACHE_FILE_BYTES, platform);
/** The text of `name` in the folder `parts` down from the cache's, each on the way checked. */
function readCached(dataDir, parts, name, platform = process.platform) {
	const dir = cacheDir(dataDir, parts, platform);
	return dir === void 0 ? void 0 : readSafe(join(dir, name), platform);
}
/** Writes `value` to `name` in `dir` whole, owner-only. False when it could not be written. */
function writeSafe(dir, name, value) {
	const text = JSON.stringify(value);
	if (Buffer.byteLength(text, "utf8") > 16384) return false;
	try {
		writeWhole(join(dir, name), text);
		return true;
	} catch {
		return false;
	}
}
/** The memory lines in `raw`, or undefined when it is not a list of them within the limits. */
function linesIn(raw) {
	if (!Array.isArray(raw) || raw.length > 40) return void 0;
	const lines = [];
	for (const each of raw) {
		if (typeof each !== "string" || !each.startsWith("- ") || each.length > 2e3) return;
		lines.push(each);
	}
	return lines;
}
/** Parses `text` as an object, or undefined. */
function objectOf(text) {
	if (text === void 0) return void 0;
	try {
		const raw = JSON.parse(text);
		return typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw : void 0;
	} catch {
		return;
	}
}
/** Whether `at` is a time in the last `ttl` milliseconds before `now`. */
function inDate(at, now, ttl) {
	return typeof at === "number" && Number.isFinite(at) && at <= now && now - at < ttl;
}
/** The sign-in the cached lines were fetched with, or undefined when none is noted. */
function currentGrantId(dataDir, platform = process.platform) {
	const text = readCached(dataDir, [], GRANT_ID_FILE, platform)?.trim();
	if (text === void 0) return void 0;
	if (ID.test(text)) return text;
	discardCached(dataDir, [], GRANT_ID_FILE, platform);
}
/**
* Notes `gid` as the sign-in the cache serves. A different one first removes every line kept
* for the last, so one sign-in never sees what another fetched.
*/
function useGrantId(dataDir, gid, platform = process.platform) {
	if (!ID.test(gid)) return false;
	if (currentGrantId(dataDir, platform) === gid) return true;
	clearRecallContent(dataDir);
	const dir = madeCacheDir(dataDir, [], platform);
	return dir !== void 0 && writeCacheText(dir, "grant-id", gid);
}
/**
* Notes `gid` as the sign-in the cache serves only when none is noted: for a sign-in a release
* before left un-noted, so its lines are kept again without a new `recall allow`. The caller has
* just read that sign-in from the store. Moving the cache from one sign-in to another stays with
* `recall allow` (useGrantId): the note is linked into place whole, so a sign-in noted first,
* even a moment before, is never replaced (EEXIST), and one noted after clears this one
* (useGrantId). True when the cache serves `gid` after the call.
*/
function noteFirstGrantId(dataDir, gid, platform = process.platform) {
	if (!ID.test(gid)) return false;
	const noted = currentGrantId(dataDir, platform);
	if (noted !== void 0) return noted === gid;
	const dir = madeCacheDir(dataDir, [], platform);
	if (dir === void 0) return false;
	const temp = `${GRANT_ID_FILE}.${randomBytes(6).toString("hex")}.tmp`;
	if (!writeCacheText(dir, temp, gid)) return false;
	try {
		linkSync(join(dir, temp), join(dir, GRANT_ID_FILE));
	} catch {} finally {
		discard(join(dir, temp));
	}
	return currentGrantId(dataDir, platform) === gid;
}
/** The names in the folder `path`, or none when it can't be read. */
function namesIn(path) {
	try {
		return readdirSync(path);
	} catch {
		return [];
	}
}
/**
* Removes every cached line, carried or brief, the hooks' counts, and the sign-in they belong
* to. With `keepSignIn`, after a forget or an erase under the same sign-in, the sign-in stays
* noted, and what its server reads: only `recall allow` notes a sign-in, and a brief is kept only
* for the one noted (putBrief), so the next brief fetched is kept.
*/
function clearRecallContent(dataDir, keepSignIn = false) {
	const root = cacheDir(dataDir);
	if (root === void 0) return;
	discard(join(root, CARRY_DIR));
	discard(join(root, BRIEF_DIR));
	if (!keepSignIn) {
		discard(join(root, GRANT_ID_FILE));
		for (const name of namesIn(root)) if (name.startsWith(`${"grant-id"}.`) && name.endsWith(".tmp")) discard(join(root, name));
		discard(join(root, SAYS_WHY_FILE));
	}
	discard(join(root, HOOKS_DIR));
}
/** Whether no line, carried or brief, and no note of whose they are is kept, as after a clear. */
function recallContentGone(dataDir) {
	const root = cacheDir(dataDir);
	if (root === void 0) return true;
	return [
		CARRY_DIR,
		BRIEF_DIR,
		GRANT_ID_FILE
	].every((name) => lstatSync(join(root, name), { throwIfNoEntry: false }) === void 0);
}
/**
* A mark's form: the time it was made, a point and 20 random digits. A release before wrote the
* time alone, and still reads the whole as a time, so one that runs beside this one, in a session
* opened before an update, goes on seeing this one's forgets.
*/
const MARK = /^\d{1,16}(?:\.\d{20})?$/;
const isMark = (text) => text !== void 0 && MARK.test(text);
/** The mark kept now, or undefined when there is none or it can't be read. */
function markNow(dataDir, platform) {
	const text = readCached(dataDir, [], FORGOT_FILE, platform);
	return isMark(text) ? text : void 0;
}
/** Writes a new mark in place of any other. When it can't be written, any other stays. */
function writeMark(dataDir, platform, durable) {
	const dir = madeCacheDir(dataDir, [], platform);
	if (dir === void 0) return void 0;
	const random = randomBytes(8).readBigUInt64BE().toString().padStart(20, "0");
	const mark = `${Date.now()}.${random}`;
	return isMark(mark) && writeCacheText(dir, "forgot-at", mark, durable) ? mark : void 0;
}
/**
* Leaves what it can in the cache folder `dir` for a forget whose mark can't be written, to read
* as a forget to all that began before.
*
* It deletes no mark, even one it can't change: 0.1.6, in a session opened before an update, reads
* a missing mark as nothing forgotten, and so would miss the earlier forget that left it.
*/
function markUnwritten(dir, platform) {
	const path = join(dir, FORGOT_FILE);
	const note = join(dir, GRANT_ID_FILE);
	if (spoilMark(path, note)) return;
	const temp = join(dir, `${GRANT_ID_FILE}.${randomBytes(6).toString("hex")}.tmp`);
	try {
		const stat = lstatSync(note);
		if (!stat.isFile() || stat.size !== ID_CHARS) return;
		if (posix(platform) && (stat.mode & 63) !== 0) return;
		linkSync(note, temp);
		renameSync(temp, path);
	} catch {} finally {
		discard(temp);
	}
}
/**
* Leaves a file at `path` that no release reads as a mark or a time. False when it can't.
*
* One byte is written over, which a full disk still takes where it refuses a new or longer file,
* as APFS does. With no byte to write over, the file is made one zero byte long without writing
* data, which some full disks still take. Neither ever leaves a mark empty on the way, which
* 0.1.6 reads as the time 0. The sign-in's own `note` is left alone, linked here by an earlier
* forget (markUnwritten). The two are compared by inode, not by a count of names, which another
* process's new mark lowers between the open and the write.
*/
function spoilMark(path, note) {
	const flags = constants.O_RDWR | constants.O_CREAT;
	const safely = (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0);
	try {
		const fd = openSync(path, flags | safely, 384);
		try {
			const { ino, size } = fstatSync(fd);
			if (lstatSync(note, { throwIfNoEntry: false })?.ino === ino) return false;
			try {
				writeSync(fd, "x", 0);
			} catch {
				ftruncateSync(fd, size + 1);
			}
		} finally {
			closeSync(fd);
		}
		return true;
	} catch {
		return false;
	}
}
/**
* Notes that the person forgot something, or was erased. What began before then, in any process,
* may hold it, so it keeps and shows nothing (forgotSince). Called once the server has done it.
*/
function noteForget(dataDir, platform = process.platform) {
	if (writeMark(dataDir, platform, true) !== void 0) return;
	const dir = cacheDir(dataDir, [], platform);
	if (dir !== void 0) markUnwritten(dir, platform);
}
/**
* The mark something that begins now is held to, read before it asks the server or takes a kept
* line. One that is missing or can't be read is made anew, so it counts as a forget for all that
* began before. Undefined when none can be made: then nothing is kept or shown.
*/
function forgetMark(dataDir, platform = process.platform) {
	return markNow(dataDir, platform) ?? writeMark(dataDir, platform, false);
}
/** Whether the person forgot something, or was erased, since `mark` was read (forgetMark). */
function forgotSince(dataDir, mark, platform = process.platform) {
	return mark === void 0 || markNow(dataDir, platform) !== mark;
}
/**
* Whether `raw`, a kept file, holds lines fetched before the last forget or erase. One kept by a
* release before names no mark, and counts as such.
*/
function keptBeforeForget(raw, dataDir, platform) {
	const mark = Reflect.get(raw, "mark");
	return typeof mark !== "string" || !isMark(mark) || forgotSince(dataDir, mark, platform);
}
/**
* Keeps `lines`, a late recall's answer, for `session`'s next prompt. `mark` was read before the
* recall asked: a forget since then leaves them never shown, even if this process dies here.
*/
function putCarry(dataDir, session, gid, lines, now, mark, platform = process.platform) {
	if (!SESSION$1.test(session) || !ID.test(gid)) return false;
	const kept = linesIn(cachedLines(lines));
	if (kept === void 0 || kept.length === 0) return false;
	const dir = madeCacheDir(dataDir, [CARRY_DIR], platform);
	return dir !== void 0 && writeSafe(dir, `${session}.json`, {
		gid,
		at: now,
		mark,
		lines: kept
	});
}
/**
* The lines a late recall kept for `session`, once: the file is deleted as it is read. Lines from
* another sign-in, from before a forget, or older than CARRY_TTL_MS, are read as none.
*/
function takeCarry(dataDir, session, now, platform = process.platform) {
	if (!SESSION$1.test(session)) return [];
	const dir = cacheDir(dataDir, [CARRY_DIR], platform);
	if (dir === void 0) return [];
	const path = join(dir, `${session}.json`);
	const raw = objectOf(readSafe(path, platform));
	discard(path);
	if (raw === void 0 || keptBeforeForget(raw, dataDir, platform)) return [];
	const gid = Reflect.get(raw, "gid");
	if (typeof gid !== "string" || gid !== currentGrantId(dataDir, platform)) return [];
	if (!inDate(Reflect.get(raw, "at"), now, 6e5)) return [];
	return linesIn(Reflect.get(raw, "lines")) ?? [];
}
/** Removes `session`'s carried lines, as its end does. */
function dropCarry(dataDir, session) {
	if (!SESSION$1.test(session)) return;
	discardCached(dataDir, [CARRY_DIR], `${session}.json`);
}
/**
* Keeps `lines` as the brief for the sign-in `gid`, and clears a failed fetch's note. Only while
* the cache serves `gid`: a brief never notes a sign-in, so a fetch under an earlier one never
* takes the cache back from a newer. `recall allow` notes the sign-in (useGrantId). `mark` was read
* before the fetch asked, as putCarry's.
*/
function putBrief(dataDir, gid, lines, now, mark, platform = process.platform) {
	if (!ID.test(gid)) return false;
	if (currentGrantId(dataDir, platform) !== gid) return false;
	const kept = linesIn(cachedLines(lines));
	if (kept === void 0) return false;
	const dir = madeCacheDir(dataDir, [BRIEF_DIR], platform);
	if (dir === void 0) return false;
	discard(join(dir, gid));
	if (!writeSafe(dir, `${gid}.json`, {
		at: now,
		mark,
		lines: kept
	})) return false;
	discard(join(dir, BRIEF_FAILED_FILE));
	return true;
}
/**
* Deletes every brief kept. For a machine signed out of recall, where none is shown again: an
* update can sign it out with no command that clears them.
*/
function dropBriefs(dataDir) {
	const root = cacheDir(dataDir);
	if (root !== void 0) discard(join(root, BRIEF_DIR));
}
/**
* The brief under the noted sign-in, or undefined when it is missing, old, bad or from before a
* forget.
*/
function readBrief(dataDir, now, platform = process.platform) {
	const gid = currentGrantId(dataDir, platform);
	if (gid === void 0) return void 0;
	const dir = cacheDir(dataDir, [BRIEF_DIR], platform);
	if (dir === void 0) return void 0;
	const path = join(dir, `${gid}.json`);
	const raw = objectOf(readSafe(path, platform));
	if (raw === void 0 || keptBeforeForget(raw, dataDir, platform)) {
		discard(path);
		return;
	}
	const lines = linesIn(Reflect.get(raw, "lines"));
	const at = Reflect.get(raw, "at");
	if (lines === void 0 || typeof at !== "number" || !inDate(at, now, 6048e5)) {
		discard(path);
		return;
	}
	return {
		lines,
		at
	};
}
/** Notes that a brief fetch failed at `now`. A later brief kept clears it (putBrief). */
function noteBriefFailed(dataDir, now, platform = process.platform) {
	const dir = madeCacheDir(dataDir, [BRIEF_DIR], platform);
	if (dir !== void 0) writeSafe(dir, BRIEF_FAILED_FILE, { at: now });
}
/** When the last brief fetch failed, if one did since a brief was last kept. */
function briefFailedAt(dataDir, now, platform = process.platform) {
	const text = readCached(dataDir, [BRIEF_DIR], BRIEF_FAILED_FILE, platform);
	const at = Reflect.get(objectOf(text) ?? {}, "at");
	if (!inDate(at, now, 6048e5)) {
		discardCached(dataDir, [BRIEF_DIR], BRIEF_FAILED_FILE, platform);
		return;
	}
	return typeof at === "number" ? at : void 0;
}
/**
* Notes whether the sign-in's server reads why a session start added nothing: the `empty` and
* `uncached` hook outcomes, which a server from before them counts as dropped. Its brief says so.
*/
function noteSaysWhy(dataDir, says, platform = process.platform) {
	if (!says) {
		discardCached(dataDir, [], SAYS_WHY_FILE, platform);
		return;
	}
	const dir = madeCacheDir(dataDir, [], platform);
	if (dir !== void 0) writeCacheText(dir, SAYS_WHY_FILE, "1");
}
/** Whether the sign-in's server was last seen reading `empty` and `uncached` (noteSaysWhy). */
function saysWhy(dataDir, platform = process.platform) {
	return readCached(dataDir, [], SAYS_WHY_FILE, platform)?.trim() === "1";
}
/** The late recall folder for a session's token, made and checked, or undefined. */
function lateDir(dataDir, platform = process.platform) {
	return madeCacheDir(dataDir, [LATE_DIR], platform);
}
/** The folder of the hooks' counts (hook-stats.ts), made and checked, or undefined. */
function hooksDir(dataDir, platform = process.platform) {
	return madeCacheDir(dataDir, [HOOKS_DIR], platform);
}
/** Reads a small cache file safely: what late recall's token check uses. */
function readCacheText(path, platform = process.platform) {
	return readSafe(path, platform);
}
/** Writes a small cache file whole, owner-only. `durable` as writeWhole's. */
function writeCacheText(dir, name, text, durable = true) {
	try {
		writeWhole(join(dir, name), text, durable);
		return true;
	} catch {
		return false;
	}
}
/** Removes a cache file or folder, never throwing. */
function removeCached(path) {
	discard(path);
}

// src/prompt-wait.ts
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

// src/recall-late.ts
/** The longest a late recall runs. */
const LATE_MAX_MS = 18e4;
/** How often a late recall checks it is still the session's newest. */
const LATE_CHECK_MS = 200;
/**
* How long the background hook waits for the prompt hook's word on its turn: the prompt hook's
* budget, and room for a loaded machine.
*/
const VERDICT_WAIT_MS = 300 + 700;
/** How often the background hook looks for that word. */
const VERDICT_POLL_MS = 20;
const SESSION = /^[A-Za-z0-9_-]{1,128}$/;
const TOKEN = /^[0-9a-f]{32}$/;
const TURN = /^[A-Za-z0-9_-]{1,128}$/;
/** The suffix of the file holding the prompt hook's word on a session's last prompt. */
const TURN_SUFFIX = ".turn";
/** A new late recall token: 32 random hex digits, also its recall's Idempotency-Key. */
function newLateToken() {
	return randomBytes(16).toString("hex");
}
/**
* Makes `token` the session's newest late recall, so any older one stops. Undefined when the
* folder can't be used or the token is not one. The token is not named for any turn until
* noteTurn writes it.
*/
function claimLate(dataDir, session, token = newLateToken()) {
	if (!SESSION.test(session) || !TOKEN.test(token)) return void 0;
	const dir = lateDir(dataDir);
	if (dir === void 0) return void 0;
	return writeCacheText(dir, session, token, false) ? token : void 0;
}
/**
* Stops the session's late recall and drops its verdict, or every session's without `session`.
* With its claim gone a late recall keeps nothing. Not part of clearRecallContent: a late recall
* keeps lines only for the sign-in the cache serves, and would end its own claim.
*/
function dropLate(dataDir, session) {
	if (session === void 0) {
		discardCached(dataDir, [], LATE_DIR);
		return;
	}
	discardCached(dataDir, [LATE_DIR], session);
	discardCached(dataDir, [LATE_DIR], `${session}${TURN_SUFFIX}`);
}
/**
* Clears every cached memory line after the person forgot something, and stops every late recall
* and brief fetch under way, so nothing forgotten is added again from the cache. The sign-in stays
* noted, so the next brief fetched is kept (putBrief). The mark goes first: from then on, lines
* kept before it are never shown, even any the clearing can't delete. Only when no new mark can
* be written, and the last can be neither spoiled nor replaced by the sign-in's note
* (markUnwritten), can lines the clearing didn't delete still be shown.
*/
function forgotten(dataDir) {
	noteForget(dataDir);
	dropLate(dataDir);
	clearRecallContent(dataDir, true);
}
/**
* Runs `forget`, a command that has the server forget something, with the cache cleared before
* it, so one that fails part way leaves nothing it meant to remove, and again after it: a fetch
* begun in between may have been answered before the server forgot. `forget` calls `onForgot` each
* time the server has forgotten a part, so what was fetched before then is not shown while it
* goes on, nor after it is stopped.
*/
async function clearedAround(dataDir, forget) {
	const onForgot = () => forgotten(dataDir);
	onForgot();
	try {
		return await forget(onForgot);
	} finally {
		onForgot();
	}
}
/**
* The server said the person behind the sign-in `gid` was erased: every line kept for them goes,
* every late recall stops, and a fetch that began before now, in this process or another, keeps
* nothing (forgotSince), as after a forget. Nothing is done while the cache serves another
* sign-in: its lines are not the erased person's. With none noted, as a release before left it,
* everything goes, since the lines may be theirs.
*/
function erased(dataDir, gid) {
	const noted = currentGrantId(dataDir);
	if (noted !== void 0 && noted !== gid) return;
	forgotten(dataDir);
}
/**
* What a prompt's recall needs so it never adds lines that went, or another account's: an erased
* answer clears the cache (erased), and a forget, an erase or another sign-in since now, in any
* session, leaves the prompt adding nothing. Every host's prompt hook passes it to recallWith or
* recallFor, and calls it before it takes the lines carried to the prompt. `recall allow` notes
* the new sign-in before it keeps it (recall-command.ts), so the note says of a change first.
*/
function eraseChecks(dataDir) {
	const mark = recallOn(dataDir) ? forgetMark(dataDir) : void 0;
	const noted = currentGrantId(dataDir);
	return {
		onErased: (grant) => erased(dataDir, grantIdOf(grant)),
		overtaken: (asked) => {
			if (forgotSince(dataDir, mark)) return true;
			const now = currentGrantId(dataDir);
			if (asked !== void 0 && now !== void 0 && now !== grantIdOf(asked)) return true;
			if (now === noted) return false;
			return noted !== void 0 || asked === void 0;
		}
	};
}
/** Leaves the prompt hook's word on `turn` for its background hook. False when it couldn't. */
function noteTurn(dataDir, session, turn, verdict) {
	if (!SESSION.test(session) || !TURN.test(turn)) return false;
	if (verdict.token !== void 0 && !TOKEN.test(verdict.token)) return false;
	const dir = lateDir(dataDir);
	if (dir === void 0) return false;
	const text = `${turn} ${verdict.token ?? "-"} ${verdict.refresh ? "refresh" : "-"}`;
	return writeCacheText(dir, `${session}${TURN_SUFFIX}`, text, false);
}
/** The word on `turn` in `text`, or undefined when `text` is about another turn or not a word. */
function verdictOf(text, turn) {
	const [named, token, refresh, ...rest] = text.trim().split(" ");
	if (rest.length > 0 || named !== turn) return void 0;
	if (token === void 0 || token !== "-" && !TOKEN.test(token)) return void 0;
	if (refresh !== "refresh" && refresh !== "-") return void 0;
	return {
		token: token === "-" ? void 0 : token,
		refresh: refresh === "refresh"
	};
}
/**
* Waits for the prompt hook's word on `turn`, for VERDICT_WAIT_MS at most. Undefined when none
* came: the prompt hook didn't run recall, or ended before it could say. Never throws.
*/
async function awaitVerdict(dataDir, session, turn, wait = {}) {
	if (!SESSION.test(session) || !TURN.test(turn)) return void 0;
	if (lateDir(dataDir) === void 0) return void 0;
	const until = performance.now() + (wait.waitMs ?? VERDICT_WAIT_MS);
	const poll = wait.pollMs ?? 20;
	for (;;) {
		const text = readCached(dataDir, [LATE_DIR], `${session}${TURN_SUFFIX}`);
		const verdict = text === void 0 ? void 0 : verdictOf(text, turn);
		if (verdict !== void 0) return verdict;
		const left = until - performance.now();
		if (left <= 0) return void 0;
		await new Promise((resolve) => setTimeout(resolve, Math.min(poll, left)));
	}
}
/**
* Asks `request.question` and keeps what comes back for the session's next prompt, while it is
* the session's newest late recall and recall is still on and allowed there. Never throws.
*/
async function runLate(request, context) {
	const { dataDir } = context;
	const clock = context.clock ?? Date.now;
	if (lateDir(dataDir) === void 0) return "failed";
	const mark = forgetMark(dataDir);
	if (mark === void 0) return "failed";
	const mine = () => readCached(dataDir, [LATE_DIR], request.session)?.trim() === request.token;
	if (!mine()) return "replaced";
	const on = () => recallOn(dataDir) && context.allowed();
	const replaced = new AbortController();
	const late = AbortSignal.timeout(context.maxMs ?? 18e4);
	const timer = setInterval(() => {
		if (!mine()) replaced.abort();
	}, context.checkMs ?? 200);
	try {
		if (!on()) return "off";
		const signal = AbortSignal.any([replaced.signal, late]);
		const got = await ask(request.question, {
			...context,
			now: clock(),
			requestKey: request.token,
			mayAsk: () => on() && mine()
		}, signal, late);
		if (got.kind === "failed" && got.erasedUnder !== void 0) {
			erased(dataDir, grantIdOf(got.erasedUnder));
			return "failed";
		}
		if (!mine()) return "replaced";
		if (!on()) return "off";
		if (got.kind !== "answered") return "failed";
		if (got.lines.length === 0) return "nothing";
		if (!await stillSignedIn(context, got.grant)) return "replaced";
		const gid = grantIdOf(got.grant);
		if (!noteFirstGrantId(dataDir, gid)) return "replaced";
		const kept = putCarry(dataDir, request.session, gid, got.lines, clock(), mark);
		if (!recallOn(dataDir)) {
			clearRecallContent(dataDir);
			return "off";
		}
		if (!on()) {
			dropCarry(dataDir, request.session);
			return "off";
		}
		if (forgotSince(dataDir, mark)) {
			dropCarry(dataDir, request.session);
			return "replaced";
		}
		if (!mine()) {
			dropCarry(dataDir, request.session);
			return "replaced";
		}
		if (await signInNow(context, got.grant) === "other") {
			if (currentGrantId(dataDir) === gid) clearRecallContent(dataDir);
			else dropCarry(dataDir, request.session);
			return "replaced";
		}
		return kept ? "kept" : "failed";
	} catch {
		return "failed";
	} finally {
		clearInterval(timer);
		if (mine()) discardCached(dataDir, [LATE_DIR], request.session);
	}
}

export { saysWhy as A, noteFirstGrantId as C, readCacheText as D, readBrief as E, useGrantId as M, recallContentGone as O, noteBriefFailed as S, putBrief as T, dropCarry as _, eraseChecks as a, grantIdOf as b, newLateToken as c, HOOKS_DIR as d, LATE_DIR as f, dropBriefs as g, currentGrantId as h, dropLate as i, takeCarry as j, removeCached as k, noteTurn as l, clearRecallContent as m, claimLate as n, erased as o, briefFailedAt as p, clearedAround as r, forgotten as s, awaitVerdict as t, runLate as u, forgetMark as v, noteSaysWhy as w, hooksDir as x, forgotSince as y };
//# sourceMappingURL=recall-late.mjs.map