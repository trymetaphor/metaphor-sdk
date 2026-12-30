// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/setup-command.ts ea0202c90ca3e3fa3621d329473f2dee763e2049
//   src/setup-controls.ts dd5d334fe850f2d2d6470599ae237ee41fa0a3a2
//   src/setup-main.ts 8abce935446fa4253ac719b55fdbb377e6693f2a

import { $ as tooLong, B as holdsOff, H as noDataText, I as argsOf, M as printAnswer, N as UNCONFIRMED, Q as standing, R as failedText, U as notDeletedText, et as tooLongText, mt as endKept, pt as TOOLS_LOCK, rt as unreadText, tt as turnCaptureOff } from "./recall.mjs";
import { Lt as signInMark, Vt as mayBeRead, g as GrantStore } from "./sender.mjs";
import { a as runRecallCommand, i as recallStanding, n as OLD_TOOLS_SIGN_IN, r as setUp, t as LOGOUT_COMMAND } from "./set-up.mjs";
import { a as setupOffered, r as noteSignedOut, s as toolsOwner, t as NOT_OFFERED } from "./setup-line.mjs";
import { a as takeTyped, n as dropTyped } from "./typed.mjs";

// src/setup-command.ts
const SETUP_COMMAND = "/metaphor:setup";
const OFF_AGAIN = `${SETUP_COMMAND} off`;
const recallOff = (context) => runRecallCommand(["off"], {
	dataDir: context.dataDir,
	store: context.storeOf("recall"),
	offAgain: OFF_AGAIN,
	...context.fetch === void 0 ? {} : { fetch: context.fetch },
	...context.now === void 0 ? {} : { now: context.now },
	...context.sleep === void 0 ? {} : { sleep: context.sleep }
});
const captureOff = (context) => turnCaptureOff({
	dataDir: context.dataDir,
	session: context.session,
	store: context.storeOf("capture"),
	offAgain: OFF_AGAIN,
	...context.fetch === void 0 ? {} : { fetch: context.fetch },
	...context.now === void 0 ? {} : { now: context.now },
	...context.sleep === void 0 ? {} : { sleep: context.sleep }
});
/** Said by `off` where the memory tools may use a sign-in Claude Code made from `/mcp`. */
const CLAUDES_SIGN_IN = `The memory tools may still be signed in through /mcp. To sign them out, run ${LOGOUT_COMMAND} in a terminal.`;
/** Signs the memory tools out, and says so. `claudes`: Claude Code's own sign-in may serve them. */
async function toolsOff(context, claudes) {
	const { dataDir } = context;
	let notNoted;
	try {
		noteSignedOut(dataDir);
	} catch (error) {
		notNoted = { error };
	}
	const mark = signInMark(dataDir);
	const store = context.storeOf("tools");
	const { confirmed, left } = await endKept(dataDir, store, TOOLS_LOCK, mark, context);
	if (notNoted !== void 0) throw notNoted.error;
	if (left === "replaced") return [`Metaphor was set up in another session meanwhile, and its memory tools are signed in. To sign them out, run ${OFF_AGAIN} again.`];
	if (left === "another") return [`Someone signed in here while this ran, so the memory tools are still on. Run ${OFF_AGAIN} again.`];
	if (left === "unknown") return [`The memory tools may still be signed in. ${notDeletedText(left, OFF_AGAIN)}`, ...claudes ? [CLAUDES_SIGN_IN] : []];
	if (left !== void 0) return [`The memory tools are still signed in. ${notDeletedText(left, OFF_AGAIN)}`];
	if (claudes) return [CLAUDES_SIGN_IN];
	return [
		"The memory tools are signed out.",
		...confirmed ? [] : [UNCONFIRMED],
		OLD_TOOLS_SIGN_IN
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
	const lines = [recall, capture].map((done, at) => done.status === "fulfilled" ? done.value : `${at === 0 ? "Recall" : "Capture"} may still be on. Run ${OFF_AGAIN} again.`);
	if (tools.status === "rejected") lines.push(`The memory tools may still be signed in. Run ${OFF_AGAIN} again.`);
	else lines.push(...tools.value);
	return lines.join("\n");
}
/** What a request setup doesn't know is answered with. */
const notKnown = () => [
	"Nothing has changed.",
	"",
	`Usage: ${SETUP_COMMAND} [off]`,
	"",
	`  ${SETUP_COMMAND}       Sign in and choose what to turn on.`,
	`  ${SETUP_COMMAND} off   Turn everything off and sign out.`
].join("\n");
/** What `/metaphor:setup` prints for `words`. Words it doesn't know change nothing. */
async function runSetupCommand(words, context) {
	const typed = words.filter((word) => word.length > 0);
	if (typed.length === 0) {
		const again = {
			setUp: SETUP_COMMAND,
			recall: SETUP_COMMAND,
			capture: SETUP_COMMAND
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
	} catch {
		return failedText(dataDir, recallStanding(dataDir));
	}
}

// src/setup-main.ts
printAnswer((onNotice) => setupOutput(process.argv.slice(2), process.env, onNotice)).then((code) => {
	process.exitCode = code;
});

export {  };
//# sourceMappingURL=setup-main.mjs.map