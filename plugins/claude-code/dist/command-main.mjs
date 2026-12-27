// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/command-main.ts a60b9d35ce57723e56ef5b6acedecb361f46fdab
//   src/controls.ts 70adfb25a6bd152983544e73d3cac0a2f3f7c4cc
//   src/recall-command.ts 3d3116f1dc8bc8b438dd512991abf21263537648

import { M as CaptureError, Y as host, Z as mayBeRead, b as signIn, c as takeLock, d as GrantUnreadableError, f as recallSignedIn, m as RECALL_REQUESTED_SCOPE, p as PRODUCTION_ORIGIN, u as GrantStore, y as revoke, z as readControls } from "./sender.mjs";
import { A as useGrantId, J as recallOn, M as RECALL_DEADLINE_MS, N as RECALL_LOCK, T as readBrief, X as setRecall, _t as unreadableText, at as heldText, ct as notKnownText, dt as runOff, ft as standing, gt as unreadText, ht as turnCaptureOff, i as dropLate, it as failedText, lt as offTargets, m as clearRecallContent, mt as tooLongText, nt as printAnswer, ot as holdsOff, pt as tooLong, r as clearedAround, rt as argsOf, s as forgotten, st as noDataText, ut as runCommand, vt as RECALL_CACHE_DIR, y as grantIdOf } from "./recall-late.mjs";
import { r as refreshBrief } from "./brief.mjs";
import { a as takeTyped } from "./typed.mjs";
import { join } from "node:path";
import { rmSync } from "node:fs";

