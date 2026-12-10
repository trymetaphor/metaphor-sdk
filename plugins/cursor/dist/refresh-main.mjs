// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/refresh-main.ts d4b05734469b93378b643c4eba309e1a53e562c5
//   src/refresh.ts 177ba2b0f5f43656566a45b34e4df5807de1661a

import { _ as RECALL_SCOPE, d as takeLock, f as GrantStore, k as useHost, l as claimSpend, n as CURSOR, v as refresh, x as dataDirOf, y as revoke } from "./host.mjs";
import { a as clearRefused, c as recallOn, i as REFRESH_MARGIN_MS, r as RECALL_LOCK, u as wasRefused } from "./recall.mjs";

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