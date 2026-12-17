// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/send-main.ts d03f3dc0b425161dda081c57e6b43edc620fcaa6

import { c as GrantStore, l as dataDirOf, m as count, p as useHost, s as runSender, t as CODEX } from "./host.mjs";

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