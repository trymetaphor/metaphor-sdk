// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/tools.ts 6f843247d1233f3aa20b3be23be7ed974c217c0b

import { It as noteUnended, i as REFRESH_MARGIN_MS, t as EXPIRY_MARGIN_MS } from "./recall.mjs";
import { D as keepRenewal, P as RECALL_SCOPE, W as refresh, _ as GrantReplacedError, a as holdSpend, i as claimSpend, m as takeLock, q as revoke, w as TOOLS_LOCK } from "./sender.mjs";
import { mkdirSync } from "node:fs";

// src/tools.ts
/** The scope the memory tools' grant must hold: the one the MCP host asks of every tool call. */
const TOOLS_SCOPE = RECALL_SCOPE;
/**
* Renews the kept tools grant once, when it is near its end or was refused. A server's answer never
* makes it throw.
*/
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
		if (kept.accessExpiresAt !== options.refused && kept.accessExpiresAt - now() >= 6e5) return "fresh";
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
	const end = async () => {
		if (!await revoke(fetchFn, next)) noteUnended(store, next.clientId, now());
	};
	let current = kept;
	try {
		current = await store.read(now());
	} catch {}
	if (current?.refreshToken !== kept.refreshToken && current?.refreshToken !== next.refreshToken) {
		await end();
		return "replaced";
	}
	try {
		await keepRenewal(store, next, lock.held, before, sleep);
		return "refreshed";
	} catch (error) {
		await end();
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
	const { refused } = options;
	const again = refused !== void 0 && grant.accessToken === refused;
	if (!again && grant.accessExpiresAt - now() >= 6e5) return grant.accessToken;
	if (again) options.startRenewal(grant.accessExpiresAt);
	else options.startRenewal();
	const before = grant.accessToken;
	while (now() - started < (options.waitMs ?? 7e3)) {
		await sleep(TOKEN_POLL_MS);
		grant = await options.store.read(now());
		if (grant === void 0) return void 0;
		if (grant.accessToken !== before) break;
	}
	if (grant.accessToken === refused) return void 0;
	return grant.accessExpiresAt > now() + 3e4 ? grant.accessToken : void 0;
}

export { toolsToken as n, renewTools as t };
//# sourceMappingURL=tools.mjs.map