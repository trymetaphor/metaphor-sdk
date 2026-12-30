// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/one-allow.ts 382f39d87cb56d910fed0ec1f717c834a561f7d9
//   src/recall-command.ts 7e304d2f8e600469e8ab3189cf56162f715f55c5
//   src/set-up.ts 38ffdda80782bd6a703307d44a9d01294c308b4b

import { B as holdsOff, F as alreadyOnText, K as pageText, L as captureHeldText, N as UNCONFIRMED, P as alreadyOnAloneText, S as setRecall, U as notDeletedText, V as leftOutText, W as notKnownText, X as signedInSinceText, Y as setUpSinceText, Z as signsInOnce, _t as RECALL_CACHE_DIR, at as afterRefused, ct as withoutNothingChanged, dt as LocksLostError, ft as RECALL_LOCK, gt as takeGrantLocks, ht as keepOne, it as unreadableText, lt as disconnectCapture, mt as endKept, nt as turnCaptureOn, ot as endRefused, r as RECALL_DEADLINE_MS, st as refusedText, ut as ALL_LOCKS, y as recallOn, z as heldText } from "./recall.mjs";
import { r as refreshBrief } from "./brief.mjs";
import { $ as toldLine, A as answerIn, B as revoke, C as recallSignedIn, E as RECALL_REQUESTED_SCOPE, F as originOf$1, Ft as mayUseTools, H as signIn, I as pkcePair, J as turnOff, Lt as signInMark, M as discover, Mt as markSignIn, N as exchange, O as REQUESTED_SCOPE, P as newState, R as register, Rt as toolsServeAll, St as deleteLedgers, T as PRODUCTION_ORIGIN, U as listenLoopback, V as saidNo, W as openBrowser, X as forgetTold, Z as markTold, _ as GrantUnreadableError, g as GrantStore, h as GrantReplacedError, ht as readControls, it as CaptureError, j as authorizeUrl, k as SIGN_IN_TIMEOUT_MS, w as CAPTURE_SCOPE, yt as signedIn, z as resourceOf, zt as host } from "./sender.mjs";
import { A as useGrantId, T as readBrief, i as dropLate, m as clearRecallContent, y as grantIdOf } from "./recall-late.mjs";
import { m as forgetDropped, u as deleteSpool } from "./spool.mjs";
import { t as captureOn } from "./session-context.mjs";
import { n as noteSetUp, o as ownTools, s as toolsOwner } from "./setup-line.mjs";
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
		...signsInOnce(context) ? [] : ["Recall signs in on its own, asking only for access to your memory. Capture's sign-in is separate."],
		"",
		`To allow it, run ${command()} allow. Your browser opens to sign in.`,
		...signsInOnce(context) ? [pageText(context.dataDir)] : [],
		`${command()} off turns it off and signs recall out.`
	].join("\n");
}
async function allow(context) {
	const { dataDir, store } = context;
	const now = context.now ?? Date.now;
	const origin = originOf(context);
	if (readControls(dataDir).exclusions === void 0) return unreadableText(dataDir);
	const once = signsInOnce(context) ? context.oneSignIn : void 0;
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
	const held = heldText(dataDir, void 0, now());
	lines.push(once !== void 0 ? alreadyOnText("Recall", `From your next prompt, what the account this computer is signed in to holds about it is added before ${host().assistant}'s agent reads it.`, once, held) : held === void 0 && lines.length === 0 ? alreadyOnAloneText("Recall", command()) : held === void 0 ? `Recall is on. From your next prompt, what your memory holds about it is added before ${host().assistant}'s agent reads it.` : `Recall is on. ${held}`, `${command()} off turns it off.`);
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
	if (!confirmed) lines.push(UNCONFIRMED);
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
	if (notOff !== void 0) throw notOff.error;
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

// src/one-allow.ts
/** Everything the page asks for at once. */
const ALL_SCOPE = "memory recall capture offline_access";
/** The grants asked for after the yes, in order: what each asks for, and the scope it must hold. */
const GRANTS = [
	{
		slot: "tools",
		scope: RECALL_REQUESTED_SCOPE,
		required: "memory"
	},
	{
		slot: "recall",
		scope: "memory recall offline_access",
		required: "recall"
	},
	{
		slot: "capture",
		scope: REQUESTED_SCOPE,
		required: CAPTURE_SCOPE
	}
];
/** The order the old grants go in: what sends the most first. */
const REMOVED = [
	"capture",
	"recall",
	"tools"
];
/**
* Signs the person in through one page and returns a grant for each thing they allowed. Throws a
* CaptureError when they say no, the time runs out or the server refuses: `scope-not-served` is a
* server from before the recall scope. Every grant got before a failure is revoked.
*/
async function signInAll(options = {}) {
	const fetchFn = options.fetch ?? fetch;
	const now = options.now ?? Date.now;
	const origin = originOf$1(options.origin ?? "https://mcp.metaphorlabs.io");
	const metadata = await discover(fetchFn, origin);
	const codes = /* @__PURE__ */ new Map();
	const ask = (clientId, redirectUri, scope, prompt) => {
		const { verifier, challenge } = pkcePair();
		const state = newState();
		return {
			url: authorizeUrl(metadata, {
				clientId,
				redirectUri,
				state,
				challenge,
				resource: resourceOf(origin),
				scope,
				...prompt === void 0 ? {} : { prompt }
			}),
			state,
			verifier
		};
	};
	let current;
	let askNext = () => {
		throw new CaptureError("callback");
	};
	let answered = 0;
	const accept = ({ query }) => {
		if (current === void 0) return void 0;
		const answer = answerIn(query, {
			state: current.state,
			issuer: metadata.issuer,
			issRequired: metadata.issParameter
		});
		if (answer === void 0) return void 0;
		const grant = answered === 0 ? void 0 : GRANTS[answered - 1];
		if ("error" in answer) {
			if (!saidNo(answer.error)) throw new CaptureError("scope-not-served");
			if (!(answer.error === "consent_required" && grant !== void 0) || grant.slot === "tools") throw new CaptureError("consent-refused");
		} else if (grant !== void 0) codes.set(grant.slot, {
			code: answer.code,
			verifier: current.verifier
		});
		const next = GRANTS[answered];
		answered += 1;
		if (next === void 0) return "done";
		current = askNext(next.scope);
		return { next: current.url };
	};
	const clientName = options.clientName ?? host().product;
	const listener = await (options.listen ?? listenLoopback)({
		timeoutMs: options.timeoutMs ?? 3e5,
		accept,
		done: "Signed in to Metaphor. You can close this tab."
	});
	const { redirectUri } = listener;
	let clientId;
	try {
		clientId = await register(fetchFn, metadata, redirectUri, ALL_SCOPE, clientName);
		askNext = (scope) => ask(clientId, redirectUri, scope, "none");
		current = ask(clientId, redirectUri, ALL_SCOPE);
		options.onUrl?.(current.url.href);
		await (options.open ?? openBrowser)(current.url);
		await listener.code;
	} finally {
		listener.close();
	}
	const got = /* @__PURE__ */ new Map();
	try {
		for (const { slot, required } of GRANTS) {
			const found = codes.get(slot);
			if (found === void 0) continue;
			got.set(slot, await exchange(fetchFn, origin, metadata, {
				clientId,
				...found,
				redirectUri,
				now: now(),
				required
			}));
		}
		const tools = got.get("tools");
		const recall = got.get("recall");
		const capture = got.get("capture");
		if (tools === void 0) throw new CaptureError("no-code");
		return {
			tools,
			...recall === void 0 ? {} : { recall },
			...capture === void 0 ? {} : { capture }
		};
	} catch (error) {
		await revokeEach(fetchFn, [...got.values()]);
		throw error;
	}
}
async function revokeEach(fetchFn, grants) {
	await Promise.all(grants.map((grant) => revoke(fetchFn, grant)));
}
/** Where each grant is kept. Only the tools' store warns: its warning speaks for all three. */
function storesOf(dataDir, options) {
	const { storeOf, warn } = options;
	return storeOf ?? ((slot) => new GrantStore(dataDir, {
		slot,
		...slot === "tools" && warn !== void 0 ? { warn } : {}
	}));
}
/**
* Keeps every grant in `grants`, in place of every grant kept before, for whichever use: they may be
* another person's. The old ones are all revoked and removed before the first new one is kept, so
* a process that dies at any point leaves grants of one sign-in, or none.
*
* Returns the uses whose old sign-in the server didn't confirm it ended, as when it can't be
* reached: gone from here, and live there until whoever made it disconnects it, or it runs out.
* The tokens aren't kept to try again: what is kept here belongs to one person.
*
* A failure revokes the new grants. One before the old are taken out changes nothing but the turns
* not sent yet, which may be deleted. After that the machine is signed out, as SignedOutError says.
* One that stalled while another process signed in leaves what is kept alone, and fails as
* `sign-in-replaced`.
*/
async function keepAll(dataDir, grants, options = {}) {
	const storeOf = storesOf(dataDir, options);
	const fresh = GRANTS.flatMap(({ slot }) => {
		const grant = grants[slot];
		return grant === void 0 ? [] : [{
			slot,
			grant,
			store: storeOf(slot)
		}];
	});
	try {
		return await swapAll(dataDir, fresh, storeOf, options);
	} catch (error) {
		await revokeEach(options.fetch ?? fetch, fresh.map(({ grant }) => grant));
		for (const { grant, store } of fresh) await store.removeEnded(grant);
		throw error;
	}
}
/** Swaps the sign-ins under every renewal's lock, so none can keep a grant of the old one meanwhile. */
async function swapAll(dataDir, fresh, storeOf, options) {
	const now = options.now ?? Date.now;
	const client = fresh[0]?.grant.clientId;
	if (client === void 0) throw new CaptureError("no-code");
	const locks = await takeGrantLocks(dataDir, ALL_LOCKS, options);
	if (locks === void 0) throw new CaptureError("sign-in-busy");
	let mine;
	let hadOld = false;
	let unconfirmed = [];
	try {
		const old = [];
		for (const slot of REMOVED) {
			const kept = await storeOf(slot).readAll(now());
			if (kept.unreadable) throw new CaptureError("keychain-locked");
			old.push(...kept.grants.map((grant) => ({
				slot,
				grant
			})));
		}
		hadOld = old.length > 0;
		locks.check();
		dropUnsent(dataDir);
		locks.check();
		markSignIn(dataDir, now(), client, options.by ?? {});
		mine = signInMark(dataDir);
		clearRecallContent(dataDir);
		dropLate(dataDir);
		forgetTold(dataDir);
		options.onMarked?.();
		const confirmed = await Promise.all(old.map(({ grant }) => revoke(options.fetch ?? fetch, grant)));
		unconfirmed = GRANTS.map(({ slot }) => slot).filter((slot) => old.some((each, at) => each.slot === slot && confirmed[at] !== true));
		try {
			for (const slot of REMOVED) await removeFor(storeOf(slot), now(), locks);
			for (const { slot, grant, store } of fresh) {
				locks.check();
				if (slot === "recall") useGrantId(dataDir, grantIdOf(grant));
				locks.check();
				await store.write(grant, locks.held);
				locks.check();
				store.unmarkEnded();
			}
			options.onKept?.();
			return unconfirmed;
		} catch (error) {
			if (error instanceof GrantReplacedError) throw new LocksLostError();
			if (error instanceof LocksLostError) throw error;
			for (const { store } of fresh) {
				locks.check();
				try {
					await store.remove(locks.held);
				} catch {}
			}
			clearRecallContent(dataDir);
			throw hadOld ? new SignedOutError(unconfirmed) : new CaptureError("keychain-refused");
		}
	} catch (error) {
		if (!(error instanceof LocksLostError)) throw error;
		if (mine === void 0 || signInMark(dataDir) !== mine) throw new CaptureError("sign-in-replaced");
		throw hadOld ? new SignedOutError(unconfirmed) : new CaptureError("sign-in-busy");
	} finally {
		locks.release();
	}
}
/**
* Removes what `store` holds, while the locks are held. Throws unless it is known to be gone: a locked
* keychain says nothing.
*/
async function removeFor(store, now, locks) {
	if (!await store.removeSurely(now, locks.held)) throw new CaptureError("keychain-refused");
}
/** The last sign-in was ended, and the new one wasn't kept. */
var SignedOutError = class extends CaptureError {
	/** The uses whose old sign-in the server didn't confirm it ended. */
	unconfirmed;
	constructor(unconfirmed) {
		super("signed-out");
		this.unconfirmed = unconfirmed;
	}
};
/**
* Deletes the turns not sent yet and the keys of those sent, or says they are still there. The
* sign-in that could forget the sent ones is ended next, so nothing here could use their keys.
*/
function dropUnsent(dataDir) {
	try {
		deleteSpool(dataDir);
		forgetDropped(dataDir);
		deleteLedgers(dataDir);
	} catch {
		throw new CaptureError("unsent-not-deleted");
	}
}
/**
* Signs the person in for everything with one page, and keeps what they allowed. Refuses before
* the browser opens while a kept grant can't be read, as from a locked keychain: it couldn't be
* put back or revoked. Returns what was allowed, for the caller to turn on or off, and what keepAll
* returns.
*
* `beforeKeep` runs once the person has answered, while the last sign-in is still kept: turning
* capture off then can still take back what it sent and the server hasn't saved. When it throws,
* the new grants are revoked and the last sign-in stays.
*/
async function connectAll(dataDir, options = {}) {
	const now = options.now ?? Date.now;
	const storeOf = storesOf(dataDir, options);
	for (const { slot } of GRANTS) if ((await storeOf(slot).readAll(now())).unreadable) throw new CaptureError("keychain-locked");
	const grants = await signInAll(options);
	try {
		await options.beforeKeep?.(grants);
	} catch (error) {
		await revokeEach(options.fetch ?? fetch, [
			grants.tools,
			grants.recall,
			grants.capture
		].filter((grant) => grant !== void 0));
		throw error;
	}
	const unconfirmed = await keepAll(dataDir, grants, options);
	return {
		...grants,
		unconfirmed
	};
}

// src/set-up.ts
/** How long it waits for the browser: under the two minutes Claude Code gives a skill's command. */
const SET_UP_TIMEOUT_MS = 1e5;
/** Brings the tools' connection up to date in a session already open. */
const RECONNECT_COMMAND = "/mcp reconnect plugin:metaphor:metaphor";
const failedTexts = (command) => ({
	"sign-in-timed-out": `The sign-in didn't finish in time. Run ${command} again.`,
	"sign-in-closed": `The sign-in didn't finish. Run ${command} again.`,
	"sign-in-busy": `Another session is using the sign-in. Run ${command} again in a minute.`,
	"sign-in-replaced": "Metaphor was set up in another session meanwhile, so nothing has changed here.",
	"consent-refused": "You said no in the browser, so nothing has changed.",
	"scope-not-served": "Metaphor can't set this up just now. Nothing has changed. Try again later.",
	"keychain-locked": `Your keychain is locked. Unlock it, then run ${command} again.`,
	"keychain-refused": "Your keychain didn't keep the sign-in, so nothing has changed.",
	"signed-out": `Your last sign-in was ended, but your keychain didn't keep the new one. You are signed out. Run ${command} again.`,
	"unsent-not-deleted": `Some messages typed before this sign-in couldn't be deleted, so nothing has changed. Run ${command} again.`,
	network: "Metaphor couldn't be reached. Nothing has changed. Try again later.",
	"metadata-unavailable": "Metaphor couldn't be reached. Nothing has changed. Try again later."
});
const FAILED_OTHERWISE = "The sign-in failed, so nothing has changed.";
/** Ends a sign-in Claude Code itself made from `/mcp`, before setup. */
const LOGOUT_COMMAND = "claude mcp logout plugin:metaphor:metaphor";
/** A new sign-in is for the window it was made in and those started after it. */
const RESTART_OTHERS = "Restart any other Claude Code window that is open. Until then it recalls and saves nothing.";
/** The same where the memory tools can't tell which windows started after setup. */
const RESTART_OTHERS_FIRST = "Restart any other Claude Code window before anyone uses it. Until then its memory tools use this sign-in.";
/** Said where Claude Code may hold a sign-in of its own, which setup neither uses nor can end. */
const OLD_TOOLS_SIGN_IN = `If anyone signed in through /mcp on this computer before, end that sign-in too: run ${LOGOUT_COMMAND} in a terminal.`;
/** How to use the memory tools in the window setup ran in. */
const hereText = ({ dataDir, env }) => mayUseTools(dataDir, env ?? process.env) ? `To use the memory tools in this session, run ${RECONNECT_COMMAND}.` : "To use the memory tools in this window, restart Claude Code.";
/** Said when nothing setup kept is still there as it ends. */
const endedElsewhere = (command) => `Metaphor was turned off or set up in another session meanwhile, so this sign-in has ended. Run ${command} to sign in again.`;
const SLOTS = [
	"tools",
	"recall",
	"capture"
];
const USE = {
	tools: "the memory tools",
	recall: "auto recall",
	capture: "auto capture"
};
/** Says which old sign-ins may still be live on the server, and who can end them. */
const unconfirmedText = (slots) => slots.length === 0 ? [] : [`Metaphor couldn't confirm it ended the last sign-in for ${listed(slots.map((slot) => USE[slot]))}. It is deleted here. Whoever made it can end it with Disconnect, in the console's Agents & MCP page.`];
/** "a", "a and b" or "a, b and c". */
function listed(names) {
	if (names.length < 2) return names.join("");
	return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}
/**
* Signs the person in through one page, turns recall and capture on or off as they left it, and
* says what is on. Every sign-in kept here before ends. A no, or a failure, turns nothing on.
*/
async function setUp(context) {
	const { dataDir, storeOf, again } = context;
	const now = context.now ?? Date.now;
	if (readControls(dataDir).exclusions === void 0) return unreadableText(dataDir);
	const claudes = toolsOwner(dataDir, context.env?.CLAUDE_PLUGIN_ROOT ?? "") === "claude";
	let fileNotice;
	let grants;
	let allowed;
	const leftOff = [];
	const notEnded = [];
	const notDeleted = [];
	const note = (slot, { confirmed, left }) => {
		if (left === "replaced" || left === "unknown") return;
		if (left !== void 0) notDeleted.push(slot);
		else if (!confirmed) notEnded.push(slot);
	};
	const unconfirmed = (rest) => unconfirmedText(SLOTS.filter((slot) => notEnded.includes(slot) || rest.includes(slot)));
	let turningOff = false;
	try {
		grants = await connectAll(dataDir, {
			storeOf,
			by: {
				session: context.session,
				env: context.env ?? process.env
			},
			onMarked: () => {
				ownTools(dataDir);
			},
			onKept: () => {
				if (allowed?.recall !== void 0) setRecall(dataDir, true);
				else if (recallOn(dataDir)) setRecall(dataDir, false);
				if (allowed?.capture !== void 0) turnCaptureOn(dataDir);
				else if (readControls(dataDir).on) turnOff(dataDir);
			},
			beforeKeep: async (answered) => {
				allowed = answered;
				if (allowed.recall === void 0 && (recallOn(dataDir) || recallSignedIn(dataDir))) {
					turningOff = true;
					note("recall", await recallOff(context));
					leftOff.push("Auto recall");
				}
				if (allowed.capture === void 0 && (captureOn(dataDir) || signedIn(dataDir))) {
					turningOff = true;
					note("capture", await captureOff(context));
					leftOff.push("Auto capture");
				}
			},
			timeoutMs: SET_UP_TIMEOUT_MS,
			warn: (message) => {
				fileNotice = message;
			},
			...context.origin === void 0 ? {} : { origin: context.origin },
			...context.fetch === void 0 ? {} : { fetch: context.fetch },
			...context.now === void 0 ? {} : { now: context.now },
			...context.sleep === void 0 ? {} : { sleep: context.sleep },
			...context.open === void 0 ? {} : { open: context.open },
			...context.listen === void 0 ? {} : { listen: context.listen }
		});
	} catch (error) {
		const failed = (error instanceof CaptureError ? failedTexts(again.setUp)[error.code] : void 0) ?? FAILED_OTHERWISE;
		const lines = [turningOff ? withoutNothingChanged(failed) : failed];
		if (leftOff.length > 0) {
			const are = leftOff.length === 1 ? "is" : "are";
			lines.push(`${listed(leftOff)} ${are} off, as you chose on the page.`);
		}
		if (notDeleted.length > 0) lines.push(`The last sign-in for ${listed(notDeleted.map((slot) => USE[slot]))} is still kept here. /metaphor:setup off ends it.`);
		lines.push(...unconfirmed(error instanceof SignedOutError ? error.unconfirmed : []));
		return lines.join("\n");
	}
	noteSetUp(dataDir);
	const { clientId } = grants.tools;
	const holds = async (slot) => {
		try {
			return (await storeOf(slot).read(now()))?.clientId === clientId;
		} catch {
			return true;
		}
	};
	if (grants.recall !== void 0 && await holds("recall")) await fetchBrief(context);
	const toolsHeld = await holds("tools");
	const recallHeld = grants.recall !== void 0 && await holds("recall");
	const captureHeld = grants.capture !== void 0 && await holds("capture");
	const tools = toolsHeld && !storeOf("tools").ended();
	const recall = recallHeld && recallOn(dataDir);
	const capture = captureHeld && readControls(dataDir).on;
	if (!tools && !recall && !capture) return [endedElsewhere(again.setUp), ...unconfirmed(grants.unconfirmed)].join("\n");
	const lines = [`Metaphor is on: ${listed([
		...tools ? ["memory tools"] : [],
		...recall ? ["auto recall"] : [],
		...capture ? ["auto capture"] : []
	])}.${tools ? ` ${hereText(context)}` : ""}`];
	lines.push(toolsServeAll(dataDir) ? RESTART_OTHERS_FIRST : RESTART_OTHERS, ...unconfirmed(grants.unconfirmed), ...claudes ? [OLD_TOOLS_SIGN_IN] : []);
	if (!tools) lines.push(`The memory tools are signed out. Run ${again.setUp} to sign in again.`);
	if (!recall) lines.push(`Auto recall is off. Run ${again.recall} to turn it on.`);
	if (!capture) lines.push(`Auto capture is off. Run ${again.capture} to turn it on.`);
	const held = capture ? captureHeldText({
		dataDir,
		session: context.session,
		env: context.env ?? process.env
	}, now()) : recall ? heldText(dataDir, context.session, now()) : void 0;
	if (held !== void 0) lines.push(held);
	if (capture) {
		const line = toldLine();
		context.onNotice?.({
			line,
			done(shown) {
				if (shown) markTold(dataDir);
			}
		});
		lines.push(line);
	}
	if (fileNotice !== void 0) lines.push(fileNotice);
	return lines.join("\n");
}
/** Fetches recall's brief, so the first session after setup starts with lines, not the second. */
async function fetchBrief(context) {
	const { dataDir } = context;
	await refreshBrief({
		dataDir,
		env: context.env ?? process.env,
		now: (context.now ?? Date.now)(),
		store: context.storeOf("recall"),
		origin: context.origin ?? "https://mcp.metaphorlabs.io",
		maxMs: ALLOW_BRIEF_MS,
		...context.fetch === void 0 ? {} : { fetch: context.fetch },
		...context.startRefresh === void 0 ? {} : { startRefresh: context.startRefresh }
	});
}
const recallOff = (context) => endRecall({
	...context,
	store: context.storeOf("recall")
});
async function captureOff(context) {
	const store = context.storeOf("capture");
	const { confirmed, left } = await disconnectCapture(context.dataDir, {
		store,
		...context.fetch === void 0 ? {} : { fetch: context.fetch },
		...context.now === void 0 ? {} : { now: context.now },
		...context.sleep === void 0 ? {} : { sleep: context.sleep }
	});
	return {
		confirmed,
		...left === void 0 ? {} : { left }
	};
}

export { runRecallCommand as a, recallStanding as i, OLD_TOOLS_SIGN_IN as n, setUp as r, LOGOUT_COMMAND as t };
//# sourceMappingURL=set-up.mjs.map