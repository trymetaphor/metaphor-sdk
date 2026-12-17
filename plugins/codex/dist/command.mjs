// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   ../claude-code/src/args.ts d9976eb65e1b1a81741eb27f940bd391877997a9
//   src/command.ts 0c124cadb0a84383019fb3c29aaf829b340b1ac8

import { a as noDataText, c as GrantStore, i as failedText, n as argsOf, o as runCommand, p as useHost, r as exitCodeOf, t as CODEX } from "./host.mjs";

// ../claude-code/src/args.ts
function wordsLast(argv) {
	const flags = [];
	const words = [];
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === void 0 || arg === "--") continue;
		const value = argv[i + 1];
		if ((arg === "--data" || arg === "--session") && value !== void 0) {
			flags.push(arg, value);
			i += 1;
		} else words.push(arg);
	}
	return [
		...flags,
		"--",
		...words
	];
}

// src/command.ts
async function main() {
	useHost(CODEX);
	const { dataDir, session, words } = argsOf(wordsLast(process.argv.slice(2)), process.env);
	if (dataDir === void 0) return noDataText();
	try {
		return await runCommand(words, {
			dataDir,
			session,
			store: new GrantStore(dataDir)
		});
	} catch {
		return failedText(dataDir);
	}
}
main().then((text) => {
	process.stdout.write(`${text}\n`);
	process.exitCode = exitCodeOf(text);
});

export {  };
//# sourceMappingURL=command.mjs.map