// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/account.ts f388f7c80f4b4e688d8c1dc8a17dcff4a4202d4a
//   src/command-main.ts 7e3e133790977da7938655d657f02aff983f1157
//   src/command.ts 5492f0812c194a7332fc15dd50a45523cc19a602
//   src/forget.ts b2df4e25d629d7649ab991c739d90938268ea88e

import { C as takeKeys, D as dropKeys, O as spooled, S as recentKeys, _ as host, b as forgotten, f as CONFIG_FILE, h as signedIn, k as writeAtomic, m as readConfig, o as retryAfterOf, r as turnOff, s as CaptureError, t as dataDirOf, u as request, v as countKeys, w as SPOOL_DIR, y as deleteLedgers } from "./capture.mjs";
import { a as renew, c as GrantNotKeptError, d as PRODUCTION_ORIGIN, f as REQUESTED_SCOPE, h as signIn, i as readState, l as GrantStore, m as revoke, n as STATE_FILE, p as originOf, r as readGrant, s as takeLock, t as SERVER_OFF_FILE, u as GrantUnreadableError } from "./sender.mjs";
import { r as sessionIdOf } from "./payload.mjs";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

// src/forget.ts
/** Where the server forgets captured turns, under the MCP host. */
const FORGET_PATH = "/capture/forget";
/** The most keys one forget names (packages/shared/src/mcp-gate.ts, MAX_CAPTURE_FORGET_KEYS). */
const MAX_FORGET_KEYS = 50;
/** The most keys an off takes back: 40 requests. */
const MAX_DROP_KEYS = 2e3;
/**
* How far back an off looks for turns still waiting. A turn waits at most KEY_FAILED_DAYS (7,
* open/contract) while the business's model key fails, and a day is added for clocks that differ.
*/
const DROP_MAX_AGE_MS = 6912e5;
/**
* How long an off spends taking turns back, lock wait included, before it signs out. The skill's
* command has two minutes in all: past this, a request (REQUEST_TIMEOUT_MS) and the revoke still
* fit, so a slow server never keeps the sign-in alive.
*/
const DROP_BUDGET_MS = 45e3;
/** How long a forget-session waits for a send under way to finish. */
const LOCK_WAIT_MS = 1e4;
const LOCK_POLL_MS = 250;
/** Refresh an access token this long before it ends. */
const EXPIRY_MARGIN_MS = 6e4;
async function forgetBatch(fetchFn, origin, accessToken, keys, now) {
	let answer;
	try {
		answer = await request(fetchFn, new URL(FORGET_PATH, origin), {
			method: "POST",
			headers: {
				authorization: `Bearer ${accessToken}`,
				"content-type": "application/json"
			},
			body: JSON.stringify({ keys })
		});
	} catch {
		return {
			kind: "unavailable",
			retryAfterMs: void 0
		};
	}
	const retryAfterMs = retryAfterOf(answer.headers.get("retry-after"), now);
	if (answer.status === 202) return {
		kind: "forgotten",
		taken: takenOf(answer.json, keys)
	};
	if (answer.status === 401) return { kind: "unauthorized" };
	if (answer.status === 429) return {
		kind: "limited",
		retryAfterMs
	};
	if (answer.status === 408 || answer.status >= 500) return {
		kind: "unavailable",
		retryAfterMs
	};
	return { kind: "refused" };
}
/**
* How many of `keys` the answer `json` names as taken back before they were saved. Only keys
* this batch sent count, each once, so an answer can never say more were taken than were sent.
*/
function takenOf(json, keys) {
	if (typeof json !== "object" || json === null) return 0;
	const dropped = Reflect.get(json, "dropped");
	if (!Array.isArray(dropped)) return 0;
	const sent = new Set(keys);
	return new Set(dropped.filter((key) => typeof key === "string" && sent.has(key))).size;
}
/**
* Takes back the turns this machine sent that the server has kept but not yet saved, as capture
* is turned off (docs/auto-capture-design.md, section 4). The keys come from every session's
* ledger written in the last DROP_MAX_AGE_MS, newest first, at most MAX_DROP_KEYS, and go to POST
* /capture/forget with `waiting_only`, MAX_FORGET_KEYS a request. The server takes back only what
* still waits: nothing written is forgotten, and no forget is made, so what was kept before the
* off stays. A key it never kept, or already wrote, takes nothing.
*
* It runs once capture is off, so nothing new is spooled, and under the sender lock, so no send
* has a turn out: a turn sent before it is kept on the server by the time it asks. A send that
* holds the lock past LOCK_WAIT_MS is not waited for, and the drop goes ahead. It sends no request
* past DROP_BUDGET_MS, so the off always reaches its revoke. The ledgers are left as they are. A server's answer never makes it throw, and a failure stops at the batch it reached.
*/
async function dropWaiting(options) {
	const { dataDir, store, onRenewed } = options;
	const now = options.now ?? Date.now;
	const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
	const fetchFn = options.fetch ?? fetch;
	const started = now();
	let lock = takeLock(dataDir, now());
	for (let waited = 0; lock === void 0 && waited < LOCK_WAIT_MS; waited += LOCK_POLL_MS) {
		await sleep(LOCK_POLL_MS);
		lock = takeLock(dataDir, now());
	}
	try {
		const { keys, more } = recentKeys(dataDir, now(), DROP_MAX_AGE_MS, MAX_DROP_KEYS);
		if (keys.length === 0) return {
			taken: 0,
			incomplete: more
		};
		let incomplete = more || lock === void 0;
		let taken = 0;
		const kept = await readGrant(store, now());
		if (kept === "unreadable" || kept === void 0) return {
			taken,
			incomplete: true
		};
		let origin;
		try {
			origin = originOf(kept.origin).origin;
		} catch {
			return {
				taken,
				incomplete: true
			};
		}
		let grant = kept;
		let refreshed = false;
		try {
			for (let done = 0; done < keys.length;) {
				if (now() - started >= 45e3) return {
					taken,
					incomplete: true
				};
				lock?.touch(now());
				if (grant.accessExpiresAt - EXPIRY_MARGIN_MS <= now()) {
					const renewed = await renew(fetchFn, store, grant, now(), origin, dataDir, onRenewed);
					if (typeof renewed === "string") return {
						taken,
						incomplete: true
					};
					grant = renewed.grant;
					refreshed = true;
				}
				const batch = keys.slice(done, done + 50);
				const answer = await dropBatch(fetchFn, origin, grant.accessToken, batch);
				if (answer === "unauthorized") {
					if (refreshed) return {
						taken,
						incomplete: true
					};
					const renewed = await renew(fetchFn, store, grant, now(), origin, dataDir, onRenewed);
					if (typeof renewed === "string") return {
						taken,
						incomplete: true
					};
					grant = renewed.grant;
					refreshed = true;
					continue;
				}
				if (answer === "failed") {
					incomplete = true;
					break;
				}
				taken += answer;
				done += batch.length;
				refreshed = false;
			}
		} catch {
			return {
				taken,
				incomplete: true
			};
		}
		return {
			taken,
			incomplete
		};
	} finally {
		lock?.release();
	}
}
/** Sends one drop: how many of `keys` were taken back, or why none were. */
async function dropBatch(fetchFn, origin, accessToken, keys) {
	let answer;
	try {
		answer = await request(fetchFn, new URL(FORGET_PATH, origin), {
			method: "POST",
			headers: {
				authorization: `Bearer ${accessToken}`,
				"content-type": "application/json"
			},
			body: JSON.stringify({
				keys,
				waiting_only: true
			})
		});
	} catch {
		return "failed";
	}
	if (answer.status === 200) return takenOf(answer.json, keys);
	if (answer.status === 401) return "unauthorized";
	return "failed";
}
/** Forgets `session`'s captured turns. A server's answer never makes it throw. */
async function forgetSession(options) {
	const { dataDir, session, store } = options;
	const now = options.now ?? Date.now;
	const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
	const fetchFn = options.fetch ?? fetch;
	const origin = originOf(options.origin ?? "https://mcp.metaphorlabs.io").origin;
	let lock = takeLock(dataDir, now());
	for (let waited = 0; lock === void 0 && waited < LOCK_WAIT_MS; waited += LOCK_POLL_MS) {
		await sleep(LOCK_POLL_MS);
		lock = takeLock(dataDir, now());
	}
	if (lock === void 0) return {
		forgotten: 0,
		taken: 0,
		dropped: 0,
		left: 0,
		stop: "busy"
	};
	try {
		const keys = takeKeys(dataDir, session);
		const dropped = dropKeys(dataDir, keys);
		let done = 0;
		let taken = 0;
		const stopped = (stop, retryAfterMs) => ({
			forgotten: done - taken,
			taken,
			dropped,
			left: keys.length - done,
			stop,
			...retryAfterMs === void 0 ? {} : { retryAfterMs }
		});
		if (keys.length === 0) return {
			forgotten: 0,
			taken: 0,
			dropped,
			left: 0
		};
		const kept = await readGrant(store, now());
		if (kept === "unreadable") return stopped("unreadable");
		if (kept === void 0 || kept.origin !== origin) return stopped("signed-out");
		let grant = kept;
		let refreshed = false;
		while (done < keys.length) {
			if (!lock.held()) return stopped("busy");
			lock.touch(now());
			if (grant.accessExpiresAt - EXPIRY_MARGIN_MS <= now()) {
				const renewed = await renew(fetchFn, store, grant, now(), origin, dataDir);
				if (renewed === "signed-out") return stopped("signed-out");
				if (renewed === "retry") return stopped("unavailable");
				grant = renewed.grant;
				refreshed = true;
			}
			const batch = keys.slice(done, done + 50);
			const answer = await forgetBatch(fetchFn, origin, grant.accessToken, batch, now());
			switch (answer.kind) {
				case "forgotten":
					forgotten(dataDir, session, batch);
					done += batch.length;
					taken += answer.taken;
					refreshed = false;
					continue;
				case "unauthorized": {
					if (refreshed) return stopped("signed-out");
					const renewed = await renew(fetchFn, store, grant, now(), origin, dataDir);
					if (renewed === "signed-out") return stopped("signed-out");
					if (renewed === "retry") return stopped("unavailable");
					grant = renewed.grant;
					refreshed = true;
					continue;
				}
				case "limited": return stopped("limited", answer.retryAfterMs);
				case "unavailable": return stopped("unavailable", answer.retryAfterMs);
				case "refused": return stopped("refused");
			}
		}
		return {
			forgotten: done - taken,
			taken,
			dropped,
			left: 0
		};
	} finally {
		lock.release();
	}
}

