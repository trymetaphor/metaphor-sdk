// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/refresh.ts 4eae8916ebe6d5ffda16d29892e540df882e8aca

import { D as wasRefused, b as recallTurnedOff, i as REFRESH_MARGIN_MS, l as clearRefused, lt as RECALL_LOCK, y as recallOn } from "./recall.mjs";
import { i as dropLate, m as clearRecallContent } from "./recall-late.mjs";
import { P as revoke, f as GrantReplacedError, i as claimSpend, j as refresh, u as takeLock, x as RECALL_SCOPE } from "./sender.mjs";

// src/refresh.ts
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
				return await keep(options, lock, {
					noted,
					ended
				}, kept, result.grant, fetchFn, now);
			case "signed-out":
				clearRefused(dataDir);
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
		await store.write(next, lock.held, before);
	} catch (error) {
		if (error instanceof GrantReplacedError) {
			await revoke(fetchFn, next);
			return "replaced";
		}
		await revoke(fetchFn, next);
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

export { refreshRecall as t };
//# sourceMappingURL=refresh.mjs.map