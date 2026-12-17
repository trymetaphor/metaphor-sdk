// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/typed-main.ts b707ece9a9f67c68f33c733f9e24f3cedf37f9df

import { r as keepFromStdin, s as readStdin } from "./typed.mjs";

// src/typed-main.ts
async function main() {
	let stdin;
	try {
		stdin = await readStdin();
	} catch {
		stdin = void 0;
	}
	keepFromStdin(stdin, process.env, Date.now());
}
main();

export {  };
//# sourceMappingURL=typed-main.mjs.map