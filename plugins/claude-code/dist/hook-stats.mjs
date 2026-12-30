// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/hook-stats.ts 71d0d10ae731ce883b5f256fa6cf17805fdb9a71

import { Et as hookStatsHeader, Tt as hookRunOf, _t as RECALL_CACHE_DIR } from "./recall.mjs";
import { D as removeCached, E as readCacheText, O as saysWhy, b as hooksDir, d as HOOKS_DIR } from "./recall-late.mjs";
import { join } from "node:path";
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, renameSync, writeSync } from "node:fs";
import { randomBytes } from "node:crypto";

// src/hook-stats.ts
const RUNS_FILE = "runs.log";
const SENDING = ".sending";
/**
* The log stops taking runs here: about 200 of the longest. Past it, each run adds only the
* line DROPPED, so the next recall can say how many were lost.
*/
const MAX_RUNS_BYTES = 10240;
/** The log takes nothing more past this, below the most a cache file may hold (16 KB). */
const MAX_LOG_BYTES = 15360;
/** The line that counts one run the log had no room for. */
const DROPPED = "d";
/**
* A log taken aside is read and deleted within milliseconds. One older than this was left by a
* hook that died in between, and is removed unsent.
*/
const STALE_SENDING_MS = 6e4;
/** O_NONBLOCK, so a FIFO put where the log should be fails at once instead of hanging a hook. */
const NONBLOCK = constants.O_NONBLOCK ?? 0;
/** The line of `run`, or undefined if it isn't a run. */
function lineOf(run) {
	const checked = hookRunOf([
		run.hook,
		run.outcome,
		run.ms,
		run.lines,
		run.chars
	]);
	if (checked === void 0) return void 0;
	return `${checked.hook} ${checked.outcome} ${checked.ms} ${checked.lines} ${checked.chars}\n`;
}
/** A count as a run holds it: a whole number of milliseconds or characters. */
function wholeOf(value) {
	return Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}
/** Adds `run` to the log. Never throws: a run that can't be written is lost. */
function recordHookRun(dataDir, run, platform = process.platform) {
	try {
		const line = lineOf(run);
		if (line === void 0) return;
		const dir = hooksDir(dataDir, platform);
		if (dir === void 0) return;
		const fd = openSync(join(dir, RUNS_FILE), constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | NONBLOCK | (constants.O_NOFOLLOW ?? 0), 384);
		try {
			const stat = fstatSync(fd);
			if (!stat.isFile() || stat.size >= 15360) return;
			writeSync(fd, stat.size >= 10240 ? `${DROPPED}\n` : line);
		} finally {
			closeSync(fd);
		}
	} catch {}
}
/** The runs and the dropped count in a log's text. A line of any other shape is dropped. */
function runsIn(text) {
	const runs = [];
	let dropped = 0;
	for (const line of text.split("\n")) {
		if (line === "") continue;
		const [hook, outcome, ms, lines, chars, ...rest] = line.split(" ");
		const number = (field) => field !== void 0 && /^\d{1,7}$/.test(field) ? Number(field) : void 0;
		const run = rest.length === 0 ? hookRunOf([
			hook,
			outcome,
			number(ms),
			number(lines),
			number(chars)
		]) : void 0;
		if (run === void 0) dropped += 1;
		else runs.push(run);
	}
	return {
		runs,
		dropped
	};
}
/**
* Takes the log aside and returns the header that carries it, or undefined when there is
* nothing to send. The log is gone once this returns, sent or not. Never throws.
*/
function takeHookStats(dataDir, client, version, platform = process.platform) {
	try {
		try {
			lstatSync(join(dataDir, RECALL_CACHE_DIR, HOOKS_DIR, RUNS_FILE));
		} catch {
			return;
		}
		const dir = hooksDir(dataDir, platform);
		if (dir === void 0) return void 0;
		dropStale(dir);
		const taken = join(dir, `${randomBytes(6).toString("hex")}${SENDING}`);
		try {
			renameSync(join(dir, RUNS_FILE), taken);
		} catch {
			return;
		}
		const text = readCacheText(taken, platform);
		removeCached(taken);
		if (text === void 0) return void 0;
		const { runs, dropped } = runsIn(text);
		const sent = saysWhy(dataDir, platform) ? runs : runs.map(toldNothing);
		return hookStatsHeader({
			client,
			version,
			dropped,
			runs: sent
		});
	} catch {
		return;
	}
}
/**
* A run as a server from before `empty` and `uncached` reads it: either one is `nothing`, which
* it has always read, where it would otherwise count the run as dropped. Only a server whose last
* brief said it reads them (saysWhy, brief.ts) is sent them.
*/
function toldNothing(run) {
	return run.outcome === "empty" || run.outcome === "uncached" ? {
		...run,
		outcome: "nothing"
	} : run;
}
/** Removes logs taken aside by hooks that died before sending them. Never throws. */
function dropStale(dir) {
	try {
		const now = Date.now();
		for (const name of readdirSync(dir)) {
			if (!name.endsWith(SENDING)) continue;
			const path = join(dir, name);
			try {
				if (now - lstatSync(path).ctimeMs > 6e4) removeCached(path);
			} catch {}
		}
	} catch {}
}

export { takeHookStats as n, wholeOf as r, recordHookRun as t };
//# sourceMappingURL=hook-stats.mjs.map