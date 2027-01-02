// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/hook.ts 80bc13c9c32114ace6996c9f2c8b22f949bbeb9f
//   src/payload.ts 93b940856e1af669ba805afdf1096f16749c4e7c
//   src/run.ts a6dc6f2b2fa162b9e3e70452ecaabc2a61ce8d9d

import { Ct as MAX_HOOK_TEXT, D as dropCache, Et as sessionIdOf, G as signInKept, O as recallFor, S as eraseChecks, St as useHost, Tt as promptOf, a as pluginPaths, at as handle, ft as mayUseSignIn, g as sessionContextOf, gt as count, h as captureOn, ht as signInMark, it as dataDirOf, mt as noteBegun, n as CURSOR, ot as processStarted, p as signedOutLine, r as cursorSetup, t as ATTENDED_ENV, wt as promptIdOf } from "./host.mjs";
import { n as withCursorData, t as cursorDataDir } from "./data-dir.mjs";
import { a as holdReply, o as takeReply, r as dropReply, s as wouldCapture, t as dropAll } from "./pending.mjs";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";

// src/payload.ts
/** The hook events hooks/hooks.json runs this plugin for. */
const EVENTS = [
	"sessionStart",
	"beforeSubmitPrompt",
	"afterAgentResponse",
	"stop",
	"subagentStop",
	"sessionEnd"
];
const KNOWN_EVENTS = new Set(EVENTS);
/** An own data field of `raw`, never a getter or an inherited one. */
function field(raw, name) {
	const descriptor = Object.getOwnPropertyDescriptor(raw, name);
	return descriptor !== void 0 && "value" in descriptor ? descriptor.value : void 0;
}
/**
* The first workspace folder, when it is an absolute path; undefined when Cursor names none or a
* relative one; "unreadable" when the list or its first entry is the wrong type.
*/
function folderOf(raw) {
	const roots = field(raw, "workspace_roots");
	if (!Array.isArray(roots)) return "unreadable";
	if (roots.length === 0) return void 0;
	const first = roots[0];
	if (typeof first !== "string") return "unreadable";
	return first.length > 0 && isAbsolute(first) ? first : void 0;
}
function statusOf(value) {
	if (typeof value !== "string") return void 0;
	return value === "completed" || value === "aborted" || value === "error" ? value : "other";
}
/** What the plugin does with the hook input `raw`. Never throws on JSON.parse's output. */
function cursorInputOf(raw) {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return "unreadable";
	const event = field(raw, "hook_event_name");
	if (event === "subagentStop") return { kind: "subagent-stop" };
	if (event === "workspaceOpen") return { kind: "workspace-open" };
	if (event === "sessionStart") {
		const background = field(raw, "is_background_agent");
		if (typeof background !== "boolean") return "unreadable";
		return {
			kind: "session-start",
			background,
			session: sessionIdOf(field(raw, "conversation_id") ?? field(raw, "session_id"))
		};
	}
	if (typeof event !== "string" || !KNOWN_EVENTS.has(event)) return "unreadable";
	const session = sessionIdOf(field(raw, "conversation_id"));
	if (session === void 0) return "unreadable";
	if (event === "sessionEnd") return {
		kind: "session-end",
		session
	};
	const turn = promptIdOf(field(raw, "generation_id"));
	if (turn === void 0) return "unreadable";
	const cwd = folderOf(raw);
	if (cwd === "unreadable") return "unreadable";
	switch (event) {
		case "beforeSubmitPrompt": {
			const prompt = field(raw, "prompt");
			if (typeof prompt !== "string") return "unreadable";
			return {
				kind: "prompt",
				session,
				turn,
				cwd,
				...promptOf(prompt)
			};
		}
		case "afterAgentResponse": {
			const text = field(raw, "text");
			if (typeof text !== "string") return "unreadable";
			if (text.length > 1e6) return "ignore";
			return {
				kind: "response",
				session,
				turn,
				cwd,
				text
			};
		}
		case "stop": {
			const status = statusOf(field(raw, "status"));
			if (status === void 0) return "unreadable";
			return {
				kind: "stop",
				session,
				turn,
				cwd,
				status
			};
		}
		default: return "unreadable";
	}
}

