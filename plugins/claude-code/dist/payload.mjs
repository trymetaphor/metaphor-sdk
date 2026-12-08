// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/payload.ts 68c53a3b528a75bdb2614f613703425569f700fe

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
function text(value) {
	return typeof value === "string" && value.length <= 1e6 ? value : void 0;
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
			const prompt = text(field(raw, "prompt"));
			return prompt === void 0 ? void 0 : {
				kind: "prompt",
				session,
				turn,
				cwd,
				subagent,
				text: prompt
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

export { sessionIdOf as n, hookInputOf as t };
//# sourceMappingURL=payload.mjs.map