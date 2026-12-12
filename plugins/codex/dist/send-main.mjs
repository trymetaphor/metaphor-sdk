// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/send-main.ts d03f3dc0b425161dda081c57e6b43edc620fcaa6

import { a as GrantStore, d as count, i as runSender, o as dataDirOf, t as CODEX, u as useHost } from "./host.mjs";

// src/send-main.ts
async function main() {
	useHost(CODEX);
	const dataDir = dataDirOf(process.env);
	if (dataDir === void 0) return;
	try {
		await runSender({
			dataDir,
			store: new GrantStore(dataDir)
		});
	} catch {
		try {
			count(dataDir, "hook_errors");
		} catch {}
	}
}
main().finally(() => {
	process.exitCode = 0;
});

export {  };
//# sourceMappingURL=send-main.mjs.map