// src/run.ts
/** The most stdin a hook reads. More is not a hook input this plugin acts on. */
const MAX_STDIN_BYTES = 8388608;
const PROCEED = { continue: true };
/** What a hook prints when it has nothing to add: Cursor's default for each event. */
function quietFor(raw) {
	if (typeof raw !== "object" || raw === null) return {};
	const event = Object.getOwnPropertyDescriptor(raw, "hook_event_name")?.value;
	return event === "beforeSubmitPrompt" || event === "sessionStart" ? { ...PROCEED } : {};
}
/**
* Notes when a session a person is at started, and ties the chat to the sign-in kept now
* (signed-in-since.ts in the core). Cursor runs this hook only as a chat is made, never as an old one is
* opened again, so one with no tie is from before that sign-in and stays quiet. A copy made with
* Duplicate counts as new: Cursor doesn't say what it was made from.
*
* Cursor doesn't say when a prompt sent while it is
* busy reaches its hook, so only a session begun after the person was told what capture sends
* carries it (told.ts in the core). A failure is counted, and the session is still marked attended.
*/
function noteStart(session, context) {
	const { env, started } = context;
	try {
		const dataDir = dataDirOf(env);
		if (dataDir !== void 0) noteBegun(dataDir, {
			session,
			source: "startup"
		}, env, started, signInKept(dataDir));
		handle({
			kind: "session-start",
			session
		}, {
			...context,
			env: {
				...env,
				[ATTENDED_ENV]: "1"
			}
		});
	} catch {
		const dataDir = dataDirOf(env);
		if (dataDir !== void 0) count(dataDir, "hook_errors");
	}
}
/**
* What the agent is told as a session starts: which of capture and recall run in it, and once, where
* setup is offered, that Metaphor is signed out. Cursor has no way to show the person a line.
*/
function saidAtStart(dataDir, session, env, offered) {
	const runs = session === void 0 || mayUseSignIn(dataDir, session, env);
	const line = offered ? signedOutLine(dataDir) : void 0;
	line?.done(true);
	const said = [runs ? sessionContextOf(dataDir, env) : void 0, line === void 0 ? void 0 : `Tell the person: "${line.line}"`].filter((each) => each !== void 0);
	return said.length === 0 ? void 0 : said.join("\n");
}
/** Counts an unreadable input, only while capture is on, so nothing piles up while it is off. */
function countUnreadable(dataDir) {
	if (dataDir === void 0 || !captureOn(dataDir)) return;
	count(dataDir, "skipped_unreadable");
}
/**
* Runs one hook on `stdin` and returns what it prints. Never throws, and every answer lets the
* prompt and the agent go on.
*/
async function run(stdin, env, options = {}) {
	const clock = options.clock ?? (() => performance.now());
	const startedAt = clock();
	const home = options.home ?? homedir();
	const now = options.now ?? Date.now();
	let raw;
	let dataDir;
	try {
		useHost(CURSOR);
		dataDir = cursorDataDir(env, options.platform ?? process.platform, home);
		const hookEnv = withCursorData(env, dataDir);
		if (stdin === void 0) {
			countUnreadable(dataDir);
			return JSON.stringify({});
		}
		try {
			raw = JSON.parse(stdin);
		} catch {
			countUnreadable(dataDir);
			return JSON.stringify({});
		}
		const input = cursorInputOf(raw);
		if (input === "ignore") return JSON.stringify(quietFor(raw));
		if (input === "unreadable") {
			countUnreadable(dataDir);
			return JSON.stringify(quietFor(raw));
		}
		if (dataDir !== void 0 && !captureOn(dataDir)) dropAll(dataDir);
		const context = {
			env: hookEnv,
			home,
			now,
			started: options.started ?? now
		};
		const offered = options.setupOffered ?? cursorSetup.offered(options.platform);
		switch (input.kind) {
			case "workspace-open": {
				const paths = offered && dataDir !== void 0 ? pluginPaths(dataDir, env) : [];
				return JSON.stringify(paths.length === 0 ? {} : { pluginPaths: paths });
			}
			case "session-start": {
				if (input.background) return JSON.stringify(PROCEED);
				if (input.session !== void 0) noteStart(input.session, context);
				const said = dataDir === void 0 ? void 0 : saidAtStart(dataDir, input.session, hookEnv, offered);
				return JSON.stringify({
					...PROCEED,
					env: { [ATTENDED_ENV]: "1" },
					...said === void 0 ? {} : { additional_context: said }
				});
			}
			case "prompt": {
				handle({
					kind: "prompt",
					session: input.session,
					turn: input.turn,
					cwd: input.cwd,
					subagent: false,
					text: input.text,
					...input.fromOthers === true ? { fromOthers: true } : {}
				}, context);
				if (dataDir === void 0) return JSON.stringify(PROCEED);
				const added = await recallFor({
					session: input.session,
					cwd: input.cwd,
					text: input.text
				}, {
					dataDir,
					env: hookEnv,
					home,
					now,
					startedAt,
					clock,
					...eraseChecks(dataDir),
					...options.fetch === void 0 ? {} : { fetch: options.fetch },
					...options.recallStore === void 0 ? {} : { store: options.recallStore },
					...options.origin === void 0 ? {} : { origin: options.origin },
					...options.startRefresh === void 0 ? {} : { startRefresh: options.startRefresh }
				});
				return JSON.stringify(added === void 0 ? PROCEED : {
					...PROCEED,
					additional_context: added
				});
			}
			case "response": {
				if (dataDir === void 0) return JSON.stringify({});
				const mark = signInMark(dataDir);
				const where = {
					session: input.session,
					cwd: input.cwd
				};
				if (wouldCapture(dataDir, where, hookEnv, home, now)) holdReply(dataDir, input.session, {
					turn: input.turn,
					text: input.text,
					mark
				}, now);
				return JSON.stringify({});
			}
			case "stop": {
				if (dataDir === void 0) return JSON.stringify({});
				const held = takeReply(dataDir, input.session);
				if (held !== void 0 && input.status === "completed" && held.turn === input.turn) handle({
					kind: "reply",
					session: input.session,
					turn: input.turn,
					cwd: input.cwd,
					subagent: false,
					text: held.text
				}, context);
				return JSON.stringify({});
			}
			case "subagent-stop":
				handle({ kind: "subagent-reply" }, context);
				return JSON.stringify({});
			case "session-end":
				if (dataDir !== void 0) {
					dropReply(dataDir, input.session);
					dropCache(dataDir, input.session);
				}
				handle({
					kind: "session-end",
					session: input.session
				}, context);
				return JSON.stringify({});
		}
	} catch {
		try {
			if (dataDir !== void 0) count(dataDir, "hook_errors");
		} catch {}
		return JSON.stringify(quietFor(raw));
	}
}
async function readStdin() {
	const chunks = [];
	let size = 0;
	for await (const chunk of process.stdin) {
		const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
		size += buffer.byteLength;
		if (size > 8388608) return void 0;
		chunks.push(buffer);
	}
	return Buffer.concat(chunks).toString("utf8");
}
/**
* Reads the hook's input, runs it, prints the answer and exits. Never rejects.
*
* Cursor waits for the hook to exit, so the hook exits once its answer is written: a keychain
* read recall gave up on at its deadline would otherwise keep Node alive for up to its own 10
* seconds. Nothing else is left to finish by then, since the sender and refresher run detached.
*/
async function main() {
	let stdin;
	try {
		stdin = await readStdin();
	} catch {
		stdin = void 0;
	}
	const out = await run(stdin, process.env, { started: processStarted() });
	process.stdout.write(`${out}\n`, () => process.exit(0));
}

// src/hook.ts
main();

export {  };
//# sourceMappingURL=hook.mjs.map