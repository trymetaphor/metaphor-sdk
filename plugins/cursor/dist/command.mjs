// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   ../claude-code/src/args.ts d9976eb65e1b1a81741eb27f940bd391877997a9
//   ../core/src/recall-command.ts 44c5905a3fe91796a76738b45a9115bf3dc4692b
//   src/command.ts ec40395ac4b8c926e274adbb34de48e413bb5982
//   src/controls.ts 371a477f99ee4d60f3ed7c0b7a34cdbf0585179f

import { B as tooLong, F as noDataText, H as turnCaptureOff, I as offTargets, K as asideLeft, L as runCommand, M as printAnswer, N as argsOf, P as failedText, Q as GrantStore, R as runOff, St as useHost, U as usageOf, V as tooLongText, _ as recallStanding, b as clearedAround, d as runSetupCommand, f as signInOnce, h as captureOn, ht as signInMark, k as recallOn, n as CURSOR, o as setUpHere, r as cursorSetup, v as recallUsage, y as runRecallCommand, z as standing } from "./host.mjs";
import { n as withCursorData, t as cursorDataDir } from "./data-dir.mjs";
import { i as heldReplies, n as dropReplies, t as dropAll } from "./pending.mjs";
import { homedir } from "node:os";

// ../claude-code/src/args.ts
function wordsLast(argv) {
	const flags = [];
	const words = [];
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === void 0 || arg === "--") continue;
		const value = argv[i + 1];
		if ((arg === "--data" || arg === "--session") && value !== void 0) {
			flags.push(arg, value);
			i += 1;
		} else words.push(arg);
	}
	return [
		...flags,
		"--",
		...words
	];
}

// src/controls.ts
const keychainStore = (dataDir, slot) => new GrantStore(dataDir, { slot });
/** Said by an off of recall or capture alone, once setup has signed the memory tools in. */
const TOOLS_STILL_ON = `The memory tools are still signed in: ${cursorSetup.command} off signs them out.`;
/** The same, where one that was stopped left no note of what it did. */
const TOOLS_MAY_BE_ON = `The memory tools may still be signed in: ${cursorSetup.command} off signs them out.`;
/** The usage, with setup's lines where it is offered. */
function usage(offered) {
	const setup = [
		`Usage: ${cursorSetup.command} [off]`,
		"",
		"  setup       Sign in and choose what to turn on.",
		"  setup off   Turn everything off and sign out."
	].join("\n");
	return [
		...offered ? [setup] : [],
		usageOf(CURSOR.command),
		recallUsage()
	].join("\n\n");
}
/** What the command prints for `argv`, the words after `command.mjs`. */
async function commandOutput(argv, env, options = {}) {
	const home = options.home ?? homedir();
	const platform = options.platform ?? process.platform;
	const storeOf = options.storeOf ?? keychainStore;
	useHost(CURSOR);
	const { dataDir, session, words } = argsOf(wordsLast(argv), withCursorData(env, cursorDataDir(env, platform, home)));
	if (dataDir === void 0) return noDataText();
	const markBefore = signInMark(dataDir);
	const typed = words.filter((word) => word.length > 0);
	const targets = tooLong(typed) ? void 0 : offTargets(typed);
	/** What an off of recall or capture says of the memory tools, whatever became of it. */
	const toolsToo = async () => {
		const store = storeOf(dataDir, "tools");
		if (store.notedFor() !== void 0) return [TOOLS_STILL_ON];
		const kept = await store.readAll((options.part?.now ?? Date.now)());
		return kept.grants.length > 0 || kept.unreadable && setUpHere(dataDir) || asideLeft(store) ? [TOOLS_MAY_BE_ON] : [];
	};
	try {
		if (tooLong(typed)) return tooLongText(`${standing(dataDir)} ${recallStanding(dataDir)}`);
		const [verb, ...rest] = typed;
		const offered = options.setupOffered ?? cursorSetup.offered(platform);
		const { part = {} } = options;
		const setup = {
			...part,
			dataDir,
			session: void 0,
			storeOf: (slot) => storeOf(dataDir, slot),
			env,
			...options.onNotice === void 0 ? {} : { onNotice: options.onNotice }
		};
		const isSetup = verb?.toLowerCase() === "setup";
		const endsSetup = async () => offTargets(rest) !== void 0 && (setUpHere(dataDir) || (await toolsToo()).length > 0);
		if (isSetup && (offered || await endsSetup())) {
			const off = rest.length > 0;
			try {
				return await runSetupCommand(rest, setup);
			} finally {
				if (off && !captureOn(dataDir)) dropAll(dataDir);
			}
		}
		const once = (use) => ({
			...part,
			oneSignIn: signInOnce(setup, use, offered)
		});
		const recall = (recallWords) => runRecallCommand(recallWords, {
			dataDir,
			store: storeOf(dataDir, "recall"),
			...once(`${CURSOR.command} recall`)
		});
		const capture = (captureWords) => {
			const commandContext = {
				dataDir,
				session,
				store: storeOf(dataDir, "capture"),
				env,
				held: {
					list: () => heldReplies(dataDir),
					drop: (is) => dropReplies(dataDir, is)
				},
				...once(CURSOR.command),
				...options.onNotice === void 0 ? {} : { onNotice: options.onNotice }
			};
			return verb?.toLowerCase() === "forget-session" ? clearedAround(dataDir, (onForgot) => runCommand(captureWords, {
				...commandContext,
				onForgot
			})) : runCommand(captureWords, commandContext);
		};
		if (targets !== void 0) return [await runOff(targets, {
			recall: {
				off: () => recall(["off"]),
				on: () => recallOn(dataDir)
			},
			capture: async () => {
				try {
					return await turnCaptureOff({
						...part,
						dataDir,
						session,
						store: storeOf(dataDir, "capture")
					});
				} finally {
					dropAll(dataDir);
				}
			}
		}, dataDir), ...await toolsToo()].join("\n");
		if (verb?.toLowerCase() === "recall") return await recall(rest);
		if (verb?.toLowerCase() === "help") return usage(offered);
		return await capture(typed);
	} catch (error) {
		const failed = failedText(dataDir, recallStanding(dataDir), error);
		if (targets === void 0) return failed;
		return [failed, ...await toolsToo().catch(() => [TOOLS_MAY_BE_ON])].join("\n");
	} finally {
		if (signInMark(dataDir) !== markBefore) dropAll(dataDir);
	}
}

// src/command.ts
printAnswer((onNotice) => commandOutput(process.argv.slice(2), process.env, { onNotice })).then((code) => {
	process.exitCode = code;
});

export {  };
//# sourceMappingURL=command.mjs.map