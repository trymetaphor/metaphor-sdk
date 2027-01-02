// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/hook.ts b78bf36dad59bf18e6f87609836a7a5e68715fee
//   src/recall-hook.ts a7faa7aaab4762d7b54fa4c7ee355b00323d1108
//   src/run.ts c93ac21d7624a801f6f5e000d438c03c24ccbd85

import { $ as handle, Ft as processStart, It as signInMark, Jt as readRemotes, Nt as noteBegun, Q as dataDirOf, Xt as remotesRootOf, Yt as remotesNeeded, en as host, pt as PLUGIN_VERSION, qt as readControls, st as isSmallTalk, tn as useHost } from "./sender.mjs";
import { Ct as claimDroppedDaily, Nt as signInKept, a as addedBefore, gt as discardCached, h as pick, m as noteAdded, p as marked, s as blockOf, u as dropCache, v as recallAllowed, wt as claimNotice, x as recallWith, y as recallOn } from "./recall.mjs";
import { A as hookInputOf, D as setupOffered, M as recallHookInputOf, N as sessionIdOf, j as otherAgentRan, l as count } from "./spool.mjs";
import { n as BRIEF_NOTE } from "./brief.mjs";
import { n as takeHookStats, r as wholeOf, t as recordHookRun } from "./hook-stats.mjs";
import { E as readBrief, _ as dropCarry, a as eraseChecks, c as newLateToken, f as LATE_DIR, h as currentGrantId, i as dropLate, j as takeCarry, l as noteTurn, n as claimLate, p as briefFailedAt, s as forgotten } from "./recall-late.mjs";
import { n as sessionContextOf } from "./session-context.mjs";
import { a as setupLine } from "./setup-line.mjs";
import { i as pruneStale, n as dropTyped, o as parsed, s as readStdin } from "./typed.mjs";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";

