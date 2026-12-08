// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/send-main.ts 844ae24f4d24732d80fef8a79804d16497274d20

import { O as useHost, b as dataDirOf, d as GrantStore, k as count, l as runSender, n as CURSOR } from "./host.mjs";

// src/send-main.ts
async function main() {
	useHost(CURSOR);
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