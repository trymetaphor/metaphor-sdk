// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   ../../contract/src/capture.ts eea2fc443cee15e6f0638306b1037a5523af46f1
//   src/keys.ts 0b5dccbb17c44d38e3e06e7ff28b33bb9034dbf7
//   src/payload.ts 31f8723cb6c076080423c00354b91a64105eaad0
//   src/setup-offered.ts 2b1523a3aa8ba5cde713a5f146a94966f9e60d68
//   src/spool.ts d5d863ceda9995cb66ca542b320e7c39d383b834

import { dirname, join } from "node:path";
import { chmodSync, closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";

// ../../contract/src/capture.ts
/** The most pasted parts a turn may name. A plugin with more joins the nearest ones first. */
const MAX_PASTED_PARTS = 50;
/**
* Whether `value` is the pasted parts of a text of `characters` characters: at most
* MAX_PASTED_PARTS, each holding something, in order, and none over another. An empty list says
* the client marks pastes and marked none in this turn. It doesn't promise that nothing was
* pasted: a client can leave a short paste unmarked. A turn with no list comes from a client that
* doesn't mark pastes, or from a plugin that can't tell.
*/
function isPastedParts(value, characters) {
	if (!Array.isArray(value) || value.length > 50) return false;
	const parts = value;
	let end = 0;
	for (const part of parts) {
		if (typeof part !== "object" || part === null || Object.keys(part).length !== 2) return false;
		const from = Object.hasOwn(part, "from") ? Reflect.get(part, "from") : void 0;
		const to = Object.hasOwn(part, "to") ? Reflect.get(part, "to") : void 0;
		if (!isPlace(from) || !isPlace(to) || from < end || to <= from) return false;
		end = to;
	}
	return end <= characters;
}
const isPlace = (value) => Number.isSafeInteger(value);
/** The clients a capture may name. Any other is written as `unknown`. */
const CAPTURE_CLIENTS = [
	"claude-code",
	"cursor",
	"codex",
	"opencode"
];
/**
* A plugin's version as telemetry writes it: three numbers, then at most an `alpha`, `beta` or
* `rc` tag with a number. A free pre-release tag such as `1.0.0-myname` is not taken, since it
* could carry anything.
*/
const CAPTURE_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-(?:alpha|beta|rc)(?:\.\d{1,4})?)?$/;
/**
* The counts a plugin keeps on the machine and sends with its next capture, for turns it did not
* send and sends that did not get through:
*
* - `skipped_headless`: turns of a run with no person at the keyboard.
* - `skipped_subagent`: turns of a subagent.
* - `skipped_denied`: turns in a folder the person told it to leave out.
* - `skipped_paused`: turns while the person paused capture.
* - `skipped_secret`: turns that were mostly a credential.
* - `truncated`: turns cut to the longest a turn may be.
* - `spool_dropped`: turns dropped from the machine's queue unsent: too old, too many, or refused.
* - `retries`: sends that did not get through and were tried again.
* - `skipped_unreadable`: turns whose hook event the plugin could not read as its agent
*   documents it, a field missing, unknown or of another type, so it sent nothing rather than
*   guess. It includes hooks another agent ran through the plugin, such as Grok Build running
*   the Claude Code plugin's hooks.
* - `skipped_empty`: turns with no words left once cleaned: they held only what the agent itself
*   added, such as a message from another session or a background task's notice, or nothing.
* - `skipped_small_talk`: the person's prompts that only acknowledged, agreed or greeted, such as
*   "ok" or "thanks", which hold no fact to keep. Their replies are still sent.
*/
const CAPTURE_COUNTS = [
	"skipped_headless",
	"skipped_subagent",
	"skipped_denied",
	"skipped_paused",
	"skipped_secret",
	"truncated",
	"spool_dropped",
	"retries",
	"skipped_unreadable",
	"skipped_empty",
	"skipped_small_talk"
];
/** The most one count may say in one capture. A plugin sends at most this; the server reads more as 0. */
const MAX_CAPTURE_COUNT = 1e5;
/**
* The name under which a body's `counts` carries its anchor: the key of one turn in the same body,
* which the counts ride with. A plugin sends the same counts with the same anchor until a 200 for
* them reaches it, so a 200 lost on the way back sends them again. The server writes the counts
* only when the anchor turn is newly kept by this request (`accepted`): sent again, the anchor is
* `same`, and the counts are not written twice. Counts with no anchor, from a plugin before it,
* are written as they always were. An older server reads counts name by name and ignores it, so
* either side may deploy first.
*/
const CAPTURE_ANCHOR = "anchor";
/** `value` if it is a client a capture may name, else `unknown`. */
function captureClientOf(value) {
	return CAPTURE_CLIENTS.find((client) => client === value) ?? "unknown";
}
/** `value` if it is a version of CAPTURE_VERSION's shape, else `unknown`. */
function captureVersionOf(value) {
	return typeof value === "string" && CAPTURE_VERSION.test(value) ? value : "unknown";
}
/**
* What each double holds, in order (double1 is the first). `count` is 1 on every point.
* `turns` is how many the body held, once it was read as a capture; `accepted`, `same` and
* `conflicts` what became of those answered before the request ended. `sourceTokens` estimates
* the accepted turns' size as the meter does. The rest are the plugin's own counts
* (CAPTURE_COUNTS), written only when the capture is `ok`: a plugin sends them again after any
* other answer, so counting them then would count them twice.
*/
const CAPTURE_DOUBLES = [
	"count",
	"turns",
	"accepted",
	"same",
	"conflicts",
	"sourceTokens",
	...CAPTURE_COUNTS
];

