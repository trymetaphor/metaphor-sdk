// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   ../claude-code/src/refresh.ts 39a79042d39b8a0c6ddfc5042faa8e31c0c86807
//   ../core/src/refresh.ts c09fb55008082c3038450b6ef466320c8c54a7b4
//   src/refresh-main.ts 02ff2a68da9962ca106e4b7cff020e5d359d6f99

import { _ as RECALL_SCOPE, d as takeLock, f as GrantStore, k as useHost, l as claimSpend, n as CURSOR, v as refresh, x as dataDirOf, y as revoke } from "./host.mjs";
import { a as REFRESH_MARGIN_MS, d as wasRefused, i as RECALL_LOCK, l as recallOn, o as clearRefused } from "./recall.mjs";
import { n as clearRecallContent, t as dropLate } from "./recall-late.mjs";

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
		const kept = await store.read(now());
		if (kept === void 0) return "none";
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
				return await keep(options, kept, result.grant, fetchFn, now);
			case "signed-out":
				clearRefused(dataDir);
				await store.remove();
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
async function keep(options, kept, next, fetchFn, now) {
	const { dataDir, store } = options;
	let current = kept;
	try {
		current = await store.read(now());
	} catch {}
	if (current?.refreshToken !== kept.refreshToken) {
		await revoke(fetchFn, next);
		return "replaced";
	}
	if (!recallOn(dataDir)) {
		await revoke(fetchFn, next);
		await store.remove();
		return "off";
	}
	try {
		await store.write(next);
	} catch {
		await revoke(fetchFn, next);
		await store.remove();
		clearRecallContent(dataDir);
		dropLate(dataDir);
		return "signed-out";
	}
	if (!recallOn(dataDir)) {
		await revoke(fetchFn, next);
		await store.remove();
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