// src/recall-hook.ts
/**
* Says whether anyone has signed in since this call. A prompt's hook calls it first: someone who signs
* in from the prompt's chat while the hook sleeps didn't type the prompt, so it isn't asked as them.
*/
function watchSignIn(dataDir) {
	const mark = signInMark(dataDir);
	const served = currentGrantId(dataDir);
	return () => signInMark(dataDir) !== mark || served !== void 0 && currentGrantId(dataDir) !== served;
}
/**
* What a session starts with: which of capture and recall run in it, and the cached brief. Undefined
* when recall may not run here. Reads local files only.
*/
function sessionStart(input, context) {
	const { dataDir, now } = context;
	if (input.source === "clear" || input.source === "compact") dropCache(dataDir, input.session);
	if (!recallAllowed(context, input.session, input.cwd) || input.cwd === void 0) return;
	const checks = eraseChecks(dataDir);
	const brief = readBrief(dataDir, now);
	const said = sessionContextOf(dataDir, context.env);
	let text = said;
	let lines = 0;
	if (brief !== void 0 && brief.lines.length > 0) {
		const picked = pick(brief.lines, addedBefore(dataDir, input.session), 800, BRIEF_NOTE, "brief");
		if (picked.lines.length > 0) {
			noteAdded(dataDir, input.session, picked.hashes);
			const block = blockOf(picked.lines, BRIEF_NOTE);
			text = said === void 0 ? block : `${said}\n\n${block}`;
			lines = picked.lines.length;
		}
	}
	countRun(context, "session-start", startOutcomeOf(dataDir, brief, lines, now), lines, text);
	return lines > 0 && checks.overtaken(void 0) ? said : text;
}
/**
* What a session start that added `lines` brief lines came to. With none, it says why: the last
* fetch failed since the brief was kept (`failed`), the server's brief had no lines (`empty`),
* or none was kept yet (`uncached`). Lines all added earlier in the session are `nothing`. The
* log keeps `empty` and `uncached` as they are; takeHookStats sends them only to a server that
* reads them.
*/
function startOutcomeOf(dataDir, brief, lines, now) {
	if (lines > 0) return "cached";
	if (brief !== void 0 && brief.lines.length > 0) return "nothing";
	const failedAt = briefFailedAt(dataDir, now);
	if (failedAt !== void 0 && (brief === void 0 || failedAt >= brief.at)) return "failed";
	return brief === void 0 ? "uncached" : "empty";
}
/**
* Counts one run of a recall hook in the machine's log (hook-stats.ts): its time from the hook
* process's start, and the lines and characters it added. Recall is checked again here: it may
* have been turned off while the hook waited on the network.
*/
function countRun(context, hook, outcome, lines, text) {
	if (!recallOn(context.dataDir)) return;
	const clock = context.clock ?? (() => performance.now());
	recordHookRun(context.dataDir, {
		hook,
		outcome,
		ms: wholeOf(clock() - (context.startedAt ?? 0)),
		lines,
		chars: text === void 0 ? 0 : Array.from(text).length
	});
}
/**
* Recalls for a prompt within PROMPT_DEADLINE_MS of the process's start, with the lines a late
* recall carried from the prompt before. Before it returns, it leaves its word on `turn` for the
* prompt's background hook: the late recall to run, if any, and whether recall's sign-in needs
* renewing. A prompt with no turn ID gets no late recall. Never throws.
*/
async function promptRecall(prompt, context) {
	const { dataDir, env, now } = context;
	const { turn } = prompt;
	const signedInSince = context.signedInSince ?? watchSignIn(dataDir);
	const key = turn === void 0 ? void 0 : newLateToken();
	let token;
	let refresh = false;
	releaseLate(dataDir, prompt.session);
	const checks = eraseChecks(dataDir);
	let asked;
	const carried = takeCarry(dataDir, prompt.session, now);
	marked(context.trace, "carried");
	const result = await recallWith(prompt, {
		dataDir,
		env,
		home: context.home,
		now,
		clock: context.clock ?? (() => performance.now()),
		startedAt: context.startedAt ?? 0,
		deadlineMs: context.deadlineMs ?? 0,
		carried,
		skip: isSmallTalk,
		signedInSince,
		onLate: () => {
			if (key === void 0) return false;
			token = claimLate(dataDir, prompt.session, key);
			if (signedInSince()) token = void 0;
			return token !== void 0;
		},
		onErased: checks.onErased,
		overtaken: (as) => {
			asked = as;
			return checks.overtaken(as);
		},
		...key === void 0 ? {} : { requestKey: key },
		hookStats: () => takeHookStats(dataDir, host().client, PLUGIN_VERSION),
		...turn !== void 0 ? { startRefresh: () => {
			refresh = true;
		} } : context.startRefresh === void 0 ? {} : { startRefresh: context.startRefresh },
		...context.fetch === void 0 ? {} : { fetch: context.fetch },
		...context.store === void 0 ? {} : { store: context.store },
		...context.origin === void 0 ? {} : { origin: context.origin },
		...context.trace === void 0 ? {} : { trace: context.trace }
	});
	if (result.outcome !== "off") {
		countRun(context, "prompt", result.outcome, result.lines, result.block);
		marked(context.trace, "counted");
	}
	if (turn !== void 0 && result.outcome !== "off") {
		try {
			noteTurn(dataDir, prompt.session, turn, {
				token,
				refresh
			});
		} catch {}
		marked(context.trace, "noted");
	}
	if (result.block !== void 0 && checks.overtaken(asked)) return {
		block: void 0,
		outcome: result.outcome,
		lines: 0
	};
	return result;
}
/** Stops the session's late recall: with its token gone it keeps nothing. */
function releaseLate(dataDir, session) {
	discardCached(dataDir, [LATE_DIR], session);
}
/** Clears what a session kept when it ends: its added lines, carried lines and late recall. */
function endSession(dataDir, session) {
	dropLate(dataDir, session);
	dropCarry(dataDir, session);
	dropCache(dataDir, session);
}

