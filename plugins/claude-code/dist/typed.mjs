// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/stdin.ts d500cb9796fe0a91cf83d1279715e2146d8b5c73
//   src/typed.ts aa041ea0b2d76305cd966e16ae703c54854e3500

import { C as writeAtomic, D as setupOffered, N as sessionIdOf } from "./spool.mjs";
import { isAbsolute, join } from "node:path";
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { randomUUID } from "node:crypto";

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

// src/typed.ts
const TYPED_DIR = "typed";
/** The most characters the controls read. A request to them is a short sentence. */
const MAX_TYPED_CHARS = 1e3;
/** Whether `text` is longer than MAX_TYPED_CHARS characters (code points, not UTF-16 units). */
function overMax(text) {
	if (text.length <= 1e3) return false;
	let count = 0;
	for (const _ of text) {
		count += 1;
		if (count > 1e3) return true;
	}
	return false;
}
/** How long kept words wait for the program. It runs right after the hook, in well under this. */
const TYPED_FRESH_MS = 12e4;
/** The folder, made 0700 if missing. Refuses one that is a link, which could point elsewhere. */
function typedDir(dataDir) {
	const dir = join(dataDir, TYPED_DIR);
	mkdirSync(dir, {
		recursive: true,
		mode: 448
	});
	if (!lstatSync(dir).isDirectory()) throw new Error("The typed folder is not a directory");
	return dir;
}
const fileOf = (dataDir, session) => join(dataDir, TYPED_DIR, `${session}.json`);
/** Whether the typed folder is a real folder, not a link that could point elsewhere. */
function plainDir(dataDir) {
	try {
		return lstatSync(join(dataDir, TYPED_DIR)).isDirectory();
	} catch {
		return false;
	}
}
/**
* Deletes kept words older than TYPED_FRESH_MS, of any session. Never throws. Every capture hook
* runs it (run.ts), so words whose command never ran don't outlast the next prompt by much.
*/
function pruneStale(dataDir, now) {
	if (!plainDir(dataDir)) return;
	const dir = join(dataDir, TYPED_DIR);
	let names;
	try {
		names = readdirSync(dir);
	} catch {
		return;
	}
	for (const name of names) {
		const path = join(dir, name);
		try {
			if (now - statSync(path).mtimeMs > 12e4) rmSync(path, { force: true });
		} catch {}
	}
}
/**
* Keeps `text`, what the person typed after the command in `session`, for the program. Text
* longer than MAX_TYPED_CHARS is not kept, only that it was too long.
*/
function keepTyped(dataDir, session, text, now) {
	typedDir(dataDir);
	pruneStale(dataDir, now);
	const kept = overMax(text) ? {
		at: now,
		long: true
	} : {
		at: now,
		text
	};
	writeAtomic(fileOf(dataDir, session), JSON.stringify(kept));
}
/**
* Takes the words kept for `session`: claims the file by renaming it, so no other program can
* read it too, then reads and deletes it. Never throws.
*/
function takeTyped(dataDir, session, now) {
	if (!plainDir(dataDir)) return { kind: "missing" };
	const path = fileOf(dataDir, session);
	const claimed = `${path}.${randomUUID()}.taken`;
	try {
		renameSync(path, claimed);
	} catch {
		pruneStale(dataDir, now);
		return { kind: "missing" };
	}
	let raw;
	try {
		raw = readFileSync(claimed, "utf8");
	} catch {
		raw = void 0;
	}
	try {
		rmSync(claimed, { force: true });
	} catch {}
	pruneStale(dataDir, now);
	if (raw === void 0) return { kind: "missing" };
	let value;
	try {
		value = JSON.parse(raw);
	} catch {
		return { kind: "missing" };
	}
	if (typeof value !== "object" || value === null) return { kind: "missing" };
	const at = "at" in value ? value.at : void 0;
	if (typeof at !== "number" || !Number.isFinite(at) || at > now || now - at > 12e4) return { kind: "missing" };
	if ("long" in value && value.long === true) return { kind: "too-long" };
	const text = "text" in value ? value.text : void 0;
	if (typeof text !== "string" || overMax(text)) return { kind: "missing" };
	return {
		kind: "words",
		words: text.split(/\s+/).filter((word) => word.length > 0)
	};
}
/** The commands whose words the hook keeps: this plugin's capture and setup skills. */
const COMMAND_NAMES = ["metaphor:capture", "metaphor:setup"];
/** Setup answers the same whatever was typed where it isn't offered, so its words aren't kept there. */
const isKept = (command) => COMMAND_NAMES.includes(command) && (command !== "metaphor:setup" || setupOffered());
/**
* Keeps the words `raw`, a UserPromptExpansion hook's input, carries for either skill. First
* it deletes the words kept for the session's last run, so they can't be read as this run's.
* False, keeping nothing, for any other input.
*/
function keepFromHook(raw, env, now) {
	if (typeof raw !== "object" || raw === null) return false;
	const field = (name) => Object.hasOwn(raw, name) ? Reflect.get(raw, name) : void 0;
	const dataDir = env.CLAUDE_PLUGIN_DATA;
	const session = sessionIdOf(field("session_id"));
	if (dataDir === void 0 || !isAbsolute(dataDir) || session === void 0) return false;
	dropTyped(dataDir, session);
	if (field("hook_event_name") !== "UserPromptExpansion") return false;
	const command = field("command_name");
	if (typeof command !== "string" || !isKept(command)) return false;
	const args = field("command_args") ?? "";
	if (typeof args !== "string") return false;
	keepTyped(dataDir, session, args, now);
	return true;
}
/**
* Deletes the words kept for `session`: as its session ends, and before each run's words are
* kept. Never throws.
*/
function dropTyped(dataDir, session) {
	if (!plainDir(dataDir)) return;
	try {
		rmSync(fileOf(dataDir, session), { force: true });
	} catch {}
}
/** Deletes the words kept for every session. Never throws. */
function dropAllTyped(dataDir) {
	if (!plainDir(dataDir)) return;
	const dir = join(dataDir, TYPED_DIR);
	let names;
	try {
		names = readdirSync(dir);
	} catch {
		return;
	}
	for (const name of names) try {
		rmSync(join(dir, name), { force: true });
	} catch {}
}
/**
* What the UserPromptExpansion hook does with `stdin`, its input: keepFromHook, which deletes the
* words kept for the session's last run before it keeps this run's. Input that names no session,
* as when it can't be read, deletes every session's words: another session's command then says it
* couldn't read its words, while words kept for an earlier run can never be read as this one's.
* Never throws.
*/
function keepFromStdin(stdin, env, now) {
	try {
		const dataDir = env.CLAUDE_PLUGIN_DATA;
		if (dataDir === void 0 || !isAbsolute(dataDir)) return false;
		const raw = parsed(stdin)?.raw;
		if ((typeof raw === "object" && raw !== null && Object.hasOwn(raw, "session_id") ? sessionIdOf(Reflect.get(raw, "session_id")) : void 0) === void 0) {
			dropAllTyped(dataDir);
			return false;
		}
		return keepFromHook(raw, env, now);
	} catch {
		return false;
	}
}

export { takeTyped as a, pruneStale as i, dropTyped as n, parsed as o, keepFromStdin as r, readStdin as s, MAX_TYPED_CHARS as t };
//# sourceMappingURL=typed.mjs.map