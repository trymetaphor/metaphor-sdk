// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/send-main.ts 9d0a1a06fc5be8f0dbc13d2eb246514d552f7aa5

import { T as count, t as dataDirOf } from "./capture.mjs";
import { l as GrantStore, o as runSender } from "./sender.mjs";

// src/send-main.ts
async function main() {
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