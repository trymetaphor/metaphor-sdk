// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/tools.ts 6e79cf53dd1b0b20f77fde58788166682146a99a

import { i as REFRESH_MARGIN_MS, pt as TOOLS_LOCK, t as EXPIRY_MARGIN_MS } from "./recall.mjs";
import { B as revoke, D as RECALL_SCOPE, L as refresh, S as keepRenewal, a as holdSpend, f as takeLock, h as GrantReplacedError, i as claimSpend } from "./sender.mjs";
import { mkdirSync } from "node:fs";

// src/tools.ts
/** The scope the memory tools' grant must hold: the one the MCP host asks of every tool call. */
const TOOLS_SCOPE = RECALL_SCOPE;
/** Renews the kept tools grant once, when it is near its end. A server's answer never makes it throw. */
async function renewTools(options) {
	const { dataDir, store } = options;
	const now = options.now ?? Date.now;
	const fetchFn = options.fetch ?? fetch;
	mkdirSync(dataDir, {
		recursive: true,
		mode: 448
	});
	const lock = takeLock(dataDir, now(), TOOLS_LOCK);
	if (lock === void 0) return "busy";
	try {
		const noted = store.notedFor();
		const kept = await store.read(now());
		if (store.ended()) return "none";
		if (kept === void 0) {
			await store.removeSpent(now(), lock.held);
			return "none";
		}
		if (kept.accessExpiresAt - now() >= 6e5) return "fresh";
		const holds = async () => {
			try {
				return (await store.read(now()))?.refreshToken === kept.refreshToken;
			} catch {
				return false;
			}
		};
		const spend = await claimSpend(dataDir, kept.refreshToken, now(), holds);
		if (spend === void 0) return "busy";
		const result = await refresh(fetchFn, kept, now(), TOOLS_SCOPE);
		if (result.kind === "retry" || result.kind === "refreshed" && result.grant.refreshToken === kept.refreshToken) spend.release();
		if (result.kind === "retry") return "retry";
		if (result.kind === "signed-out") {
			if (!await holds()) return "replaced";
			return await store.remove(lock.held) ? "signed-out" : "replaced";
		}
		holdSpend(spend);
		return await keepRenewed(store, lock, {
			noted,
			ended: false
		}, kept, result.grant, fetchFn, now, options.sleep);
	} finally {
		lock.release();
	}
}
/** Keeps `next`, unless `kept` was replaced or signed out while it was on its way. */
async function keepRenewed(store, lock, before, kept, next, fetchFn, now, sleep) {
	let current = kept;
	try {
		current = await store.read(now());
	} catch {}
	if (current?.refreshToken !== kept.refreshToken && current?.refreshToken !== next.refreshToken) {
		await revoke(fetchFn, next);
		return "replaced";
	}
	try {
		await keepRenewal(store, next, lock.held, before, sleep);
		return "refreshed";
	} catch (error) {
		await revoke(fetchFn, next);
		if (error instanceof GrantReplacedError) return "replaced";
		return await store.remove(lock.held) ? "signed-out" : "replaced";
	}
}
/** How long the helper waits for the renewer: inside Claude Code's 10 seconds, with room to print. */
const TOKEN_WAIT_MS = 7e3;
const TOKEN_POLL_MS = 150;
/**
* The tools' access token, or undefined when there is none to use. One near its end is renewed
* first; if the renewal isn't kept in time, the old one is given while it still has life in it.
* Throws GrantUnreadableError when the keychain can't say.
*/
async function toolsToken(options) {
	const now = options.now ?? Date.now;
	const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
	const started = now();
	let grant = await options.store.read(started);
	if (options.store.ended()) return void 0;
	if (grant === void 0) {
		if (await options.store.spent(started)) options.startRenewal();
		return;
	}
	if (grant.accessExpiresAt - now() >= 6e5) return grant.accessToken;
	options.startRenewal();
	const before = grant.accessToken;
	while (now() - started < (options.waitMs ?? 7e3)) {
		await sleep(TOKEN_POLL_MS);
		grant = await options.store.read(now());
		if (grant === void 0) return void 0;
		if (grant.accessToken !== before) break;
	}
	return grant.accessExpiresAt > now() + 3e4 ? grant.accessToken : void 0;
}

export { toolsToken as n, renewTools as t };
//# sourceMappingURL=tools.mjs.map