// src/payload.ts
/**
* An ID the plugin keys or names a file by. Claude Code's are UUIDs; anything outside this
* shape is refused, so an ID can't reach a path or carry text.
*/
const ID = /^[A-Za-z0-9_-]{1,128}$/;
/** The longest text a hook reads. A longer one is not a turn worth keeping whole. */
const MAX_HOOK_TEXT = 1e6;
function field(input, name) {
	return Object.hasOwn(input, name) ? Reflect.get(input, name) : void 0;
}
function isSessionId(value) {
	return typeof value === "string" && ID.test(value);
}
/** `value` as a session ID, or undefined when it is not one. */
function sessionIdOf(value) {
	return isSessionId(value) ? value : void 0;
}
function isPromptId(value) {
	return typeof value === "string" && ID.test(value);
}
/** `value` as a turn's ID, or undefined when it is not one. */
function promptIdOf(value) {
	return isPromptId(value) ? value : void 0;
}
function text(value) {
	return typeof value === "string" && value.length <= 1e6 ? value : void 0;
}
/**
* The tags Claude Code puts around words that are neither the person's nor of this chat's own work, such
* as a message from another session or a channel. Teammates, subagents and background tasks work for
* this chat, and have tags of their own (clean.ts).
*/
const OTHERS_TAGS = [
	"cross-session-message",
	"channel",
	"webhook-payload",
	"non-user-message",
	"coordinator-task",
	"routine-fire-payload",
	"github-trigger-context"
];
/** Claude Code's `channel` always names its source. A bare one is a person's own, as in a pasted feed. */
const OTHERS = new RegExp(`<(?:channel\\s|(?:${OTHERS_TAGS.filter((tag) => tag !== "channel").join("|")})(?![A-Za-z0-9_:.!?-]))`, "i");
/** Whether `prompt` holds words in one of OTHERS_TAGS. */
const holdsOthers = (prompt) => OTHERS.test(prompt);
/** A prompt's text, or "" for one too long to read: it isn't kept, but its reply still may be. */
function promptOf(prompt) {
	return {
		text: text(prompt) ?? "",
		...holdsOthers(prompt) ? { fromOthers: true } : {}
	};
}
/** Fields of Grok's and Cursor's hook input that Claude Code's never has. */
const OTHER_AGENT_FIELDS = [
	"cursor_version",
	"conversation_id",
	"hookEventName"
];
/**
* Whether another agent, not Claude Code, ran this hook. Checked before the payload is read, so
* a payload shaped like Claude Code's is still skipped.
*
* Grok's terminal UI gives every hook process GROK_SESSION_ID. The environment is inherited, so a
* Claude Code session started from a Grok shell or hook has it too, under a session of its own.
* So the variable marks Grok's hook only when it names the payload's own session.
*/
function otherAgentRan(raw, env) {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return false;
	if (OTHER_AGENT_FIELDS.some((name) => Object.hasOwn(raw, name))) return true;
	const grokSession = env.GROK_SESSION_ID ?? "";
	return grokSession !== "" && field(raw, "session_id") === grokSession;
}
/** The hook input `raw` holds, or undefined when it is not one this plugin captures from. */
function hookInputOf(raw) {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return void 0;
	const event = field(raw, "hook_event_name");
	const session = field(raw, "session_id");
	if (!isSessionId(session)) return void 0;
	const promptId = field(raw, "prompt_id");
	const turn = isPromptId(promptId) ? promptId : void 0;
	const cwdValue = field(raw, "cwd");
	const cwd = typeof cwdValue === "string" && cwdValue.length > 0 ? cwdValue : void 0;
	const subagent = field(raw, "agent_id") !== void 0 || field(raw, "agent_type") !== void 0;
	switch (event) {
		case "UserPromptSubmit": {
			const prompt = field(raw, "prompt");
			if (typeof prompt !== "string") return void 0;
			return {
				kind: "prompt",
				session,
				turn,
				cwd,
				subagent,
				...promptOf(prompt)
			};
		}
		case "Stop": {
			const reply = text(field(raw, "last_assistant_message"));
			return reply === void 0 ? void 0 : {
				kind: "reply",
				session,
				turn,
				cwd,
				subagent,
				text: reply
			};
		}
		case "SubagentStop": return { kind: "subagent-reply" };
		case "SessionEnd": return {
			kind: "session-end",
			session
		};
		default: return;
	}
}
const SESSION_SOURCES = [
	"startup",
	"resume",
	"clear",
	"compact",
	"fork"
];
function isSessionSource(value) {
	return SESSION_SOURCES.some((source) => source === value);
}
/**
* The Metaphor forget tool, as Claude Code names an MCP tool: `mcp__<server>__forget`, where a
* plugin's server is `plugin_<plugin>_<server>`. The plugin's server is `metaphor`, and a person
* may connect it under a name of their own that still says metaphor.
*/
const FORGET_TOOL = /^mcp__[A-Za-z0-9_-]*metaphor[A-Za-z0-9_-]*__forget$/;
/** The recall hook input `raw` holds, or undefined when it is not one. */
function recallHookInputOf(raw) {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return void 0;
	const session = field(raw, "session_id");
	if (!isSessionId(session)) return void 0;
	switch (field(raw, "hook_event_name")) {
		case "SessionStart": {
			const value = field(raw, "source");
			const source = isSessionSource(value) ? value : "other";
			const cwdValue = field(raw, "cwd");
			return {
				kind: "session-start",
				session,
				cwd: typeof cwdValue === "string" && cwdValue.length > 0 ? cwdValue : void 0,
				source
			};
		}
		case "PostToolUse": {
			const tool = field(raw, "tool_name");
			return typeof tool === "string" && FORGET_TOOL.test(tool) ? {
				kind: "forget-tool",
				session
			} : void 0;
		}
		default: return;
	}
}

