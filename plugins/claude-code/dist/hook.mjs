// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/hook.ts b78bf36dad59bf18e6f87609836a7a5e68715fee
//   src/run.ts 998cacaf2006ab4629fde389e1c4e6c39a0719ab

import { F as remotesNeeded, I as remotesRootOf, N as readControls, P as readRemotes, R as host, S as handle, x as dataDirOf, z as useHost } from "./sender.mjs";
import { _ as sessionIdOf, a as count, g as recallHookInputOf, h as otherAgentRan, m as hookInputOf } from "./spool.mjs";
import { N as marked, s as PROMPT_DEADLINE_MS } from "./recall-late.mjs";
import { i as sessionStart, n as forgotten, r as promptRecall, t as endSession } from "./recall-hook.mjs";
import { i as pruneStale, n as dropTyped, o as parsed, s as readStdin } from "./typed.mjs";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";

// src/run.ts
/** Counts a hook error where capture's counts are kept. Never throws. */
function countError(env) {
	try {
		const dataDir = dataDirOf(env);
		if (dataDir !== void 0) count(dataDir, "hook_errors");
	} catch {}
}
/** Captures `input`. Never throws: a failure is counted and the turn is lost. */
function capture(input, env, home, now) {
	try {
		handle(input, {
			env,
			home,
			now
		});
	} catch {
		countError(env);
	}
}
/**
* Keeps the words kept for /metaphor:capture (typed.ts) from outlasting their use, for `raw`, any
* hook's input. A prompt deletes its session's words: Claude Code runs this hook before the
* command's own (UserPromptExpansion), so words kept for an earlier run whose program never ran
* can't be read as this run's. Any prompt does it, even one the person didn't type: at worst a
* command then says it couldn't read its words, and changes nothing. A session's end deletes its
* words, and every hook deletes any session's stale ones. Never throws.
*/
function tidyTyped(raw, env) {
	const dataDir = dataDirOf(env);
	if (dataDir === void 0) return;
	if (typeof raw === "object" && raw !== null) {
		const event = Reflect.get(raw, "hook_event_name");
		const session = sessionIdOf(Reflect.get(raw, "session_id"));
		if (session !== void 0 && (event === "UserPromptSubmit" || event === "SessionEnd")) dropTyped(dataDir, session);
	}
	pruneStale(dataDir, Date.now());
}
/** How long SessionStart may spend reading a repo's remotes: well inside its 2-second timeout. */
const SESSION_REMOTES_MS = 1e3;
/**
* Reads the remotes of `cwd`'s repo once, without blocking, and cut off after `ms`, when a list
* names a remote. Every folder check in this run, capture's and recall's, then answers from that
* one read (Host.remotes), so git can't hold a prompt past its deadline: remotes not read in time
* deny the turn. Returns what puts the host back.
*/
async function readRemotesAhead(dataDir, cwd, ms) {
	const nothing = () => {};
	if (dataDir === void 0 || cwd === void 0 || !isAbsolute(cwd)) return nothing;
	if (!remotesNeeded(readControls(dataDir).exclusions)) return nothing;
	const root = remotesRootOf(cwd);
	if (root === void 0) return nothing;
	const signal = ms > 0 ? AbortSignal.timeout(Math.floor(ms)) : AbortSignal.abort();
	const found = await readRemotes(root, signal);
	const previous = host();
	useHost({
		...previous,
		remotes: (asked) => asked === root ? found : void 0
	});
	return () => useHost(previous);
}
/** Claude Code's answer adding `text` as context to `event`, or nothing to print. */
function added(event, text) {
	if (text === void 0) return void 0;
	return JSON.stringify({ hookSpecificOutput: {
		hookEventName: event,
		additionalContext: text
	} });
}
/** Runs every part of the hook on `stdin`: what to print, or undefined for nothing. Never throws. */
async function runHook(stdin, env, options = {}) {
	const home = options.home ?? homedir();
	const now = options.now ?? Date.now();
	try {
		const input = parsed(stdin);
		marked(options.trace, "parsed");
		if (input === void 0) return void 0;
		tidyTyped(input.raw, env);
		if (otherAgentRan(input.raw, env)) {
			capture({ kind: "other-agent" }, env, home, now);
			return;
		}
		const dataDir = dataDirOf(env);
		const context = (dir) => ({
			dataDir: dir,
			env,
			home,
			now,
			...options.clock === void 0 ? {} : { clock: options.clock },
			...options.startedAt === void 0 ? {} : { startedAt: options.startedAt },
			...options.deadlineMs === void 0 ? {} : { deadlineMs: options.deadlineMs },
			...options.fetch === void 0 ? {} : { fetch: options.fetch },
			...options.recallStore === void 0 ? {} : { store: options.recallStore },
			...options.origin === void 0 ? {} : { origin: options.origin },
			...options.startRefresh === void 0 ? {} : { startRefresh: options.startRefresh },
			...options.trace === void 0 ? {} : { trace: options.trace }
		});
		const recallInput = recallHookInputOf(input.raw);
		if (recallInput !== void 0) {
			if (dataDir === void 0) return void 0;
			if (recallInput.kind === "forget-tool") {
				forgotten(dataDir, now);
				return;
			}
			const restore = await readRemotesAhead(dataDir, recallInput.cwd, SESSION_REMOTES_MS);
			try {
				return added("SessionStart", sessionStart(recallInput, context(dataDir)));
			} finally {
				restore();
			}
		}
		const hook = hookInputOf(input.raw);
		if (hook === void 0) return void 0;
		if (hook.kind !== "prompt") {
			capture(hook, env, home, now);
			if (dataDir !== void 0 && hook.kind === "session-end") endSession(dataDir, hook.session);
			return;
		}
		const clock = options.clock ?? (() => performance.now());
		const left = (options.deadlineMs ?? 1e3) - (clock() - (options.startedAt ?? 0));
		const restore = await readRemotesAhead(dataDir, hook.cwd, left);
		try {
			capture(hook, env, home, now);
			marked(options.trace, "spooled");
			if (dataDir === void 0 || hook.subagent) return void 0;
			return added("UserPromptSubmit", (await promptRecall({
				session: hook.session,
				turn: hook.turn,
				cwd: hook.cwd,
				text: hook.text
			}, context(dataDir))).block);
		} finally {
			restore();
		}
	} catch {
		countError(env);
		return;
	}
}
/**
* Reads the hook's input, runs it, prints the answer and exits. Never rejects.
*
* Claude Code waits for the hook to exit, so it exits once its answer is written: a keychain read
* recall gave up on at its deadline would otherwise keep Node alive. The late recall, the brief
* fetch and the sign-in's renewal run in the background hooks (background.ts), and the sender
* detached, so nothing is left to finish by then.
*/
async function main() {
	let stdin;
	try {
		stdin = await readStdin();
	} catch {
		stdin = void 0;
	}
	const out = await runHook(stdin, process.env);
	if (out === void 0) process.exit(0);
	process.stdout.write(`${out}\n`, () => process.exit(0));
}

// src/hook.ts
main();

export {  };
//# sourceMappingURL=hook.mjs.map