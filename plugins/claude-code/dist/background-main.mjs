// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/background-main.ts f9e3fcd69ba9b7bacf11f8682cf1b4353a874449
//   src/background.ts 3aa19904d6d48b0191fe0b44c4f8886fad344521

import { r as refreshBrief, t as BRIEF_FRESH_MS } from "./brief.mjs";
import { Ft as processStart, Nt as noteBegun, O as recallSignedIn, Q as dataDirOf, en as host, pt as PLUGIN_VERSION, v as GrantStore } from "./sender.mjs";
import { Nt as signInKept, _ as questionOf, g as pruneCaches, v as recallAllowed, y as recallOn } from "./recall.mjs";
import { n as takeHookStats } from "./hook-stats.mjs";
import { A as hookInputOf, M as recallHookInputOf, j as otherAgentRan } from "./spool.mjs";
import { E as readBrief, g as dropBriefs, t as awaitVerdict, u as runLate } from "./recall-late.mjs";
import { t as refreshRecall } from "./refresh.mjs";
import { o as parsed, s as readStdin } from "./typed.mjs";
import { homedir } from "node:os";

// src/background.ts
/** Runs a background hook on `stdin`. Never throws. */
async function runBackground(stdin, env, options = {}) {
	try {
		const input = parsed(stdin);
		if (input === void 0 || otherAgentRan(input.raw, env)) return {};
		const dataDir = dataDirOf(env);
		if (dataDir === void 0) return {};
		const work = new Work(dataDir, env, options);
		const recallInput = recallHookInputOf(input.raw);
		if (recallInput?.kind === "session-start") {
			const began = options.clock?.() ?? processStart();
			noteBegun(dataDir, recallInput, env, began, signInKept(dataDir));
			return await work.sessionStart(recallInput.session, recallInput.cwd);
		}
		const hook = hookInputOf(input.raw);
		if (hook?.kind !== "prompt" || hook.subagent || hook.turn === void 0) return {};
		if (!recallOn(dataDir) || !recallSignedIn(dataDir)) return {};
		const verdict = await awaitVerdict(dataDir, hook.session, hook.turn, options.wait);
		if (verdict === void 0) return { verdict: "none" };
		let late;
		if (verdict.token !== void 0) {
			const question = questionOf(hook.text);
			if (question !== void 0) late = await work.late(hook.session, hook.cwd, question, verdict.token);
		}
		const refreshed = verdict.refresh || work.refreshWanted ? await work.refresh() : void 0;
		return {
			verdict: verdict.token === void 0 ? "done" : "late",
			...late === void 0 ? {} : { late },
			...refreshed === void 0 ? {} : { refreshed }
		};
	} catch {
		return {};
	}
}
/** The work a background hook does, with what it needs to reach the server. */
var Work = class {
	/** Set when an ask finds the sign-in near its end or refused. */
	refreshWanted = false;
	dataDir;
	env;
	options;
	#clock;
	#store;
	constructor(dataDir, env, options) {
		this.dataDir = dataDir;
		this.env = env;
		this.options = options;
		this.#clock = options.clock ?? Date.now;
		this.#store = options.store ?? new GrantStore(dataDir, { slot: "recall" });
	}
	/** What an ask needs, renewing the sign-in in this process, after the ask. */
	#ask() {
		const { fetch, origin } = this.options;
		return {
			dataDir: this.dataDir,
			env: this.env,
			now: this.#clock(),
			store: this.#store,
			startRefresh: () => {
				this.refreshWanted = true;
			},
			...fetch === void 0 ? {} : { fetch },
			...origin === void 0 ? {} : { origin }
		};
	}
	async sessionStart(session, cwd) {
		const now = this.#clock();
		pruneCaches(this.dataDir, now);
		if (!recallSignedIn(this.dataDir)) dropBriefs(this.dataDir);
		const home = this.options.home ?? homedir();
		if (cwd === void 0) return {};
		if (!recallAllowed({
			dataDir: this.dataDir,
			env: this.env,
			home,
			now
		}, session, cwd)) return {};
		const cached = readBrief(this.dataDir, now);
		if (cached !== void 0 && now - cached.at < 3e5) return { brief: "fresh" };
		const { briefMaxMs } = this.options;
		const brief = await refreshBrief({
			...this.#ask(),
			...briefMaxMs === void 0 ? {} : { maxMs: briefMaxMs }
		});
		const refreshed = this.refreshWanted ? await this.refresh() : void 0;
		return {
			brief,
			...refreshed === void 0 ? {} : { refreshed }
		};
	}
	late(session, cwd, question, token) {
		const { lateMaxMs, lateCheckMs } = this.options;
		const { dataDir, env } = this;
		const home = this.options.home ?? homedir();
		return runLate({
			session,
			question,
			token
		}, {
			...this.#ask(),
			clock: this.#clock,
			allowed: () => recallAllowed({
				dataDir,
				env,
				home,
				now: this.#clock()
			}, session, cwd),
			hookStats: () => takeHookStats(this.dataDir, host().client, PLUGIN_VERSION),
			...lateMaxMs === void 0 ? {} : { maxMs: lateMaxMs },
			...lateCheckMs === void 0 ? {} : { checkMs: lateCheckMs }
		});
	}
	refresh() {
		const { fetch } = this.options;
		return refreshRecall({
			dataDir: this.dataDir,
			store: this.#store,
			now: this.#clock,
			...fetch === void 0 ? {} : { fetch }
		});
	}
};
/**
* Reads the hook's input, runs it and exits, printing nothing. Never rejects. It exits at once
* when done: a keychain child an ask gave up on would otherwise keep Node alive.
*/
async function main() {
	let stdin;
	try {
		stdin = await readStdin();
	} catch {
		stdin = void 0;
	}
	await runBackground(stdin, process.env);
	process.exit(0);
}

// src/background-main.ts
main();

export {  };
//# sourceMappingURL=background-main.mjs.map