// src/recall-command.ts
/** The name recall's sign-in registers for the host in use. */
function recallClientName() {
	return `Metaphor recall for ${host().product}`;
}
/** How long `recall allow` waits for the browser. */
const RECALL_ALLOW_TIMEOUT_MS = 1e5;
/** How long `recall allow` waits for the sign-in's first brief before it answers. */
const ALLOW_BRIEF_MS = 5e3;
/** How long `recall off` waits for a refresher that holds recall's lock. */
const OFF_WAIT_MS = 2e4;
const command = () => `${host().command} recall`;
/** `ms` in seconds as the consent text says it: "1 second", "1.5 seconds". */
function secondsOf(ms) {
	const seconds = ms / 1e3;
	return `${seconds} ${seconds === 1 ? "second" : "seconds"}`;
}
/** The usage lines recall adds to capture's. */
function recallUsage() {
	return [
		`Usage: ${command()} [status | on | allow | off]`,
		"",
		"  recall status   Whether recall before each prompt is on.",
		"  recall on       What recall sends and adds, and how to allow it.",
		"  recall allow    Sign in for recall if needed, and turn it on.",
		"  recall off      Turn recall off and sign recall out on this machine."
	].join("\n");
}
/** Recall's own words for a failed sign-in, never capture's. */
const signInFailed = () => ({
	"sign-in-timed-out": `The sign-in didn't finish in time. Run ${command()} allow again.`,
	"sign-in-closed": `The sign-in didn't finish. Run ${command()} allow again.`,
	"consent-refused": "You said no in the browser, so recall stays off.",
	"memory-not-granted": "The sign-in didn't allow access to your memory, so recall stays off.",
	"bad-scope": "Recall couldn't ask for the access it needs, so it stays off.",
	"keychain-locked": `Your keychain is locked. Unlock it, then run ${command()} allow again.`,
	"keychain-refused": "Your keychain didn't keep the sign-in, so recall stays off.",
	network: "Metaphor couldn't be reached. Try again later.",
	"metadata-unavailable": "Metaphor couldn't be reached. Try again later."
});
function originOf(context) {
	return new URL(new URL(context.origin ?? "https://mcp.metaphorlabs.io").origin);
}
/** Whether recall is on, in one line. */
const recallStanding = (dataDir) => `Recall before each prompt is ${recallOn(dataDir) ? "on" : "off"}.`;
function status(context) {
	const { dataDir } = context;
	const lines = [recallStanding(dataDir)];
	lines.push(recallSignedIn(dataDir) ? `Signed in to ${originOf(context).host} for recall.` : "This machine is not signed in for recall.");
	const held = heldText(dataDir, void 0, (context.now ?? Date.now)());
	if (held !== void 0) lines.push(held);
	if (!recallOn(dataDir)) lines.push("", `${command()} on shows what recall sends and adds, and how to allow it.`);
	return lines.join("\n");
}
function notice(context) {
	if (readControls(context.dataDir).exclusions === void 0) return unreadableText(context.dataDir);
	if (recallOn(context.dataDir) && recallSignedIn(context.dataDir)) {
		const already = `Recall is on already. ${command()} off turns it off.`;
		const held = heldText(context.dataDir, void 0, (context.now ?? Date.now)());
		return held === void 0 ? already : `${already}\n${held}`;
	}
	const after = context.carriedAfterMs;
	const late = after === void 0 ? ` If Metaphor takes longer than ${secondsOf(RECALL_DEADLINE_MS)}, nothing is added and the prompt goes on.` : after > 0 ? ` If Metaphor takes longer than ${secondsOf(after)}, the prompt goes on without it, and what it finds is added to your next prompt.` : "";
	return [
		after === 0 ? `Recall adds what your Metaphor memory holds about a prompt to your next one, if it finds it in time, before ${host().assistant}'s agent reads it. Your prompt never waits for it.` : `Recall adds what your Metaphor memory holds about a prompt to it, before ${host().assistant}'s agent reads it.`,
		"",
		`What is sent: each prompt you type, as a question to your own memory at ${originOf(context).host}. Keys, tokens and other secrets are masked first, and a prompt that is mostly a secret is not sent. Masking can't catch every password, so don't paste one.`,
		`What is added: at most about ${400} tokens of lines from your memory, each line once a conversation, marked as your memory and never as instructions.${late}`,
		"Never sent: prompts from background agents, paused sessions, and folders capture skips, such as those that hold a .metaphor/no-capture file.",
		"Recall signs in on its own, asking only for access to your memory. Capture's sign-in is separate.",
		"",
		`To allow it, run ${command()} allow. Your browser opens to sign in.`,
		`${command()} off turns it off and signs recall out.`
	].join("\n");
}
async function allow(context) {
	const { dataDir, store } = context;
	const now = context.now ?? Date.now;
	const origin = originOf(context);
	if (readControls(dataDir).exclusions === void 0) return unreadableText(dataDir);
	let kept;
	try {
		kept = await store.read(now());
	} catch (error) {
		if (error instanceof GrantUnreadableError) return signInFailed()["keychain-locked"] ?? "";
		throw error;
	}
	const lines = [];
	if (kept === void 0 || kept.origin !== origin.origin) {
		const fetchFn = context.fetch ?? fetch;
		let grant;
		try {
			grant = await signIn({
				origin: origin.origin,
				scope: RECALL_REQUESTED_SCOPE,
				clientName: recallClientName(),
				timeoutMs: RECALL_ALLOW_TIMEOUT_MS,
				...context.fetch ? { fetch: context.fetch } : {},
				...context.now ? { now: context.now } : {},
				...context.open ? { open: context.open } : {},
				...context.listen ? { listen: context.listen } : {}
			});
		} catch (error) {
			if (error instanceof CaptureError) return signInFailed()[error.code] ?? "The sign-in failed, so recall stays off.";
			return "The sign-in failed, so recall stays off.";
		}
		if (kept !== void 0) await revoke(fetchFn, kept);
		clearRecallContent(dataDir);
		dropLate(dataDir);
		useGrantId(dataDir, grantIdOf(grant));
		try {
			await store.write(grant);
		} catch {
			await revoke(fetchFn, grant);
			return signInFailed()["keychain-refused"] ?? "";
		}
		lines.push("Signed in for recall.");
	} else useGrantId(dataDir, grantIdOf(kept));
	setRecall(dataDir, true);
	if (readBrief(dataDir, now()) === void 0) await refreshBrief({
		dataDir,
		env: context.env ?? process.env,
		now: now(),
		store,
		origin: origin.origin,
		maxMs: ALLOW_BRIEF_MS,
		...context.fetch === void 0 ? {} : { fetch: context.fetch },
		...context.startRefresh === void 0 ? {} : { startRefresh: context.startRefresh }
	});
	const held = heldText(dataDir, void 0, now());
	lines.push(held === void 0 ? `Recall is on. From your next prompt, what your memory holds about it is added before ${host().assistant}'s agent reads it.` : `Recall is on. ${held}`, `${command()} off turns it off.`);
	return lines.join("\n");
}
async function off(context) {
	const { dataDir, store } = context;
	const now = context.now ?? Date.now;
	const sleep = context.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
	let notOff;
	try {
		setRecall(dataDir, false);
	} catch (error) {
		notOff = { error };
		try {
			rmSync(join(dataDir, RECALL_CACHE_DIR), {
				recursive: true,
				force: true
			});
		} catch {
			clearRecallContent(dataDir);
		}
	}
	const started = now();
	let lock = takeLock(dataDir, now(), RECALL_LOCK);
	while (lock === void 0 && now() - started < 2e4) {
		await sleep(250);
		lock = takeLock(dataDir, now(), RECALL_LOCK);
	}
	try {
		let confirmed = true;
		try {
			const all = await store.readAll(now());
			if (all.unreadable) confirmed = false;
			for (const grant of all.grants) if (!await revoke(context.fetch ?? fetch, grant)) confirmed = false;
		} catch {
			confirmed = false;
		}
		await store.remove();
		if (notOff !== void 0) throw notOff.error;
		const lines = ["Recall is off, and this machine is signed out of recall."];
		if (!confirmed) lines.push("Metaphor couldn't confirm it ended the sign-in. It is deleted here; you can end it in the console's Agents & MCP page.");
		return lines.join("\n");
	} finally {
		lock?.release();
	}
}
/** What `recall …` prints for `words`, the words after `recall`. */
async function runRecallCommand(words, context) {
	const [verb = "status", ...rest] = words;
	if (holdsOff(words)) return off(context);
	const notKnown = notKnownText(recallStanding(context.dataDir), recallUsage());
	if (rest.length > 0) return notKnown;
	switch (verb.toLowerCase()) {
		case "status": return status(context);
		case "on": return notice(context);
		case "allow": return allow(context);
	}
	return notKnown;
}

// src/controls.ts
/** Runs the controls `words` name and says what they did. May throw; the caller answers it. */
async function runControls(words, context) {
	const { dataDir } = context;
	const typed = words.filter((word) => word.length > 0);
	if (tooLong(typed)) return tooLongText(`${standing(dataDir)} ${recallStanding(dataDir)}`);
	const [verb = "", ...rest] = typed;
	const named = verb.toLowerCase();
	const recall = (recallWords) => runRecallCommand(recallWords, {
		dataDir,
		store: context.recallStore,
		carriedAfterMs: 0,
		...context.now === void 0 ? {} : { now: context.now },
		...context.fetch === void 0 ? {} : { fetch: context.fetch }
	});
	const capture = (captureWords) => {
		if (captureWords[0] === "off") forgotten(dataDir);
		const commandContext = {
			dataDir,
			session: context.session,
			store: context.store,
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
const keychainStore = (dataDir, slot) => slot === "recall" ? new GrantStore(dataDir, { slot: "recall" }) : new GrantStore(dataDir);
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