// src/setup-offered.ts
/**
* Whether the plugin offers setup here: on macOS only, for now. Elsewhere the plugin can't always
* tell which windows started after setup, and Claude Code hasn't been seen to run the tools' helper.
*/
const setupOffered = (platform = process.platform) => platform === "darwin";

// src/keys.ts
/** The namespace of every capture key. Never change it: every key already sent would change. */
const CAPTURE_NAMESPACE = "ac2bdbcb-4648-46d3-b3a9-13203c55fa9d";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function isTurnKey(value) {
	return typeof value === "string" && UUID.test(value);
}
/**
* The namespace of every conversation's ID, apart from CAPTURE_NAMESPACE so an ID is never a
* turn's key. Never change it: one conversation would become two.
*/
const CONVERSATION_NAMESPACE = "5b0f3c1e-7a64-4d0e-9c55-2e8d1f6b7a30";
/** A UUIDv5 (RFC 9562, section 5.5) of `name` under `namespace`, in lowercase. */
function uuidV5(namespace, name) {
	const space = Buffer.from(namespace.replaceAll("-", ""), "hex");
	const bytes = createHash("sha1").update(space).update(name, "utf8").digest().subarray(0, 16);
	bytes.writeUInt8((bytes.readUInt8(6) & 15 | 80) >>> 0, 6);
	bytes.writeUInt8((bytes.readUInt8(8) & 63 | 128) >>> 0, 8);
	const hex = bytes.toString("hex");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
function isConversationId(value) {
	return UUID.test(value);
}
/**
* The conversation ID of every turn of `session` sent under the sign-in `clientId`. Each sign-in
* registers its own client (oauth.ts), and a renewed token keeps it. So two accounts that carry on
* one session never share an ID. Neither do two sign-ins of one person, or two machines.
*/
function conversationId(clientId, session) {
	const id = uuidV5(CONVERSATION_NAMESPACE, JSON.stringify([clientId, session]));
	if (!isConversationId(id)) throw new Error("A UUIDv5 did not have the UUID shape");
	return id;
}
/**
* The key of one side of one turn. IDs hold no newline (payload.ts), so the name is unambiguous.
* `nth` counts the other prompts sent before this one under the same turn ID: 0 for the first,
* which is every prompt of an agent that gives each its own.
*/
function turnKey(session, turn, role, nth = 0) {
	const name = `${session}\n${turn}\n${role}${nth === 0 ? "" : `\n${nth}`}`;
	const key = uuidV5(CAPTURE_NAMESPACE, name);
	if (!isTurnKey(key)) throw new Error("A UUIDv5 did not have the UUID shape");
	return key;
}

// src/spool.ts
const SPOOL_DIR = "spool";
const COUNTS_FILE = "counts.log";
/** Counts taken for a send that has not been answered yet. */
const SENDING_SUFFIX = ".sending";
const MAX_SPOOL_TURNS = 1e3;
const MAX_SPOOL_BYTES = 10485760;
const MAX_SPOOL_AGE_MS = 6048e5;
/** A temporary file older than this was left by a run that was killed. */
const STALE_TEMP_MS = 6e4;
/** counts.log stops growing here; counts past it are lost, never the turns. */
const MAX_COUNTS_BYTES = 1048576;
/** The counts the server reads (@metaphorlabs/contract/capture), and the plugin's own. */
const SENT_COUNTS = CAPTURE_COUNTS;
const LOCAL_COUNTS = [
	"skipped_no_turn",
	"skipped_injected",
	"hook_errors",
	"send_conflicts"
];
const ALL_COUNTS = [...SENT_COUNTS, ...LOCAL_COUNTS];
function isCount(value) {
	return ALL_COUNTS.some((name) => name === value);
}
const FILE_MODE = 384;
const DIR_MODE = 448;
/**
* The spool directory, made 0700 if it is missing. Refuses a directory that is a symlink,
* which could point the spool somewhere the person didn't choose.
*/
function spoolDir(dataDir) {
	mkdirSync(dataDir, {
		recursive: true,
		mode: DIR_MODE
	});
	const dir = join(dataDir, SPOOL_DIR);
	mkdirSync(dir, {
		recursive: true,
		mode: DIR_MODE
	});
	const stat = lstatSync(dir);
	if (!stat.isDirectory()) throw new Error("The spool is not a directory");
	if ((stat.mode & 511) !== DIR_MODE) chmodSync(dir, DIR_MODE);
	return dir;
}
/** Writes `text` to `path` whole: a new 0600 file, renamed over `path`. */
function writeAtomic(path, text) {
	const temp = join(dirname(path), `.${randomBytes(8).toString("hex")}.tmp`);
	const fd = openSync(temp, "wx", FILE_MODE);
	try {
		writeSync(fd, text);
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
/** Adds one to the count `name`. */
function count(dataDir, name) {
	addLine(dataDir, COUNTS_FILE, name);
}
/** Appends `line` to `file` in the data folder, until it holds MAX_COUNTS_BYTES. */
function addLine(dataDir, file, line) {
	mkdirSync(dataDir, {
		recursive: true,
		mode: DIR_MODE
	});
	const path = join(dataDir, file);
	const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, FILE_MODE);
	try {
		const stat = fstatSync(fd);
		if (!stat.isFile()) throw new Error(`${file} is not a file`);
		if (stat.size >= MAX_COUNTS_BYTES) return;
		writeSync(fd, `${line}\n`);
	} finally {
		closeSync(fd);
	}
}
/** Turns dropped unsent that the person hasn't been told of, one reason a line. */
const DROPPED_FILE = "dropped.log";
/** Counts a turn dropped unsent: for the server, and for the person (notice.ts). */
function countDropped(dataDir, reason) {
	count(dataDir, "spool_dropped");
	try {
		addLine(dataDir, DROPPED_FILE, reason);
	} catch {}
}
/** The turns dropped unsent since the person was last told. */
function readDropped(dataDir) {
	let lines;
	try {
		const path = join(dataDir, DROPPED_FILE);
		lines = lstatSync(path).isFile() ? readFileSync(path, "utf8").split("\n") : [];
	} catch {
		return {
			unsent: 0,
			refused: 0
		};
	}
	const of = (reason) => lines.filter((line) => line === reason).length;
	return {
		unsent: of("unsent"),
		refused: of("refused")
	};
}
/** Forgets the drops the person was told of. With more since, all are kept, to be told again. */
function clearDropped(dataDir, told) {
	const now = readDropped(dataDir);
	if (now.unsent !== told.unsent || now.refused !== told.refused) return;
	rmSync(join(dataDir, DROPPED_FILE), { force: true });
}
/** Forgets every drop, told of or not: the person turned capture off, or someone signs in. */
function forgetDropped(dataDir) {
	rmSync(join(dataDir, DROPPED_FILE), { force: true });
}
/** The counts in one counts file, by name. Lines it doesn't know are ignored. */
function tally(text) {
	const counts = {};
	for (const line of text.split("\n")) if (isCount(line)) counts[line] = (counts[line] ?? 0) + 1;
	return counts;
}
function turnOf(text) {
	let raw;
	try {
		raw = JSON.parse(text);
	} catch {
		return;
	}
	if (typeof raw !== "object" || raw === null) return void 0;
	const key = Reflect.get(raw, "key");
	const role = Reflect.get(raw, "role");
	const body = Reflect.get(raw, "text");
	const at = Reflect.get(raw, "at");
	if (!isTurnKey(key)) return void 0;
	if (role !== "user" && role !== "assistant") return void 0;
	if (typeof body !== "string" || typeof at !== "number" || !Number.isFinite(at)) return void 0;
	const session = sessionIdOf(Reflect.get(raw, "session"));
	const cwd = Reflect.get(raw, "cwd");
	const from = session !== void 0 && typeof cwd === "string" ? {
		session,
		cwd
	} : {};
	const turn = promptIdOf(Reflect.get(raw, "turn"));
	const under = Reflect.get(raw, "under");
	const parts = Reflect.get(raw, "pasted");
	const pasted = role === "user" && parts !== void 0 && isPastedParts(parts, Array.from(body).length) ? { pasted: parts } : {};
	return {
		key,
		role,
		text: body,
		...Reflect.get(raw, "context") === true ? { context: true } : {},
		...pasted,
		at,
		...typeof under === "string" ? { under } : {},
		...from,
		...turn === void 0 ? {} : { turn }
	};
}
function entries(dir) {
	const turns = [];
	const temps = [];
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		let stat;
		try {
			stat = lstatSync(path);
		} catch {
			continue;
		}
		if (!stat.isFile()) continue;
		const entry = {
			name,
			path,
			size: stat.size,
			modified: stat.mtimeMs
		};
		if (name.endsWith(".tmp")) temps.push(entry);
		else if (name.endsWith(".json")) turns.push(entry);
	}
	return {
		turns,
		temps
	};
}
/** Removes what is past the spool's limits, oldest first, counting each turn dropped. */
function enforceCaps(dataDir, now) {
	const { turns, temps } = entries(spoolDir(dataDir));
	for (const temp of temps) if (now - temp.modified > STALE_TEMP_MS) rmSync(temp.path, { force: true });
	turns.sort((a, b) => a.modified - b.modified || a.name.localeCompare(b.name));
	let bytes = turns.reduce((sum, entry) => sum + entry.size, 0);
	let left = turns.length;
	for (const entry of turns) {
		if (!(now - entry.modified > 6048e5) && left <= 1e3 && bytes <= 10485760) break;
		rmSync(entry.path, { force: true });
		bytes -= entry.size;
		left -= 1;
		countDropped(dataDir, "unsent");
	}
}
/** Spools one side of a turn and keeps the spool within its limits. */
function spool(dataDir, turn) {
	const dir = spoolDir(dataDir);
	writeAtomic(join(dir, `${turn.key}.json`), JSON.stringify(turn));
	enforceCaps(dataDir, turn.at);
}
/**
* Spools a prompt for an agent that may give two prompts one turn ID, and returns the key it got.
* The first takes `keyAt(0)`, and one with other words the next key no other has. `claim` says who
* has a key (ledger.ts, claimKey). The same words under one turn ID are that prompt again: they are
* spooled once more only while `used`, the keys known to be spooled, lacks theirs. Where the ledger
* can't say, the prompts still waiting say which keys are taken.
*/
function spoolPrompt(dataDir, prompt, keyAt, claim, used) {
	const words = createHash("sha256").update(JSON.stringify([
		prompt.session,
		prompt.turn,
		prompt.text
	]), "utf8").digest("hex");
	for (let nth = 0;; nth += 1) {
		const key = keyAt(nth);
		const claimed = claim(key, words);
		if (claimed === "taken") continue;
		if (claimed === "unknown") {
			const waits = spooled(dataDir).find((turn) => turn.key === key);
			if (waits !== void 0 && waits.text !== prompt.text) continue;
		}
		if (claimed !== "again" || !used.has(key)) spool(dataDir, {
			...prompt,
			key
		});
		return key;
	}
}
/**
* Deletes each turn typed under another sign-in than the one kept now, which `markNow` reads after
* the turns are listed: a caller that stalled while someone signed in deletes none of theirs.
*
* It isn't counted with the turns deleted unsent. The person here now may be someone else, who
* mustn't learn that another person's turns waited here.
*/
function dropOthers(dataDir, markNow) {
	const dir = spoolDir(dataDir);
	const turns = spooled(dataDir);
	const mark = markNow();
	if (mark === "unreadable") return;
	for (const turn of turns) if (turn.under !== mark) rmSync(join(dir, `${turn.key}.json`), { force: true });
}
/** Every turn in the spool, oldest first and a prompt before its reply. Bad files are removed. */
function spooled(dataDir) {
	const dir = spoolDir(dataDir);
	const turns = [];
	for (const entry of entries(dir).turns) {
		let text;
		try {
			text = readFileSync(entry.path, "utf8");
		} catch {
			continue;
		}
		const turn = turnOf(text);
		if (turn === void 0 || `${turn.key}.json` !== entry.name) {
			rmSync(entry.path, { force: true });
			continue;
		}
		turns.push(turn);
	}
	const order = (role) => role === "user" ? 0 : 1;
	return turns.sort((a, b) => a.at - b.at || order(a.role) - order(b.role));
}
/**
* Removes each of `turns` from the spool only if its file still holds that very turn. A turn
* spooled again under the same key while the batch was out (a reply that grew) is newer than
* what the server answered for, so it stays and goes with the next send. The file is moved
* aside before it is compared, so a turn spooled during the compare is never the one removed.
*/
function unspoolSent(dataDir, turns) {
	const dir = spoolDir(dataDir);
	for (const turn of turns) {
		if (!isTurnKey(turn.key)) continue;
		const path = join(dir, `${turn.key}.json`);
		const aside = join(dir, `.${randomBytes(8).toString("hex")}.sent.tmp`);
		try {
			renameSync(path, aside);
		} catch {
			continue;
		}
		let held;
		try {
			held = turnOf(readFileSync(aside, "utf8"));
		} catch {
			held = void 0;
		}
		if (!(held !== void 0 && held.key === turn.key && held.role === turn.role && held.text === turn.text && held.at === turn.at)) try {
			linkSync(aside, path);
		} catch {}
		rmSync(aside, { force: true });
	}
}
/**
* Removes the turns spooled under `keys`, whatever they hold, and returns the keys of those there were.
* A forget-session runs this, under the sender lock, so no send has them out.
*/
function dropKeys(dataDir, keys) {
	const dir = spoolDir(dataDir);
	const dropped = /* @__PURE__ */ new Set();
	for (const key of keys) {
		if (!isTurnKey(key)) continue;
		try {
			unlinkSync(join(dir, `${key}.json`));
			dropped.add(key);
		} catch {}
	}
	return dropped;
}
/** The counts taken for a send that no 200 has answered yet, with the turn they ride with. */
const FROZEN_COUNTS_FILE = `counts.anchored${SENDING_SUFFIX}`;
function readFrozen(path) {
	let text;
	try {
		const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
		try {
			if (!fstatSync(fd).isFile()) return void 0;
			text = readFileSync(fd, "utf8");
		} finally {
			closeSync(fd);
		}
	} catch {
		return;
	}
	let value;
	try {
		value = JSON.parse(text);
	} catch {
		return;
	}
	if (typeof value !== "object" || value === null) return void 0;
	const anchor = Reflect.get(value, "anchor");
	const found = Reflect.get(value, "counts");
	const sent = Reflect.get(value, "sent");
	const counts = {};
	if (typeof found === "object" && found !== null) for (const name of ALL_COUNTS) {
		const number = Reflect.get(found, name);
		if (Number.isSafeInteger(number) && number > 0) counts[name] = number;
	}
	return {
		...isTurnKey(anchor) ? { anchor } : {},
		counts,
		sent: Array.isArray(sent) ? sent.filter(isTurnKey) : []
	};
}
function writeFrozen(path, frozen) {
	if (lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) rmSync(path, {
		recursive: true,
		force: true
	});
	writeAtomic(path, JSON.stringify(frozen));
}
/** Moves counts.log and any counts a plugin before anchors left into one sum, and returns it. */
function takeLogged(dataDir) {
	try {
		renameSync(join(dataDir, COUNTS_FILE), join(dataDir, `counts.${randomBytes(8).toString("hex")}${SENDING_SUFFIX}`));
	} catch {}
	const counts = {};
	for (const name of readdirSync(dataDir)) {
		if (!name.endsWith(".sending") || name === "counts.anchored.sending") continue;
		const found = tally(readFileSync(join(dataDir, name), "utf8"));
		for (const count of ALL_COUNTS) {
			const value = found[count];
			if (value !== void 0) counts[count] = (counts[count] ?? 0) + value;
		}
	}
	return counts;
}
function removeLogged(dataDir) {
	for (const name of readdirSync(dataDir)) if (name.endsWith(".sending") && name !== "counts.anchored.sending") rmSync(join(dataDir, name), { force: true });
}
function takeCounts(dataDir, keys = [], spooledKeys = keys) {
	mkdirSync(dataDir, {
		recursive: true,
		mode: DIR_MODE
	});
	const path = join(dataDir, FROZEN_COUNTS_FILE);
	const before = readFrozen(path) ?? {
		counts: {},
		sent: []
	};
	const sent = [.../* @__PURE__ */ new Set([...before.sent, ...keys])].slice(-1e3);
	if (keys.length === 0) return Object.keys(before.counts).length > 0 ? before.counts : takeLogged(dataDir);
	if (before.anchor !== void 0) {
		if (keys.includes(before.anchor)) {
			writeFrozen(path, {
				...before,
				sent
			});
			return {
				...before.counts,
				anchor: before.anchor
			};
		}
		if (spooledKeys.includes(before.anchor)) {
			writeFrozen(path, {
				...before,
				sent
			});
			return {};
		}
	}
	let counts = before.anchor === void 0 ? before.counts : {};
	const fresh = Object.keys(counts).length === 0;
	if (fresh) counts = takeLogged(dataDir);
	const anchor = keys.findLast((key) => !before.sent.includes(key));
	const empty = Object.keys(counts).length === 0;
	writeFrozen(path, {
		...anchor && !empty ? { anchor } : {},
		counts,
		sent
	});
	if (fresh) removeLogged(dataDir);
	return anchor === void 0 || empty ? {} : {
		...counts,
		anchor
	};
}
/**
* Applies a 200: the counts sent with it are the server's now. Counts that went without, whether
* waiting for a turn or for their anchor's, stay frozen with their anchor.
*/
function answeredCounts(dataDir, countsSent) {
	const path = join(dataDir, FROZEN_COUNTS_FILE);
	const frozen = readFrozen(path);
	if (countsSent || frozen === void 0 || Object.keys(frozen.counts).length === 0) {
		clearSentCounts(dataDir);
		return;
	}
	writeFrozen(path, {
		...frozen,
		sent: []
	});
	removeLogged(dataDir);
}
/** Forgets the counts taken for sends, once the server has them. */
function clearSentCounts(dataDir) {
	for (const name of readdirSync(dataDir)) if (name.endsWith(".sending")) unlinkSync(join(dataDir, name));
}
/**
* Makes `dir` and the folders in it writable by this user, never through a link, so they can be
* deleted. False when `dir` is not a real folder or one of them can't be changed.
*/
function openUp(dir) {
	try {
		if (!lstatSync(dir).isDirectory()) return false;
		chmodSync(dir, DIR_MODE);
		for (const entry of readdirSync(dir, { withFileTypes: true })) if (entry.isDirectory() && !openUp(join(dir, entry.name))) return false;
		return true;
	} catch {
		return false;
	}
}
/** Whether any turn waits here. Only reads: spooled() would make the folder. */
const waitingHere = (dataDir) => lstatSync(join(dataDir, "spool"), { throwIfNoEntry: false })?.isDirectory() === true && spooled(dataDir).length > 0;
/**
* Deletes the spool and every count. Run when capture is turned off or the server says off. A
* spool this user made read-only is opened back up and deleted; one that still can't be deleted
* throws, and capture deletes it before it is turned on again (command.ts's allow).
*/
function deleteSpool(dataDir) {
	const dir = join(dataDir, SPOOL_DIR);
	try {
		rmSync(dir, {
			recursive: true,
			force: true
		});
	} catch (error) {
		if (!openUp(dir)) throw error;
		rmSync(dir, {
			recursive: true,
			force: true
		});
	}
	rmSync(join(dataDir, COUNTS_FILE), { force: true });
	let names;
	try {
		names = readdirSync(dataDir);
	} catch {
		return;
	}
	for (const name of names) if (name.endsWith(".sending")) rmSync(join(dataDir, name), { force: true });
}

export { hookInputOf as A, writeAtomic as C, setupOffered as D, turnKey as E, MAX_CAPTURE_COUNT as F, captureClientOf as I, captureVersionOf as L, recallHookInputOf as M, sessionIdOf as N, OTHERS_TAGS as O, CAPTURE_ANCHOR as P, waitingHere as S, isTurnKey as T, spool as _, SPOOL_DIR as a, takeCounts as b, clearDropped as c, deleteSpool as d, dropKeys as f, readDropped as g, forgetDropped as h, SENT_COUNTS as i, otherAgentRan as j, holdsOthers as k, count as l, enforceCaps as m, MAX_SPOOL_BYTES as n, addLine as o, dropOthers as p, MAX_SPOOL_TURNS as r, answeredCounts as s, MAX_SPOOL_AGE_MS as t, countDropped as u, spoolPrompt as v, conversationId as w, unspoolSent as x, spooled as y };
//# sourceMappingURL=spool.mjs.map