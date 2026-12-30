// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   ../claude-code/src/refresh.ts ee185eb635db19e23c7f95246e630db48c306c5c
//   ../core/src/refresh.ts c09fb55008082c3038450b6ef466320c8c54a7b4
//   src/refresh-main.ts 02ff2a68da9962ca106e4b7cff020e5d359d6f99

import { F as holdSpend, G as RECALL_SCOPE, K as refresh, L as takeLock, P as claimSpend, R as GrantReplacedError, V as keepRenewal, Y as dataDirOf, j as RECALL_LOCK, mt as useHost, n as CURSOR, q as revoke, z as GrantStore } from "./host.mjs";
import { E as recallTurnedOff, T as recallOn, a as clearRecallContent, b as clearRefused, j as wasRefused, n as dropLate, v as REFRESH_MARGIN_MS } from "./recall-late.mjs";

// ../claude-code/src/refresh.ts
/** Renews the kept recall grant once. A server's answer never makes it throw. */
async function refreshRecall(options) {
	const { dataDir, store } = options;
	const now = options.now ?? Date.now;
	const fetchFn = options.fetch ?? fetch;
	const lock = takeLock(dataDir, now(), RECALL_LOCK);
	if (lock === void 0) return "busy";
	try {
		if (!recallOn(dataDir)) return "off";
		const noted = store.notedFor();
		const ended = store.ended();
		const kept = await store.read(now());
		if (kept === void 0) {
			await store.removeSpent(now(), lock.held);
			return "none";
		}
		if (!wasRefused(dataDir, kept.accessToken) && kept.accessExpiresAt - now() >= 6e5) return "fresh";
		const spend = await claimSpend(dataDir, kept.refreshToken, now(), async () => {
			try {
				return (await store.read(now()))?.refreshToken === kept.refreshToken;
			} catch {
				return false;
			}
		});
		if (spend === void 0) return "busy";
		const result = await refresh(fetchFn, kept, now(), RECALL_SCOPE);
		if (result.kind === "retry" || result.kind === "refreshed" && result.grant.refreshToken === kept.refreshToken) spend.release();
		switch (result.kind) {
			case "refreshed":
				clearRefused(dataDir);
				holdSpend(spend);
				return await keep(options, lock, {
					noted,
					ended
				}, kept, result.grant, fetchFn, now);
			case "signed-out":
				clearRefused(dataDir);
				if (!lock.held()) return "replaced";
				store.markLost();
				if (!await store.remove(lock.held)) return "replaced";
				clearRecallContent(dataDir);
				dropLate(dataDir);
				return "signed-out";
			case "retry": return "retry";
		}
	} finally {
		lock.release();
	}
}
/** Keeps `next`, the grant `kept` was renewed to, unless it is no longer wanted. */
async function keep(options, lock, before, kept, next, fetchFn, now) {
	const { dataDir, store } = options;
	let current = kept;
	try {
		current = await store.read(now());
	} catch {}
	if (current?.refreshToken !== kept.refreshToken && current?.refreshToken !== next.refreshToken) {
		await revoke(fetchFn, next);
		return "replaced";
	}
	if (recallTurnedOff(dataDir)) {
		await revoke(fetchFn, next);
		await store.remove(lock.held);
		return "off";
	}
	try {
		await keepRenewal(store, next, lock.held, before, options.sleep);
	} catch (error) {
		if (error instanceof GrantReplacedError) {
			await revoke(fetchFn, next);
			return "replaced";
		}
		await revoke(fetchFn, next);
		if (!lock.held()) return "replaced";
		store.markLost();
		if (!await store.remove(lock.held)) return "replaced";
		clearRecallContent(dataDir);
		dropLate(dataDir);
		return "signed-out";
	}
	if (recallTurnedOff(dataDir)) {
		await revoke(fetchFn, next);
		if (!await store.remove(lock.held)) await store.removeEnded(next);
		return "off";
	}
	return "refreshed";
}

// src/refresh-main.ts
async function main() {
	useHost(CURSOR);
	const dataDir = dataDirOf(process.env);
	if (dataDir === void 0) return;
	try {
		await refreshRecall({
			dataDir,
			store: new GrantStore(dataDir, { slot: "recall" })
		});
	} catch {}
}
main().finally(() => {
	process.exitCode = 0;
});

export {  };
//# sourceMappingURL=refresh-main.mjs.map