// src/run.ts
/** Counts a hook error where capture's counts are kept. Never throws. */
function countError(env) {
	try {
		const dataDir = dataDirOf(env);
		if (dataDir !== void 0) count(dataDir, "hook_errors");
	} catch {}
}
/** Captures `input`. Never throws: a failure is counted and the turn is lost. */
function capture(input, env, at) {
	try {
		return handle(input, {
			env,
			...at
		});
	} catch {
		countError(env);
		return;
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
* one read (Host.remotes), so git can't hold a prompt past its bound: remotes not read in time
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
/**
* Claude Code's answer adding `text` as context to `event` and showing the person `line`, or
* nothing to print.
*/
function added(event, text, line) {
	if (text === void 0 && line === void 0) return void 0;
	return JSON.stringify({
		...text === void 0 ? {} : { hookSpecificOutput: {
			hookEventName: event,
			additionalContext: text
		} },
		...line === void 0 ? {} : { systemMessage: line }
	});
}
/** The notice to print with a prompt that was just kept. Never throws: recall's answer goes out. */
function noticeWith(dataDir, env) {
	if (env.CLAUDE_CODE_ENTRYPOINT !== "cli") return void 0;
	try {
		return claimNotice(dataDir) ?? claimDroppedDaily(dataDir);
	} catch {
		countError(env);
		return;
	}
}
/** The line about setup for a person starting a session in the terminal. Never throws. */
function setupLineFor(dataDir, env, offered) {
	const root = env.CLAUDE_PLUGIN_ROOT;
	if (!offered || env.CLAUDE_CODE_ENTRYPOINT !== "cli" || root === void 0) return void 0;
	try {
		return setupLine(dataDir, root);
	} catch {
		countError(env);
		return;
	}
}
const NOTHING = { out: void 0 };
/** Runs every part of the hook on `stdin`. Never throws. */
async function answerHook(stdin, env, options = {}) {
	const home = options.home ?? homedir();
	const now = options.now ?? Date.now();
	const at = {
		home,
		now
	};
	try {
		const input = parsed(stdin);
		marked(options.trace, "parsed");
		if (input === void 0) return NOTHING;
		tidyTyped(input.raw, env);
		if (otherAgentRan(input.raw, env)) {
			capture({ kind: "other-agent" }, env, at);
			return NOTHING;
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
			if (dataDir === void 0) return NOTHING;
			if (recallInput.kind === "forget-tool") {
				forgotten(dataDir);
				return NOTHING;
			}
			noteBegun(dataDir, recallInput, env, options.now ?? processStart(), signInKept(dataDir));
			const restore = await readRemotesAhead(dataDir, recallInput.cwd, SESSION_REMOTES_MS);
			try {
				const said = sessionStart(recallInput, context(dataDir));
				const line = recallInput.source === "startup" ? setupLineFor(dataDir, env, options.setupOffered ?? setupOffered()) : void 0;
				const out = added("SessionStart", said, line?.line);
				return line === void 0 ? { out } : {
					out,
					done: line.done
				};
			} finally {
				restore();
			}
		}
		const hook = hookInputOf(input.raw);
		if (hook === void 0) return NOTHING;
		if (hook.kind !== "prompt") {
			capture(hook, env, at);
			if (dataDir !== void 0 && hook.kind === "session-end") endSession(dataDir, hook.session);
			return NOTHING;
		}
		const signedInSince = dataDir === void 0 ? void 0 : watchSignIn(dataDir);
		const clock = options.clock ?? (() => performance.now());
		const left = 240 - (clock() - (options.startedAt ?? 0));
		const restore = await readRemotesAhead(dataDir, hook.cwd, left);
		try {
			const handled = capture(hook, env, at);
			marked(options.trace, "spooled");
			if (dataDir === void 0 || hook.subagent) return NOTHING;
			const result = await promptRecall({
				session: hook.session,
				turn: hook.turn,
				cwd: hook.cwd,
				text: hook.text
			}, {
				...context(dataDir),
				...signedInSince === void 0 ? {} : { signedInSince }
			});
			const notice = handled === "kept" ? noticeWith(dataDir, env) : void 0;
			const out = added("UserPromptSubmit", result.block, notice?.line);
			return notice === void 0 ? { out } : {
				out,
				done: notice.done
			};
		} finally {
			restore();
		}
	} catch {
		countError(env);
		return NOTHING;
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
	const { out, done } = await answerHook(stdin, process.env);
	if (out === void 0) process.exit(0);
	process.stdout.write(`${out}\n`, (error) => {
		try {
			done?.(error === void 0 || error === null);
		} finally {
			process.exit(0);
		}
	});
}

// src/hook.ts
main();

export {  };
//# sourceMappingURL=hook.mjs.map