// src/account.ts
/**
* Signs the person in through their browser and keeps the grant. Returns where it is kept;
* `file` means the machine has no keychain, and `warn` has told the person so once.
*
* Refuses, before the browser opens, while the kept grant can't be read (a locked keychain):
* the old grant couldn't be revoked, and would stay live on the server with no one holding it.
* Otherwise the old grant is revoked, best effort, once the new one is granted. A new grant the
* keychain won't keep is revoked too, so no grant is left live that nothing here holds.
*/
async function connectCapture(dataDir, options = {}) {
	const store = options.store ?? new GrantStore(dataDir, options.warn ? { warn: options.warn } : {});
	const now = options.now ?? Date.now;
	const fetchFn = options.fetch ?? fetch;
	let old;
	try {
		old = await store.read(now());
	} catch (error) {
		if (error instanceof GrantUnreadableError) throw new CaptureError("keychain-locked");
		throw error;
	}
	const { scope: _scope, clientName: _clientName, ...asked } = options;
	const grant = await signIn({
		...asked,
		scope: REQUESTED_SCOPE
	});
	if (old !== void 0 && old.refreshToken !== grant.refreshToken) await revoke(fetchFn, old);
	try {
		return await store.write(grant);
	} catch (error) {
		await revoke(fetchFn, grant);
		if (error instanceof GrantNotKeptError) throw new CaptureError("keychain-refused");
		throw error;
	}
}
/**
* Turns capture off: the controls say off, the turns sent but not yet saved are taken back
* (`dropWaiting`) while the grant still works, every grant found is revoked on the server when it
* can be reached and deleted here whether or not, then the spool, counts, backoff, session
* ledgers and the server's off are deleted. The grant goes before the files, so a file that can't
* be deleted never leaves it behind. `confirmed` is true only when there was a grant and the
* server confirmed revoking every one found, with nowhere left unread; `waiting` says what was
* taken back, and whether some turns may still be saved.
*/
async function disconnectCapture(dataDir, options = {}) {
	turnOff(dataDir);
	const store = options.store ?? new GrantStore(dataDir);
	let confirmed = false;
	let waiting = {
		taken: 0,
		incomplete: true
	};
	const renewed = [];
	try {
		try {
			waiting = await dropWaiting({
				dataDir,
				store,
				onRenewed: (grant) => renewed.push(grant),
				...options.fetch ? { fetch: options.fetch } : {},
				...options.now ? { now: options.now } : {},
				...options.sleep ? { sleep: options.sleep } : {}
			});
		} catch {}
		try {
			const all = await store.readAll((options.now ?? Date.now)());
			confirmed = !all.unreadable && all.grants.length > 0;
			const tokens = new Set(all.grants.map((grant) => grant.refreshToken));
			const grants = [...all.grants, ...renewed.filter((grant) => !tokens.has(grant.refreshToken))];
			for (const grant of grants) if (!await revoke(options.fetch ?? fetch, grant)) confirmed = false;
		} finally {
			await store.remove();
		}
	} finally {
		rmSync(join(dataDir, STATE_FILE), { force: true });
		rmSync(join(dataDir, SERVER_OFF_FILE), { force: true });
		deleteLedgers(dataDir);
	}
	return {
		confirmed,
		waiting
	};
}

