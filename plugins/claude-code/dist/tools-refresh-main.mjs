// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/tools-refresh-main.ts fd88a13045384349fa6737c9b71c8c445ea322f6

import { Y as dataDirOf, v as GrantStore } from "./sender.mjs";
import "./recall.mjs";
import { t as renewTools } from "./tools.mjs";

// src/tools-refresh-main.ts
async function main() {
	const dataDir = dataDirOf(process.env);
	if (dataDir === void 0) return;
	try {
		await renewTools({
			dataDir,
			store: new GrantStore(dataDir, { slot: "tools" })
		});
	} catch {}
}
main().finally(() => {
	process.exitCode = 0;
});

export {  };
//# sourceMappingURL=tools-refresh-main.mjs.map