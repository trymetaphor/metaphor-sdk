// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/hook.ts b78bf36dad59bf18e6f87609836a7a5e68715fee
//   src/run.ts ed4629ed047917d153e71363fc8f7e1f6bea0254

import { T as count, n as handle, t as dataDirOf } from "./capture.mjs";
import { n as otherAgentRan, t as hookInputOf } from "./payload.mjs";
import { homedir } from "node:os";

// src/run.ts
/** The most stdin a hook reads. More is not a hook input this plugin captures from. */
const MAX_STDIN_BYTES = 8388608;
async function readStdin() {
	const chunks = [];
	let size = 0;
	for await (const chunk of process.stdin) {
		const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
		size += buffer.byteLength;
		if (size > MAX_STDIN_BYTES) return void 0;
		chunks.push(buffer);
	}
	return Buffer.concat(chunks).toString("utf8");
}
/** Runs the hook on `stdin`. Never throws. */
function run(stdin, env) {
	try {
		if (stdin === void 0) return;
		let raw;
		try {
			raw = JSON.parse(stdin);
		} catch {
			return;
		}
		const input = otherAgentRan(raw, env) ? { kind: "other-agent" } : hookInputOf(raw);
		if (input === void 0) return;
		handle(input, {
			env,
			home: homedir(),
			now: Date.now()
		});
	} catch {
		const dataDir = dataDirOf(env);
		try {
			if (dataDir !== void 0) count(dataDir, "hook_errors");
		} catch {}
	}
}
/** Reads the hook's input and runs it. Never rejects. */
async function main() {
	let stdin;
	try {
		stdin = await readStdin();
	} catch {
		stdin = void 0;
	}
	run(stdin, process.env);
	process.exitCode = 0;
}

// src/hook.ts
main();

export {  };
//# sourceMappingURL=hook.mjs.map