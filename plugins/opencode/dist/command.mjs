// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   ../claude-code/src/args.ts d9976eb65e1b1a81741eb27f940bd391877997a9
//   ../claude-code/src/brief.ts 903d6798c3fa8ab6b397a9995003898d19a82223
//   ../claude-code/src/recall-command.ts e4de7f11603f0a47730ba27dddfe4fc9ea33cbc7
//   ../core/src/recall-command.ts 44c5905a3fe91796a76738b45a9115bf3dc4692b
//   src/command.ts ec40395ac4b8c926e274adbb34de48e413bb5982
//   src/controls.ts 8a88db712bb8cce0c62e770cdd3046f125ccdaa4

import { $ as pageText, A as signInNow, B as UNCONFIRMED, Bt as captureEnvOff, Ct as GrantStore, D as recallOn, Dt as PRODUCTION_ORIGIN, Et as recallSignedIn, F as RECALL_CACHE_DIR, Ft as request, G as failedText, Gt as signedIn, H as alreadyOnText, I as BRIEF_OUTCOMES_FIELD, It as signInMark, J as leftOutText, Jt as useHost, K as heldText, L as pluginDataDir, M as usableGrant, Mt as signIn, Ot as RECALL_REQUESTED_SCOPE, P as within, Pt as CaptureError, Q as offTargets, R as printAnswer, S as bounded, T as markRefused, U as argsOf, V as alreadyOnAloneText, Vt as readControls, W as captureOffText, X as notDeletedText, Y as noDataText, Z as notKnownText, _ as useGrantId, _t as sayUnconfirmed, at as tooLong, b as RECALL_DEADLINE_MS, c as currentGrantId, ct as unreadableText, d as grantIdOf, dt as endRefused, et as runCommand, f as noteBriefFailed, ft as refusedText, g as readBrief, gt as keepOne, h as putBrief, ht as endKept, i as dropLate, it as standing, j as startRefresh, k as setRecall, l as forgetMark, lt as usageOf, m as noteSaysWhy, mt as RECALL_LOCK, n as OPENCODE, nt as setUpSinceText, o as erased, ot as tooLongText, p as noteFirstGrantId, pt as OffNotNotedError, q as holdsOff, qt as host, r as clearedAround, rt as signedInSinceText, s as clearRecallContent, st as turnCaptureOff, tt as runOff, u as forgotSince, ut as afterRefused, w as erasedOf, wt as GrantUnreadableError, z as CAPTURE_ON } from "./host.mjs";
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

// ../claude-code/src/brief.ts
/** Where the server serves the brief, on the MCP host. */
const BRIEF_PATH = "/recall/brief";
/** The longest a brief fetch runs. */
const BRIEF_MAX_MS = 6e4;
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