// src/command.ts
/**
* How long `allow` waits for the browser. The skill's command has two minutes in all, and one
* that runs out aborts the skill with nothing said.
*/
const ALLOW_TIMEOUT_MS = 1e5;
/** The usage line for a host's command. */
function usageOf(command) {
	return [
		`Usage: ${command} [status | on | allow | off | forget-session]`,
		"",
		"  status          Whether capture is on, and what waits to be sent.",
		"  on              What capture sends, and how to allow it.",
		"  allow           Sign in if needed, and turn capture on.",
		"  off             Turn capture off, sign this machine out and delete what waits here.",
		"  forget-session  Forget what this session captured."
	].join("\n");
}
/** Claude Code's usage, as the plugin's own command prints it. */
const USAGE = usageOf("/metaphor:capture");
const WHERE = {
	keychain: "in the macOS keychain",
	"secret-service": "in your system keychain",
	file: "in a file only you can read, as this machine has no keychain"
};
const serverOffText = () => `Metaphor turned capture off: you turned it off in the console, or your business's owner turned it off for everyone. Turn it on in the console's Agents & MCP page, then run ${host().command} allow.`;
const turns = (n) => `${n} ${n === 1 ? "turn" : "turns"}`;
function serverOff(dataDir) {
	return existsSync(join(dataDir, SERVER_OFF_FILE));
}
function status(context, origin) {
	const { dataDir } = context;
	const on = readConfig(dataDir).on;
	const lines = [`Automatic capture is ${on ? "on" : "off"}.`];
	lines.push(signedIn(dataDir) ? `Signed in to ${origin.host}, kept ${WHERE[context.store.kind]}.` : "This machine is not signed in to capture.");
	const waiting = existsSync(join(dataDir, "spool")) ? spooled(dataDir).length : 0;
	if (waiting > 0) lines.push(`${turns(waiting)} waiting to be sent.`);
	const failures = readState(dataDir).failures;
	if (failures > 0) lines.push(`The last ${failures} tries to send failed. Capture tries again.`);
	if (serverOff(dataDir)) lines.push(serverOffText());
	if (context.session !== void 0) {
		const left = countKeys(dataDir, context.session);
		if (left > 0) lines.push(`This session captured ${turns(left)}. ${host().command} forget-session forgets them.`);
	}
	if (!on && !serverOff(dataDir)) lines.push("", `${host().command} on shows what capture sends, and how to allow it.`);
	return lines.join("\n");
}
function notice(context, origin) {
	if (readConfig(context.dataDir).on && signedIn(context.dataDir)) return `Automatic capture is on already. ${host().command} status says what waits to be sent.`;
	return [
		`Automatic capture keeps what you and ${host().assistant} say in your Metaphor memory, so your other agents can recall it.`,
		"",
		`What is sent: each message you type, and ${host().assistant}'s last reply of each turn. Keys, tokens and other secrets are masked first, and a message that is mostly a secret is not sent.`,
		`Where: your own space in Metaphor, at ${origin.host}. It is kept until you forget it.`,
		"Never sent: tool calls and their output, files, subagents, sessions with no one at the keyboard, and folders that hold a .metaphor/no-capture file.",
		"",
		`${host().command} off turns it off, deletes anything waiting here and signs this machine out.`,
		`${host().command} forget-session forgets what a session captured.`,
		"",
		`To allow it, run ${host().command} allow. Your browser opens to sign in.`
	].join("\n");
}
/** Turns the controls on, keeping any lists, and clears the server's off. */
function turnOn(dataDir) {
	if (!readConfig(dataDir).on) writeAtomic(join(dataDir, CONFIG_FILE), `${JSON.stringify({ on: true })}\n`);
	rmSync(join(dataDir, SERVER_OFF_FILE), { force: true });
}
const signInFailed = () => ({
	"sign-in-timed-out": `The sign-in didn't finish in time. Run ${host().command} allow again.`,
	"sign-in-closed": `The sign-in didn't finish. Run ${host().command} allow again.`,
	"consent-refused": "You said no in the browser, so capture stays off.",
	"capture-not-granted": "The sign-in didn't allow capture, so it stays off.",
	"keychain-locked": `Your keychain is locked. Unlock it, then run ${host().command} allow again.`,
	"keychain-refused": "Your keychain didn't keep the sign-in, so capture stays off.",
	network: "Metaphor couldn't be reached. Try again later.",
	"metadata-unavailable": "Metaphor couldn't be reached. Try again later."
});
async function allow(context, origin) {
	const { dataDir, store } = context;
	const now = context.now ?? Date.now;
	const wasOff = serverOff(dataDir);
	const kept = await readGrant(store, now());
	if (kept === "unreadable") return `Your keychain is locked. Unlock it, then run ${host().command} allow again.`;
	const lines = [];
	if (kept === void 0 || kept.origin !== origin.origin) {
		try {
			await connectCapture(dataDir, {
				store,
				origin: origin.origin,
				timeoutMs: ALLOW_TIMEOUT_MS,
				...context.fetch ? { fetch: context.fetch } : {},
				...context.now ? { now: context.now } : {},
				...context.open ? { open: context.open } : {},
				...context.listen ? { listen: context.listen } : {}
			});
		} catch (error) {
			if (error instanceof CaptureError) return signInFailed()[error.code] ?? `The sign-in failed (${error.code}), so capture stays off.`;
			return "The sign-in failed, so capture stays off.";
		}
		lines.push(`Signed in, kept ${WHERE[store.kind]}.`);
	}
	turnOn(dataDir);
	lines.push(`Automatic capture is on. What you type and ${host().assistant}'s replies are kept in your Metaphor memory from your next message.`);
	if (wasOff) lines.push("Metaphor had turned capture off. If it is still off in the console's Agents & MCP page, turn it on there, or nothing is kept.");
	lines.push(`${host().command} off turns it off.`);
	return lines.join("\n");
}
async function off(context) {
	const hadGrant = signedIn(context.dataDir);
	const { confirmed, waiting } = await disconnectCapture(context.dataDir, {
		store: context.store,
		...context.fetch ? { fetch: context.fetch } : {},
		...context.now ? { now: context.now } : {},
		...context.sleep ? { sleep: context.sleep } : {}
	});
	const lines = ["Automatic capture is off. Nothing waiting here was sent, and this machine is signed out."];
	if (waiting.taken > 0) lines.push(`${turns(waiting.taken)} ${waiting.taken === 1 ? "was" : "were"} still waiting to be saved, and never will be.`);
	if (waiting.incomplete) lines.push("Some turns sent before the off may still be saved. Once they are, you can forget them in the console.");
	if (hadGrant && !confirmed) lines.push("Metaphor couldn't confirm it ended the sign-in. It is deleted here; you can end it in the console's Agents & MCP page.");
	lines.push("What was kept before stays in your memory. You can forget it in the console.");
	return lines.join("\n");
}
function forgetText(result) {
	const { forgotten, taken, dropped, left } = result;
	const lines = [];
	if (forgotten === 0 && taken === 0 && left === 0 && result.stop === void 0) return dropped > 0 ? `Deleted ${turns(dropped)} of this session that had not been sent.` : "This session has no captured turns to forget.";
	if (forgotten > 0) lines.push(`Forgot ${turns(forgotten)} this session captured.`);
	if (taken > 0) lines.push(`${turns(taken)} ${taken === 1 ? "was" : "were"} still waiting to be saved, and never will be.`);
	if (dropped > 0) lines.push(`${turns(dropped)} had not been sent yet, and were deleted here.`);
	const rest = `${turns(left)} ${left === 1 ? "is" : "are"} left to forget`;
	switch (result.stop) {
		case void 0: break;
		case "busy":
			lines.push("Capture is sending just now. Try again in a minute.");
			break;
		case "signed-out":
			lines.push(`${rest}, but this machine isn't signed in. Run ${host().command} allow, then try again, or forget them in the console.`);
			break;
		case "unreadable":
			lines.push(`${rest}. Your keychain is locked: unlock it, then try again.`);
			break;
		case "limited": {
			const minutes = Math.max(1, Math.ceil((result.retryAfterMs ?? 6e4) / 6e4));
			lines.push(`${rest}. Your space has made as many forgets as it may for now: try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`);
			break;
		}
		case "unavailable":
			lines.push(`${rest}. Metaphor couldn't be reached: try again later.`);
			break;
		case "refused": lines.push(`${rest}. Metaphor refused the forget: forget them in the console.`);
	}
	return lines.join("\n");
}
async function forget(context, origin, named) {
	const session = named === void 0 ? context.session : sessionIdOf(named);
	if (session === void 0) return named === void 0 ? `No session to forget: run this inside a ${host().product} session.` : "That is not a session ID.";
	return forgetText(await forgetSession({
		dataDir: context.dataDir,
		session,
		store: context.store,
		origin: origin.origin,
		...context.fetch ? { fetch: context.fetch } : {},
		...context.now ? { now: context.now } : {},
		...context.sleep ? { sleep: context.sleep } : {}
	}));
}
/** What the command prints for `args`, the words the person typed after it. */
async function runCommand(args, context) {
	const origin = originOf(context.origin ?? "https://mcp.metaphorlabs.io");
	const [verb = "status", ...rest] = args.filter((word) => word.length > 0);
	switch (verb.toLowerCase()) {
		case "status":
			if (rest.length > 0) break;
			return status(context, origin);
		case "on":
			if (rest.length > 0) break;
			return notice(context, origin);
		case "allow":
			if (rest.length > 0) break;
			return allow(context, origin);
		case "off":
			if (rest.length > 0) break;
			return off(context);
		case "forget-session":
			if (rest.length > 1) break;
			return forget(context, origin, rest[0]);
	}
	return usageOf(host().command);
}
/** Reads `--data`, `--session` and the person's words after `--` from the command line. */
function argsOf(argv, env) {
	let data;
	let session;
	let i = 0;
	for (; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--") {
			i += 1;
			break;
		}
		if (arg === "--data") data = argv[++i];
		else if (arg === "--session") session = argv[++i];
	}
	return {
		dataDir: (data === void 0 ? void 0 : dataDirOf({ CLAUDE_PLUGIN_DATA: data })) ?? dataDirOf(env),
		session: sessionIdOf(session),
		words: argv.slice(i)
	};
}

// src/command-main.ts
async function main() {
	const { dataDir, session, words } = argsOf(process.argv.slice(2), process.env);
	if (dataDir === void 0) return "Metaphor capture couldn't find its data folder.";
	try {
		return await runCommand(words, {
			dataDir,
			session,
			store: new GrantStore(dataDir)
		});
	} catch {
		return "Metaphor capture failed. Run /metaphor:capture status to see where it stands.";
	}
}
main().then((text) => process.stdout.write(`${text}\n`)).finally(() => {
	process.exitCode = 0;
});

export {  };
//# sourceMappingURL=command-main.mjs.map