// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   ../claude-code/src/data-dir.ts d50def15cc04b8892020d2dfbad0ed2860316dd3
//   ../core/src/recall-late.ts eac944b575a8c4e0c231ba8c75d73b30064de9c8
//   ../core/src/recall.ts 886bd8e92fa24ae8366a299f96732211531e109d
//   src/data-dir.ts faee98fbdfecfe220b203b4131f63de76c3afdfc
//   src/pending.ts 23f1ce748c386d57124b6a589a4f569b44c1a16d

import { at as promptIdOf, dt as readControls, ft as signedIn, lt as captureEnvOff, pt as host, st as sessionIdOf, ut as excluded } from "./host.mjs";
import "./recall-late.mjs";
import { homedir } from "node:os";
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import { join, posix, win32 } from "node:path";
import { randomBytes } from "node:crypto";

// ../claude-code/src/data-dir.ts
/** `path` when it is absolute under `paths`' rules, else undefined. */
function absolute(paths, path) {
	return path !== void 0 && path.length > 0 && paths.isAbsolute(path) ? path : void 0;
}
/** A host's folder name: plain lowercase letters, digits and dashes, never a path. */
const FOLDER_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;
/**
* The data folder for the plugin of the host `name`, such as "cursor" or "opencode", or undefined
* when there is no safe place for it.
*/
function pluginDataDir(name, env, platform = process.platform, home = homedir()) {
	if (!FOLDER_NAME.test(name)) throw new Error(`Not a plugin folder name: ${JSON.stringify(name)}`);
	if (platform === "win32") {
		const local = absolute(win32, env.LOCALAPPDATA);
		return local === void 0 ? void 0 : win32.join(local, "Metaphor", name);
	}
	const root = absolute(posix, home);
	if (root === void 0) return void 0;
	if (platform === "darwin") return posix.join(root, "Library", "Application Support", "Metaphor", name);
	const data = absolute(posix, env.XDG_DATA_HOME) ?? posix.join(root, ".local", "share");
	return posix.join(data, "metaphor", name);
}

// src/data-dir.ts
/** The Cursor plugin's data folder on this machine, or undefined when there is no safe place for it. */
function cursorDataDir(env, platform = process.platform, home = homedir()) {
	return pluginDataDir("cursor", env, platform, home);
}
/** `env` with CLAUDE_PLUGIN_DATA set to Cursor's folder, whatever it held before. */
function withCursorData(env, dataDir) {
	const next = { ...env };
	if (dataDir === void 0) delete next.CLAUDE_PLUGIN_DATA;
	else next.CLAUDE_PLUGIN_DATA = dataDir;
	return next;
}

// src/pending.ts
const PENDING_DIR = "pending";
/** How long a reply waits for its turn's stop before it is removed unread. */
const PENDING_MAX_AGE_MS = 864e5;
/** Where a session's reply is held. Session IDs are a closed shape, so this stays in the folder. */
function pathOf(dataDir, session) {
	return join(dataDir, PENDING_DIR, `${session}.json`);
}
/** Whether capture would keep a turn in `cwd` of `session` now. Counts nothing: handle does. */
function wouldCapture(dataDir, where, env, home, now) {
	if (captureEnvOff(env)) return false;
	const controls = readControls(dataDir);
	if (!controls.on || !signedIn(dataDir) || !host().attended(env)) return false;
	return excluded(controls.exclusions, where, home, now) === void 0;
}
/** Holds `text` as `session`'s latest reply in `turn`, replacing any before it. */
function holdReply(dataDir, session, pending, now) {
	const dir = join(dataDir, PENDING_DIR);
	mkdirSync(dir, {
		recursive: true,
		mode: 448
	});
	prune(dir, now);
	const path = pathOf(dataDir, session);
	const temp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
	const fd = openSync(temp, "wx", 384);
	try {
		writeSync(fd, JSON.stringify({
			turn: pending.turn,
			text: pending.text
		}));
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
	try {
		renameSync(temp, path);
	} catch (error) {
		rmSync(temp, { force: true });
		throw error;
	}
}
/** Takes `session`'s held reply, which is removed whatever it holds. */
function takeReply(dataDir, session) {
	const path = pathOf(dataDir, session);
	let text;
	try {
		text = readFileSync(path, "utf8");
	} catch {
		return;
	}
	rmSync(path, { force: true });
	let raw;
	try {
		raw = JSON.parse(text);
	} catch {
		return;
	}
	if (typeof raw !== "object" || raw === null) return void 0;
	const turn = promptIdOf(Reflect.get(raw, "turn"));
	const reply = Reflect.get(raw, "text");
	return turn !== void 0 && typeof reply === "string" ? {
		turn,
		text: reply
	} : void 0;
}
/** Removes `session`'s held reply, if any. */
function dropReply(dataDir, session) {
	rmSync(pathOf(dataDir, session), { force: true });
}
/** The session of each held reply, and when it was held. */
function heldReplies(dataDir) {
	const dir = join(dataDir, PENDING_DIR);
	let names;
	try {
		names = readdirSync(dir);
	} catch {
		return [];
	}
	return names.flatMap((name) => {
		const session = name.endsWith(".json") ? sessionIdOf(name.slice(0, -5)) : void 0;
		const at = statSync(join(dir, name), { throwIfNoEntry: false })?.mtimeMs;
		return session === void 0 || at === void 0 ? [] : [{
			session,
			at
		}];
	});
}
/**
* Removes the reply held for each session `is` answers true for, half-written ones too, and
* returns how many replies that was.
*/
function dropReplies(dataDir, is) {
	const dir = join(dataDir, PENDING_DIR);
	let names;
	try {
		names = readdirSync(dir);
	} catch {
		return 0;
	}
	let dropped = 0;
	for (const name of names) {
		const [id, ...rest] = name.split(".");
		const session = sessionIdOf(id);
		if (session === void 0 || !is(session)) continue;
		rmSync(join(dir, name), { force: true });
		if (rest.join(".") === "json") dropped += 1;
	}
	return dropped;
}
/** Removes every held reply, as turning capture off does. */
function dropAll(dataDir) {
	rmSync(join(dataDir, PENDING_DIR), {
		recursive: true,
		force: true
	});
}
/** Removes held replies and half-written files older than PENDING_MAX_AGE_MS. */
function prune(dir, now) {
	let names;
	try {
		names = readdirSync(dir);
	} catch {
		return;
	}
	for (const name of names) {
		const path = join(dir, name);
		try {
			if (now - statSync(path).mtimeMs > 864e5) rmSync(path, { force: true });
		} catch {}
	}
}

export { holdReply as a, cursorDataDir as c, heldReplies as i, withCursorData as l, dropReplies as n, takeReply as o, dropReply as r, wouldCapture as s, dropAll as t };
//# sourceMappingURL=pending.mjs.map