// ../claude-code/src/recall-command.ts
/** The name recall's sign-in registers for the host in use. */
function recallClientName() {
	return `Metaphor recall for ${host().product}`;
}
/** How long `recall allow` waits for the browser. */
const RECALL_ALLOW_TIMEOUT_MS = 1e5;
/** How long `recall allow` waits for the sign-in's first brief before it answers. */
const ALLOW_BRIEF_MS = 5e3;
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
	"sign-in-busy": `Another session is using the sign-in. Run ${command()} allow again in a minute.`,
	"sign-in-replaced": "Metaphor was set up in another session meanwhile, so nothing has changed here.",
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
	if (recallOn(dataDir) && recallSignedIn(dataDir)) lines.push(...leftOutText(context.oneSignIn));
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
		return [
			already,
			...leftOutText(context.oneSignIn),
			...held === void 0 ? [] : [held]
		].join("\n");
	}
	const after = context.carriedAfterMs;
	const late = after === void 0 ? ` If Metaphor takes longer than ${secondsOf(RECALL_DEADLINE_MS)}, nothing is added and the prompt goes on.` : after > 0 ? ` If Metaphor takes longer than ${secondsOf(after)}, the prompt goes on without it, and what it finds is added to your next prompt.` : "";
	return [
		after === 0 ? `Recall adds what your Metaphor memory holds about a prompt to your next one, if it finds it in time, before ${host().assistant}'s agent reads it. Your prompt never waits for it.` : `Recall adds what your Metaphor memory holds about a prompt to it, before ${host().assistant}'s agent reads it.`,
		"",
		`What is sent: each prompt you type, as a question to your own memory at ${originOf(context).host}. Keys, tokens and other secrets are masked first, and a prompt that is mostly a secret is not sent. Masking can't catch every password, so don't paste one.`,
		`What is added: at most about ${400} tokens of lines from your memory and past chats, each line once a conversation, marked as your memory and never as instructions.${late}`,
		"Never sent: prompts from background agents, paused sessions, and folders capture skips, such as those that hold a .metaphor/no-capture file.",
		...context.oneSignIn !== void 0 ? [] : ["Recall signs in on its own, asking only for access to your memory. Capture's sign-in is separate."],
		"",
		`To allow it, run ${command()} allow. Your browser opens to sign in.`,
		...context.oneSignIn === void 0 ? [] : [pageText(context.dataDir, context.oneSignIn)],
		`${command()} off turns it off and signs recall out.`
	].join("\n");
}
async function allow(context) {
	const { dataDir, store } = context;
	const now = context.now ?? Date.now;
	const origin = originOf(context);
	if (readControls(dataDir).exclusions === void 0) return unreadableText(dataDir);
	const once = context.oneSignIn;
	const mark = signInMark(dataDir);
	if (once !== void 0 && mark === "unreadable") return once.signIn();
	let kept;
	try {
		kept = await store.read(now());
	} catch (error) {
		if (error instanceof GrantUnreadableError) return signInFailed()["keychain-locked"] ?? "";
		throw error;
	}
	const lines = [];
	if (once !== void 0 && mark === void 0) return once.signIn();
	if (store.ended() || !store.notedFor()) kept = void 0;
	if (kept === void 0 || kept.origin !== origin.origin) {
		if (once !== void 0) return once.signIn();
		if (signInMark(dataDir) !== void 0) return signInFailed()["sign-in-replaced"] ?? "";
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
		try {
			await keepOne(dataDir, store, grant, RECALL_LOCK, {
				...context,
				before: () => {
					clearRecallContent(dataDir);
					dropLate(dataDir);
					useGrantId(dataDir, grantIdOf(grant));
				}
			});
		} catch (error) {
			const code = error instanceof CaptureError ? error.code : "keychain-refused";
			return signInFailed()[code] ?? "The sign-in failed, so recall stays off.";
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
	if (!recallOn(dataDir) || !recallSignedIn(dataDir)) return `Recall was turned off, or Metaphor was set up, in another session meanwhile. ${recallStanding(dataDir)} Run ${command()} allow to turn it on.`;
	const joined = mark !== void 0 && once?.join(mark) === true;
	const captures = readControls(dataDir).on && signedIn(dataDir);
	const held = heldText(dataDir, void 0, now());
	lines.push(once !== void 0 ? alreadyOnText("Recall", `From your next prompt, what the account this computer is signed in to holds about it is added before ${host().assistant}'s agent reads it.`, once, held) : held === void 0 && lines.length === 0 ? alreadyOnAloneText("Recall", command()) : held === void 0 ? `Recall is on. From your next prompt, what your memory holds about it is added before ${host().assistant}'s agent reads it.` : `Recall is on. ${held}`, ...joined && captures && !captureEnvOff(context.env ?? process.env) ? [`${CAPTURE_ON} is on in this chat too.`] : [], ...once !== void 0 && !captures ? [captureOffText(`${host().command} allow`)] : [], `${command()} off turns it off.`);
	return lines.join("\n");
}
async function off(context) {
	const { confirmed, left } = await endRecall(context);
	const again = context.offAgain ?? `${command()} off`;
	if (left === "replaced") {
		const { dataDir } = context;
		return setUpSinceText(recallOn(dataDir), recallStanding(dataDir), again);
	}
	if (left === "another") {
		const { dataDir } = context;
		return signedInSinceText("recall", recallOn(dataDir), recallStanding(dataDir), again);
	}
	if (left !== void 0) return `Recall is off. ${notDeletedText(left, again)}`;
	const lines = ["Recall is off, and this machine is signed out of recall."];
	if (!confirmed) {
		sayUnconfirmed(context.store);
		lines.push(UNCONFIRMED);
	}
	return lines.join("\n");
}
/** Turns recall off, and ends its sign-in. */
async function endRecall(context) {
	const { dataDir, store } = context;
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
			try {
				clearRecallContent(dataDir);
			} catch {}
		}
	}
	const mark = signInMark(dataDir);
	const off = await endKept(dataDir, store, RECALL_LOCK, mark, {
		...context,
		last: () => {
			if (notOff === void 0 && recallOn(dataDir)) setRecall(dataDir, false);
		}
	});
	if (notOff !== void 0) throw new OffNotNotedError(notOff.error, off.confirmed);
	return off;
}
/** What `recall …` prints for `words`, the words after `recall`. */
async function runRecallCommand(words, context) {
	const [verb = "status", ...rest] = words;
	if (holdsOff(words)) return off(context);
	const ended = await endRefused(context.dataDir, context.store, RECALL_LOCK, () => {
		setRecall(context.dataDir, false);
	}, context);
	const allowing = `${command()} allow`;
	const refused = ended === void 0 ? void 0 : refusedText(ended, allowing);
	const why = refused === void 0 ? "" : `\n${refused}`;
	switch (rest.length > 0 ? void 0 : verb.toLowerCase()) {
		case "status": return `${status(context)}${why}`;
		case "on": return `${notice(context)}${why}`;
		case "allow": {
			const text = await allow(context);
			if (ended === void 0) return text;
			const { dataDir } = context;
			return afterRefused(text, ended, {
				signedIn: recallOn(dataDir) && recallSignedIn(dataDir),
				stands: recallStanding(dataDir),
				allow: allowing
			});
		}
	}
	return notKnownText(recallStanding(context.dataDir), recallUsage(), refused);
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
		const capture = (captureWords) => {
			const commandContext = {
				dataDir,
				session,
				store: storeOf(dataDir, "capture"),
				env,
				...options.onNotice === void 0 ? {} : { onNotice: options.onNotice }
			};
			return verb?.toLowerCase() === "forget-session" ? clearedAround(dataDir, (onForgot) => runCommand(captureWords, {
				...commandContext,
				onForgot
			})) : runCommand(captureWords, commandContext);
		};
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
	} catch (error) {
		return failedText(dataDir, recallStanding(dataDir), error);
	}
}

// src/command.ts
printAnswer((onNotice) => commandOutput(process.argv.slice(2), process.env, { onNotice })).then((code) => {
	process.exitCode = code;
});

export {  };
//# sourceMappingURL=command.mjs.map