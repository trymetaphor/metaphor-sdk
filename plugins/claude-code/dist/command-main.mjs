// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/command-main.ts f62db5e50b7a9674cf712f321f246c200e8d4cc0
//   src/controls.ts ed668a3969734665da165dc655c6cbd78f5a48ae
//   src/recall-command.ts 37f9dce3eed27aef3220782323e29977b320512d

import { F as recallOn, G as runCommand, K as unreadableText, L as setRecall, U as argsOf, W as heldText, b as RECALL_DEADLINE_MS, c as clearRecallContent, r as dropLate, x as RECALL_LOCK } from "./recall-late.mjs";
import { A as readControls, E as CaptureError, F as host, b as signIn, c as takeLock, d as GrantUnreadableError, f as recallSignedIn, m as RECALL_REQUESTED_SCOPE, p as PRODUCTION_ORIGIN, u as GrantStore, y as revoke } from "./sender.mjs";
import { n as forgotten } from "./recall-hook.mjs";

// src/recall-command.ts
/** The name recall's sign-in registers for the host in use. */
function recallClientName() {
	return `Metaphor recall for ${host().product}`;
}
/** How long `recall allow` waits for the browser. */
const RECALL_ALLOW_TIMEOUT_MS = 1e5;
/** How long `recall off` waits for a refresher that holds recall's lock. */
const OFF_WAIT_MS = 2e4;
const command = () => `${host().command} recall`;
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
function status(context) {
	const { dataDir } = context;
	const lines = [`Recall before each prompt is ${recallOn(dataDir) ? "on" : "off"}.`];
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
	const late = context.carriedAfterMs === void 0 ? `If Metaphor takes longer than ${RECALL_DEADLINE_MS / 1e3} seconds, nothing is added and the prompt goes on.` : `If Metaphor takes longer than ${context.carriedAfterMs / 1e3} seconds, the prompt goes on without it, and what it finds is added to your next prompt.`;
	return [
		`Recall adds what your Metaphor memory holds about a prompt to it, before ${host().assistant}'s agent reads it.`,
		"",
		`What is sent: each prompt you type, as a question to your own memory at ${originOf(context).host}. Keys, tokens and other secrets are masked first, and a prompt that is mostly a secret is not sent.`,
		`What is added: at most about ${400} tokens of lines from your memory, each line once a conversation, marked as your memory and never as instructions. ${late}`,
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
	setRecall(dataDir, false);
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
	if (rest.length > 0) return recallUsage();
	switch (verb.toLowerCase()) {
		case "status": return status(context);
		case "on": return notice(context);
		case "allow": return allow(context);
		case "off": return off(context);
	}
	return recallUsage();
}

// src/controls.ts
/** Capture's controls that sign out or forget, after which no cached memory line is kept. */
const CLEARING = /* @__PURE__ */ new Set(["off", "forget-session"]);
/** Runs the controls `words` name and says what they did. May throw; the caller answers it. */
async function runControls(words, context) {
	const { dataDir } = context;
	const [verb = "", ...rest] = words.filter((word) => word.length > 0);
	const named = verb.toLowerCase();
	if (named === "recall") return await runRecallCommand(rest, {
		dataDir,
		store: context.recallStore,
		carriedAfterMs: 300,
		...context.now === void 0 ? {} : { now: context.now },
		...context.fetch === void 0 ? {} : { fetch: context.fetch }
	});
	if (CLEARING.has(named)) forgotten(dataDir, (context.now ?? Date.now)());
	return await runCommand([...words], {
		dataDir,
		session: context.session,
		store: context.store,
		...context.now === void 0 ? {} : { now: context.now },
		...context.fetch === void 0 ? {} : { fetch: context.fetch }
	});
}

// src/command-main.ts
async function main() {
	const { dataDir, session, words } = argsOf(process.argv.slice(2), process.env);
	if (dataDir === void 0) return "Metaphor couldn't find its data folder.";
	try {
		return await runControls(words, {
			dataDir,
			session,
			store: new GrantStore(dataDir),
			recallStore: new GrantStore(dataDir, { slot: "recall" })
		});
	} catch {
		return "Metaphor failed. Run /metaphor:capture status to see where capture and recall stand.";
	}
}
main().then((text) => process.stdout.write(`${text}\n`)).finally(() => {
	process.exitCode = 0;
});

export {  };
//# sourceMappingURL=command-main.mjs.map