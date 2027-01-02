// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   ../core/src/recall-late.ts eac944b575a8c4e0c231ba8c75d73b30064de9c8
//   ../core/src/session-context.ts 1f84502ece9cb41ed0c0c3e2adb0c5ac0c905d86
//   src/pending.ts 81a3bcee4790bde84cad0e01fd42af7854efdf1f

import { Et as sessionIdOf, _t as captureEnvOff, bt as signedIn, ft as mayUseSignIn, ht as signInMark, vt as excluded, wt as promptIdOf, xt as host, yt as readControls } from "./host.mjs";
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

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
	if (excluded(controls.exclusions, where, home, now) !== void 0) return false;
	return mayUseSignIn(dataDir, where.session, env);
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
			text: pending.text,
			mark: pending.mark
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
	const mark = signInMark(dataDir);
	if (Reflect.get(raw, "mark") !== mark) return void 0;
	const turn = promptIdOf(Reflect.get(raw, "turn"));
	const reply = Reflect.get(raw, "text");
	return turn !== void 0 && typeof reply === "string" ? {
		turn,
		text: reply,
		mark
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
/** Removes every held reply, as turning capture off or a new sign-in does. */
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

export { holdReply as a, heldReplies as i, dropReplies as n, takeReply as o, dropReply as r, wouldCapture as s, dropAll as t };
//# sourceMappingURL=pending.mjs.map