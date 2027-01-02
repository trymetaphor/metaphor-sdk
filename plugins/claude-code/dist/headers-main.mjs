// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/headers-main.ts 617e6ab5f3ea67487a94f91e7b8fccab3cc97836
//   src/headers.ts d9c2c89f5ed5e2d046d3cba2086174c324bb005c

import { Mt as mayUseTools, rn as callerPid, ut as startSend, v as GrantStore } from "./sender.mjs";
import { D as setupOffered } from "./spool.mjs";
import { L as argsOf } from "./recall.mjs";
import { n as toolsToken } from "./tools.mjs";
import { s as toolsOwner } from "./setup-line.mjs";
import { fileURLToPath } from "node:url";

// src/headers.ts
/**
* Sent while the plugin is signed out, so Claude Code doesn't offer a sign-in of its own
* (tools-owner.ts). It is no token: the server refuses it as it does any it never issued.
*/
const SIGNED_OUT_TOKEN = "signed-out";
/** The headers to print. Never throws. */
async function toolsHeaders(context) {
	let token;
	try {
		const may = () => context.unclear !== true && mayUseTools(context.dataDir, context.env);
		if (may()) token = await toolsToken(context);
		if (!may()) token = void 0;
	} catch {}
	if (token !== void 0) return { Authorization: `Bearer ${token}` };
	if (toolsOwner(context.dataDir, context.pluginRoot) === "claude") return {};
	return { Authorization: `Bearer ${SIGNED_OUT_TOKEN}` };
}

// src/headers-main.ts
/** The renewer, built beside this file. */
const RENEWER_ENTRY = "tools-refresh-main.mjs";
async function main() {
	const { dataDir } = argsOf(process.argv.slice(2), process.env);
	const offered = setupOffered();
	const caller = offered ? callerPid() : void 0;
	const entry = fileURLToPath(new URL(`./${RENEWER_ENTRY}`, import.meta.url));
	const headers = dataDir === void 0 || !offered ? {} : await toolsHeaders({
		dataDir,
		pluginRoot: fileURLToPath(new URL("..", import.meta.url)),
		unclear: caller === "unclear",
		env: {
			...process.env,
			CLAUDE_PID: caller
		},
		store: new GrantStore(dataDir, { slot: "tools" }),
		startRenewal: () => startSend(dataDir, { entry })
	});
	process.stdout.write(`${JSON.stringify(headers)}\n`, () => process.exit(0));
}
main();

export {  };
//# sourceMappingURL=headers-main.mjs.map