// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/brief.ts 903d6798c3fa8ab6b397a9995003898d19a82223

import { M as PRODUCTION_ORIGIN, ft as request, v as GrantStore } from "./sender.mjs";
import { C as signInNow, E as usableGrant, O as within, bt as BRIEF_OUTCOMES_FIELD, c as bounded, d as erasedOf, f as markRefused, w as startRefresh, y as recallOn } from "./recall.mjs";
import { C as noteFirstGrantId, S as noteBriefFailed, T as putBrief, b as grantIdOf, h as currentGrantId, i as dropLate, m as clearRecallContent, o as erased, v as forgetMark, w as noteSaysWhy, y as forgotSince } from "./recall-late.mjs";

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
/** Whether the cache serves `grant`'s sign-in: only then is anything kept or cleared for it. */
function serves(dataDir, grant) {
	return currentGrantId(dataDir) === grantIdOf(grant);
}
/** Whether a brief answer says its server reads the `empty` and `uncached` outcomes. */
function saysWhyOf(json) {
	if (typeof json !== "object" || json === null || Array.isArray(json)) return false;
	const set = Reflect.get(json, BRIEF_OUTCOMES_FIELD);
	return typeof set === "number" && Number.isSafeInteger(set) && set >= 2;
}
/**
* Fetches the sign-in's brief and keeps it, while recall is on. A 404 is kept as an empty brief.
* A fetch that fails (no usable sign-in, no answer in time, a refusal or an answer that is not a
* brief) is noted while recall is on (noteBriefFailed). Never throws.
*/
async function refreshBrief(context) {
	const { dataDir } = context;
	let mark;
	const deadline = AbortSignal.timeout(context.maxMs ?? 6e4);
	const now = (grant) => signInNow(context, grant, deadline);
	/**
	* The fetch under `grant` failed: noted, so a session start that added nothing can say why.
	* Only while that sign-in is still the one the cache serves and nothing was forgotten since the
	* fetch began: a note outlives neither a sign-out nor a forget.
	*/
	const failed = async (grant) => {
		try {
			if (recallOn(dataDir) && !forgotSince(dataDir, mark) && serves(dataDir, grant) && await now(grant) !== "other" && serves(dataDir, grant)) noteBriefFailed(dataDir, context.now);
		} catch {}
		return "failed";
	};
	try {
		if (!recallOn(dataDir)) return "off";
		mark = forgetMark(dataDir);
		if (mark === void 0) return "failed";
		const origin = new URL(context.origin ?? "https://mcp.metaphorlabs.io").origin;
		const store = context.store ?? new GrantStore(dataDir, { slot: "recall" });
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
		if (answer === void 0) return await failed(grant);
		if (answer.status === 401) {
			try {
				markRefused(dataDir, grant.accessToken);
			} catch {}
			(context.startRefresh ?? startRefresh)(dataDir, context.env);
			return await failed(grant);
		}
		if (erasedOf(answer.json)) {
			erased(dataDir, grantIdOf(grant));
			return "failed";
		}
		let lines;
		if (answer.status === 404) lines = [];
		else if (answer.status === 200) lines = briefLinesOf(answer.json);
		if (lines === void 0) return await failed(grant);
		const says = answer.status === 200 && saysWhyOf(answer.json);
		if (!says && serves(dataDir, grant)) noteSaysWhy(dataDir, false);
		if (!recallOn(dataDir)) return "off";
		if (await now(grant) !== "same") return "failed";
		noteFirstGrantId(dataDir, grantIdOf(grant));
		const kept = putBrief(dataDir, grantIdOf(grant), lines, context.now, mark);
		if (kept) noteSaysWhy(dataDir, says);
		if (!recallOn(dataDir)) {
			clearRecallContent(dataDir);
			dropLate(dataDir);
			return "off";
		}
		if (forgotSince(dataDir, mark)) {
			if (serves(dataDir, grant)) {
				clearRecallContent(dataDir, true);
				dropLate(dataDir);
			}
			return "failed";
		}
		if (await now(grant) === "other") {
			if (serves(dataDir, grant)) {
				clearRecallContent(dataDir);
				dropLate(dataDir);
			}
			return "failed";
		}
		if (!kept) return "failed";
		return lines.length === 0 ? "none" : "kept";
	} catch {
		return "failed";
	}
}

export { BRIEF_NOTE as n, refreshBrief as r, BRIEF_FRESH_MS as t };
//# sourceMappingURL=brief.mjs.map