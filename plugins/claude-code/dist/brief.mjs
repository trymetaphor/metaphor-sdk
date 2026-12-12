// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/brief.ts 4e1e5ebe87e5b5a7202f0f3ec14fac02ac9b8aed

import { E as request, p as PRODUCTION_ORIGIN, u as GrantStore } from "./sender.mjs";
import { B as usableGrant, F as recallOn, H as within, O as markRefused, R as startRefresh, T as bounded, c as clearRecallContent, d as grantIdOf, m as putBrief, r as dropLate, u as forgotSince, z as stillSignedIn } from "./recall-late.mjs";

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

export { BRIEF_NOTE as n, refreshBrief as r, BRIEF_FRESH_MS as t };
//# sourceMappingURL=brief.mjs.map