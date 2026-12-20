// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/brief.ts 4e1e5ebe87e5b5a7202f0f3ec14fac02ac9b8aed
//   src/hook-stats.ts 63b1102f7ef32e74a939ddf6f11f7208a60f7ee0

import { k as request, p as PRODUCTION_ORIGIN, u as GrantStore } from "./sender.mjs";
import { G as within, H as stillSignedIn, O as bounded, R as recallOn, S as RECALL_CACHE_DIR, U as usableGrant, V as startRefresh, ct as hookRunOf, d as forgotSince, f as grantIdOf, g as putBrief, j as markRefused, l as clearRecallContent, lt as hookStatsHeader, p as hooksDir, r as dropLate, s as HOOKS_DIR, v as readCacheText, y as removeCached } from "./recall-late.mjs";
import { join } from "node:path";
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, renameSync, writeSync } from "node:fs";
import { randomBytes } from "node:crypto";

// src/brief.ts
/** Where the server serves the brief, on the MCP host. */
const BRIEF_PATH = "/recall/brief";
/** The longest a brief fetch runs. */
const BRIEF_MAX_MS = 6e4;
/** A brief fetched more recently than this is not fetched again when a session starts. */
const BRIEF_FRESH_MS = 3e5;
/** What the brief's block says of where its lines came from. */
const BRIEF_NOTE = "Recalled from the person's Metaphor memory when this session started.";
/** The memory lines of a brief answer, or undefined when it is not one. */
function briefLinesOf(json) {
	if (typeof json !== "object" || json === null || Array.isArray(json)) return void 0;
	const lines = Reflect.get(json, "lines");
	if (!Array.isArray(lines)) return void 0;
	const kept = [];
	for (const line of lines) {
		if (typeof line !== "string") return void 0;
		if (line.startsWith("- ")) kept.push(line);
	}
	return kept;
}
/**
* Fetches the brief for `project` and keeps it, while recall is on. A 404 is kept as an empty
* brief. Never throws.
*/
async function refreshBrief(project, context) {
	const { dataDir } = context;
	try {
		if (!recallOn(dataDir)) return "off";
		const startedAt = context.now;
		const origin = new URL(context.origin ?? "https://mcp.metaphorlabs.io").origin;
		const store = context.store ?? new GrantStore(dataDir, { slot: "recall" });
		const deadline = AbortSignal.timeout(context.maxMs ?? 6e4);
		const grant = await usableGrant(context, store, origin, deadline);
		if (grant === void 0) return "failed";
		const answer = await within(request(bounded(context.fetch ?? fetch, deadline), new URL(BRIEF_PATH, origin), {
			method: "POST",
			headers: {
				authorization: `Bearer ${grant.accessToken}`,
				"content-type": "application/json"
			},
			body: "{}"
		}), deadline);
		if (answer === void 0) return "failed";
		if (answer.status === 401) {
			try {
				markRefused(dataDir, grant.accessToken);
			} catch {}
			(context.startRefresh ?? startRefresh)(dataDir, context.env);
			return "failed";
		}
		let lines;
		if (answer.status === 404) lines = [];
		else if (answer.status === 200) lines = briefLinesOf(answer.json);
		if (lines === void 0) return "failed";
		if (!recallOn(dataDir)) return "off";
		if (!await stillSignedIn(context, grant)) return "failed";
		const kept = putBrief(dataDir, grantIdOf(grant), project, lines, context.now);
		if (!recallOn(dataDir)) {
			clearRecallContent(dataDir);
			dropLate(dataDir);
			return "off";
		}
		if (forgotSince(dataDir, startedAt)) {
			clearRecallContent(dataDir);
			dropLate(dataDir);
			return "failed";
		}
		if (!await stillSignedIn(context, grant)) {
			clearRecallContent(dataDir);
			dropLate(dataDir);
			return "failed";
		}
		if (!kept) return "failed";
		return lines.length === 0 ? "none" : "kept";
	} catch {
		return "failed";
	}
}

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
		return hookStatsHeader({
			client,
			version,
			dropped,
			runs
		});
	} catch {
		return;
	}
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

export { BRIEF_NOTE as a, BRIEF_FRESH_MS as i, takeHookStats as n, refreshBrief as o, wholeOf as r, recordHookRun as t };
//# sourceMappingURL=hook-stats.mjs.map