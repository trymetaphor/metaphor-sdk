// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/command-main.ts a60b9d35ce57723e56ef5b6acedecb361f46fdab
//   src/controls.ts 9e5b123dd6ca6142edef803434e8b52435e1274d

import { Ct as joinChat, D as toolsSignedIn, E as recallSignedIn, Et as markedBy, Ot as mayUseSignIn, Qt as mayBeRead, Xt as host, v as GrantStore } from "./sender.mjs";
import { $ as standing, I as argsOf, K as offTargets, M as printAnswer, U as noDataText, X as runOff, Y as runCommand, et as tooLong, it as unreadText, nt as turnCaptureOff, tt as tooLongText, y as recallOn, z as failedText } from "./recall.mjs";
import { r as clearedAround, s as forgotten } from "./recall-late.mjs";
import { a as runRecallCommand, i as recallStanding, r as setUp } from "./set-up.mjs";
import { o as setupOffered } from "./setup-line.mjs";
import { a as takeTyped } from "./typed.mjs";

// src/controls.ts
/** Runs the controls `words` name and says what they did. May throw; the caller answers it. */
async function runControls(words, context) {
	const { dataDir } = context;
	const typed = words.filter((word) => word.length > 0);
	if (tooLong(typed)) return tooLongText(`${standing(dataDir)} ${recallStanding(dataDir)}`);
	const [verb = "", ...rest] = typed;
	const named = verb.toLowerCase();
	const { storeOf, origin, open } = context;
	const once = (use) => {
		if (storeOf === void 0) return {};
		const command = `${use} allow`;
		const page = markedBy(dataDir);
		const setup = (context.setupOffered ?? setupOffered()) || page === "setup" || page === "unreadable" && toolsSignedIn(dataDir);
		return { oneSignIn: {
			setup,
			change: setup ? "/metaphor:setup" : `${use} off, then ${command}`,
			get leftOut() {
				return context.session !== void 0 && !mayUseSignIn(dataDir, context.session, context.env ?? process.env);
			},
			get recalls() {
				return recallOn(dataDir) && recallSignedIn(dataDir);
			},
			join: (under) => context.session !== void 0 && joinChat(dataDir, context.session, under),
			signIn: () => setUp({
				dataDir,
				session: context.session,
				storeOf,
				...setup ? {} : { tools: false },
				again: {
					setUp: command,
					recall: `${host().command} recall allow`,
					capture: `${host().command} allow`
				},
				...context.env === void 0 ? {} : { env: context.env },
				...origin === void 0 ? {} : { origin },
				...open === void 0 ? {} : { open },
				...context.onNotice === void 0 ? {} : { onNotice: context.onNotice },
				...context.now === void 0 ? {} : { now: context.now },
				...context.fetch === void 0 ? {} : { fetch: context.fetch }
			})
		} };
	};
	const recall = (recallWords) => runRecallCommand(recallWords, {
		dataDir,
		store: context.recallStore,
		...once(`${host().command} recall`),
		...origin === void 0 ? {} : { origin },
		...open === void 0 ? {} : { open },
		carriedAfterMs: 0,
		...context.env === void 0 ? {} : { env: context.env },
		...context.now === void 0 ? {} : { now: context.now },
		...context.fetch === void 0 ? {} : { fetch: context.fetch }
	});
	const capture = (captureWords) => {
		if (captureWords[0] === "off") forgotten(dataDir);
		const commandContext = {
			dataDir,
			session: context.session,
			store: context.store,
			env: context.env ?? process.env,
			...once(host().command),
			...origin === void 0 ? {} : { origin },
			...open === void 0 ? {} : { open },
			...context.onNotice === void 0 ? {} : { onNotice: context.onNotice },
			...context.now === void 0 ? {} : { now: context.now },
			...context.fetch === void 0 ? {} : { fetch: context.fetch }
		};
		if (captureWords[0] === "off") return turnCaptureOff(commandContext);
		return named === "forget-session" ? clearedAround(dataDir, (onForgot) => runCommand(captureWords, {
			...commandContext,
			onForgot
		})) : runCommand(captureWords, commandContext);
	};
	const targets = offTargets(typed);
	if (targets !== void 0) return await runOff(targets, {
		capture: () => capture(["off"]),
		recall: {
			off: () => recall(["off"]),
			on: () => recallOn(dataDir)
		}
	}, dataDir);
	if (named === "recall") return await recall(rest);
	return await capture(typed);
}
const keychainStore = (dataDir, slot) => new GrantStore(dataDir, { slot });
/**
* What `/metaphor:capture` prints for `argv`, the arguments of SKILL.md's command line. With
* `--typed`, the person's words are the ones the hook kept for this session (typed.ts); a person
* in a terminal gives them after `--`. An unexpected error prints a fixed line, never its
* message, which could hold a path.
*/
async function commandOutput(argv, env, storeOf = keychainStore, now = Date.now, onNotice) {
	const { dataDir, session, typed, words } = argsOf(argv, env);
	if (dataDir === void 0) return noDataText();
	try {
		let request = words;
		if (typed) {
			const kept = session === void 0 ? { kind: "missing" } : takeTyped(dataDir, session, now());
			const stands = `${standing(dataDir)} ${recallStanding(dataDir)}`;
			if (kept.kind === "missing") return unreadText(stands);
			if (kept.kind === "too-long") return tooLongText(stands);
			request = kept.words;
		}
		return await runControls(request, {
			dataDir,
			session,
			store: storeOf(dataDir, "capture"),
			recallStore: storeOf(dataDir, "recall"),
			storeOf: (slot) => storeOf(dataDir, slot),
			env,
			...onNotice === void 0 || !mayBeRead(env) ? {} : { onNotice },
			now
		});
	} catch {
		return failedText(dataDir, recallStanding(dataDir));
	}
}

// src/command-main.ts
printAnswer((onNotice) => commandOutput(process.argv.slice(2), process.env, void 0, void 0, onNotice)).then((code) => {
	process.exitCode = code;
});

export {  };
//# sourceMappingURL=command-main.mjs.map