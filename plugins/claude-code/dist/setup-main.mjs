// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/setup-command.ts ca17937d87416709720fc9206bdc9f6b80e12a4c
//   src/setup-controls.ts f8634f41e219cce96dbc2b7ba19e7ce76e06c665
//   src/setup-main.ts 8abce935446fa4253ac719b55fdbb377e6693f2a

import { B as failedText, Dt as OffNotNotedError, G as notDeletedText, H as holdsOff, L as argsOf, M as printAnswer, P as UNCONFIRMED, Rt as sayUnconfirmed, W as noDataText, et as standing, it as turnCaptureOff, jt as maybeLive, kt as endKept, nt as tooLong, ot as unreadText, rt as tooLongText } from "./recall.mjs";
import { D as setupOffered } from "./spool.mjs";
import { $t as agentSetup, It as signInMark, nn as mayBeRead, v as GrantStore, w as TOOLS_LOCK } from "./sender.mjs";
import { i as runRecallCommand, r as recallStanding, t as setUp } from "./set-up.mjs";
import { i as noteSignedOut, s as toolsOwner, t as NOT_OFFERED } from "./setup-line.mjs";
import { a as takeTyped, n as dropTyped } from "./typed.mjs";

// src/setup-command.ts
const offAgain = () => `${agentSetup().command} off`;
const recallOff = (context) => runRecallCommand(["off"], {
	dataDir: context.dataDir,
	store: context.storeOf("recall"),
	offAgain: offAgain(),
	...context.fetch === void 0 ? {} : { fetch: context.fetch },
	...context.now === void 0 ? {} : { now: context.now },
	...context.sleep === void 0 ? {} : { sleep: context.sleep }
});
const captureOff = (context) => turnCaptureOff({
	dataDir: context.dataDir,
	session: context.session,
	store: context.storeOf("capture"),
	offAgain: offAgain(),
	...context.fetch === void 0 ? {} : { fetch: context.fetch },
	...context.now === void 0 ? {} : { now: context.now },
	...context.sleep === void 0 ? {} : { sleep: context.sleep }
});
/** Signs the memory tools out, and says so. `claudes`: the agent's own sign-in may serve them. */
async function toolsOff(context, claudes) {
	const { dataDir } = context;
	const { endOld, oldMayServe } = agentSetup();
	let notNoted;
	try {
		noteSignedOut(dataDir);
	} catch (error) {
		notNoted = { error };
	}
	const mark = signInMark(dataDir);
	const store = context.storeOf("tools");
	const { confirmed, left } = await endKept(dataDir, store, TOOLS_LOCK, mark, context);
	if (notNoted !== void 0) throw new OffNotNotedError(notNoted.error, confirmed);
	if (left === "replaced") return [`Metaphor was set up in another session meanwhile, and its memory tools are signed in. To sign them out, run ${offAgain()} again.`];
	if (left === "another") return [`Someone signed in here while this ran, so the memory tools are still on. Run ${offAgain()} again.`];
	if (left === "unknown") return [`The memory tools may still be signed in. ${notDeletedText(left, offAgain())}`, ...claudes ? [oldMayServe] : []];
	if (left !== void 0) return [`The memory tools are still signed in. ${notDeletedText(left, offAgain())}`];
	if (!confirmed) sayUnconfirmed(store);
	const unsure = confirmed ? [] : [UNCONFIRMED];
	if (claudes) return [oldMayServe, ...unsure];
	return [
		"The memory tools are signed out.",
		...unsure,
		endOld
	];
}
/** Turns everything off, each whatever became of the others, and says what is left to do by hand. */
async function off(context) {
	const claudes = toolsOwner(context.dataDir, context.env?.CLAUDE_PLUGIN_ROOT ?? "") === "claude";
	const [recall, capture, tools] = await Promise.allSettled([
		recallOff(context),
		captureOff(context),
		toolsOff(context, claudes)
	]);
	const failed = (error) => maybeLive(error) ? [UNCONFIRMED] : [];
	const lines = [recall, capture].flatMap((done, at) => done.status === "fulfilled" ? [done.value] : [`${at === 0 ? "Recall" : "Capture"} may still be on. Run ${offAgain()} again.`, ...failed(done.reason)]);
	if (tools.status === "rejected") lines.push(`The memory tools may still be signed in. Run ${offAgain()} again.`, ...failed(tools.reason));
	else lines.push(...tools.value);
	return lines.join("\n");
}
/** What a request setup doesn't know is answered with. */
function notKnown() {
	const { command } = agentSetup();
	return [
		"Nothing has changed.",
		"",
		`Usage: ${command} [off]`,
		"",
		`  ${command}       Sign in and choose what to turn on.`,
		`  ${command} off   Turn everything off and sign out.`
	].join("\n");
}
/** What setup prints for `words`. Words it doesn't know change nothing. */
async function runSetupCommand(words, context) {
	const typed = words.filter((word) => word.length > 0);
	if (typed.length === 0) {
		const { command } = agentSetup();
		const again = {
			setUp: command,
			recall: command,
			capture: command
		};
		return setUp({
			...context,
			again
		});
	}
	if (holdsOff(typed)) return off(context);
	return notKnown();
}

// src/setup-controls.ts
/**
* An unexpected error prints a fixed line, never its message, which could hold a path. `part`
* stands in for this machine's network, browser and clock in tests.
*/
async function setupOutput(argv, env, onNotice, storeOf = (dataDir, slot) => new GrantStore(dataDir, { slot }), part = {}) {
	const { dataDir, session, typed, words } = argsOf(argv, env);
	if (!setupOffered()) {
		if (dataDir !== void 0 && session !== void 0) dropTyped(dataDir, session);
		return NOT_OFFERED;
	}
	if (dataDir === void 0) return noDataText();
	if (!typed && !argv.includes("--")) return notKnown();
	const stands = () => `${standing(dataDir)} ${recallStanding(dataDir)}`;
	try {
		let request = words;
		if (typed) {
			const now = (part.now ?? Date.now)();
			const kept = session === void 0 ? { kind: "missing" } : takeTyped(dataDir, session, now);
			if (kept.kind === "missing") return unreadText(stands());
			if (kept.kind === "too-long") return tooLongText(stands());
			request = kept.words;
		}
		if (tooLong(request)) return tooLongText(stands());
		return await runSetupCommand(request, {
			...part,
			dataDir,
			session,
			storeOf: (slot) => storeOf(dataDir, slot),
			env,
			...onNotice === void 0 || !mayBeRead(env) ? {} : { onNotice }
		});
	} catch (error) {
		return failedText(dataDir, recallStanding(dataDir), error);
	}
}

// src/setup-main.ts
printAnswer((onNotice) => setupOutput(process.argv.slice(2), process.env, onNotice)).then((code) => {
	process.exitCode = code;
});

export {  };
//# sourceMappingURL=setup-main.mjs.map