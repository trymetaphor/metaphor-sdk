// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/refresh-main.ts 71f4d2df7f5186a202646c4726b54b0362f8ae93

import { u as GrantStore, x as dataDirOf } from "./sender.mjs";
import "./recall-late.mjs";
import { t as refreshRecall } from "./refresh.mjs";

// src/refresh-main.ts
async function main() {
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