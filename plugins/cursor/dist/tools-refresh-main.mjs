// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/tools-refresh-main.ts 870933404b8481bcfa8ab0f5564515ab3e3bcf18

import { Q as GrantStore, St as useHost, c as refusedIn, it as dataDirOf, l as renewTools, n as CURSOR } from "./host.mjs";

// src/tools-refresh-main.ts
async function main() {
	useHost(CURSOR);
	const dataDir = dataDirOf(process.env);
	if (dataDir === void 0) return;
	try {
		const refused = refusedIn(process.env);
		await renewTools({
			dataDir,
			store: new GrantStore(dataDir, { slot: "tools" }),
			...refused === void 0 ? {} : { refused }
		});
	} catch {}
}
main().finally(() => {
	process.exitCode = 0;
});

export {  };
//# sourceMappingURL=tools-refresh-main.mjs.map