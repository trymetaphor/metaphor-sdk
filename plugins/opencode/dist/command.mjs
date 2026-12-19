// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   ../claude-code/src/args.ts d9976eb65e1b1a81741eb27f940bd391877997a9
//   ../claude-code/src/recall-command.ts 4535273a34bb8dac60f219f4734260f965d9e4c9
//   ../core/src/recall-command.ts 44c5905a3fe91796a76738b45a9115bf3dc4692b
//   src/command.ts 4314115119458db05bfd5459a2c68d6b8765fdeb
//   src/controls.ts 12667e93896d8ecbd06a5def1f7235363a74d324

import { A as turnCaptureOff, B as RECALL_REQUESTED_SCOPE, C as notKnownText, D as standing, E as runOff, F as takeLock, I as GrantStore, K as CaptureError, L as GrantUnreadableError, M as usageOf, O as tooLong, R as recallSignedIn, S as noDataText, T as runCommand, U as revoke, W as signIn, Y as readControls, _ as argsOf, b as heldText, c as RECALL_DEADLINE_MS, et as host, g as pluginDataDir, i as clearRecallContent, j as unreadableText, k as tooLongText, l as RECALL_LOCK, m as setRecall, n as OPENCODE, p as recallOn, r as dropLate, s as RECALL_CACHE_DIR, tt as useHost, v as exitCodeOf, w as offTargets, x as holdsOff, y as failedText, z as PRODUCTION_ORIGIN } from "./host.mjs";
import { homedir } from "node:os";
import { rmSync } from "node:fs";
import { join } from "node:path";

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

// ../claude-code/src/recall-command.ts
/** The name recall's sign-in registers for the host in use. */
function recallClientName() {
	return `Metaphor recall for ${host().product}`;
}
/** How long `recall allow` waits for the browser. */
const RECALL_ALLOW_TIMEOUT_MS = 1e5;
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
		`What is sent: each prompt you type, as a question to your own memory at ${originOf(context).host}. Keys, tokens and other secrets are masked first, and a prompt that is mostly a secret is not sent.`,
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
		try {
			await store.write(grant);
		} catch {
			await revoke(fetchFn, grant);
			return signInFailed()["keychain-refused"] ?? "";
		}
		clearRecallContent(dataDir);
		dropLate(dataDir);
		lines.push("Signed in for recall.");
	}
	setRecall(dataDir, true);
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
const keychainStore = (dataDir, slot) => slot === "recall" ? new GrantStore(dataDir, { slot: "recall" }) : new GrantStore(dataDir);
/** `env` with CLAUDE_PLUGIN_DATA set to OpenCode's folder, whatever it held before. */
function withData(env, dataDir) {
	const next = { ...env };
	if (dataDir === void 0) delete next.CLAUDE_PLUGIN_DATA;
	else next.CLAUDE_PLUGIN_DATA = dataDir;
	return next;
}
/** What the command prints for `argv`, the words after `command.mjs`. */
async function commandOutput(argv, env, options = {}) {
	const home = options.home ?? homedir();
	const platform = options.platform ?? process.platform;
	const storeOf = options.storeOf ?? keychainStore;
	useHost(OPENCODE);
	const { dataDir, session, words } = argsOf(wordsLast(argv), withData(env, pluginDataDir("opencode", env, platform, home)));
	if (dataDir === void 0) return noDataText();
	try {
		const typed = words.filter((word) => word.length > 0);
		if (tooLong(typed)) return tooLongText(`${standing(dataDir)} ${recallStanding(dataDir)}`);
		const [verb, ...rest] = typed;
		const recall = (recallWords) => runRecallCommand(recallWords, {
			dataDir,
			store: storeOf(dataDir, "recall")
		});
		const capture = (captureWords) => runCommand(captureWords, {
			dataDir,
			session,
			store: storeOf(dataDir, "capture")
		});
		const targets = offTargets(typed);
		if (targets !== void 0) return await runOff(targets, {
			recall: {
				off: () => recall(["off"]),
				on: () => recallOn(dataDir)
			},
			capture: () => turnCaptureOff({
				dataDir,
				session,
				store: storeOf(dataDir, "capture")
			})
		}, dataDir);
		if (verb?.toLowerCase() === "recall") return await recall(rest);
		if (verb?.toLowerCase() === "help") return `${usageOf(OPENCODE.command)}\n\n${recallUsage()}`;
		return await capture(typed);
	} catch {
		return failedText(dataDir, recallStanding(dataDir));
	}
}

// src/command.ts
commandOutput(process.argv.slice(2), process.env).then((text) => {
	process.stdout.write(`${text}\n`);
	process.exitCode = exitCodeOf(text);
});

export {  };
//# sourceMappingURL=command.mjs.map