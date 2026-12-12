// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/stdin.ts d500cb9796fe0a91cf83d1279715e2146d8b5c73

// src/stdin.ts
/** The most stdin a hook reads. More is not a hook input this plugin captures from. */
const MAX_STDIN_BYTES = 8388608;
/** Reads the hook's input, or undefined when it is larger than MAX_STDIN_BYTES. */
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
/** Parses `stdin`, or undefined when it is not JSON. */
function parsed(stdin) {
	if (stdin === void 0) return void 0;
	try {
		return { raw: JSON.parse(stdin) };
	} catch {
		return;
	}
}

export { readStdin as n, parsed as t };
//# sourceMappingURL=stdin.mjs.map