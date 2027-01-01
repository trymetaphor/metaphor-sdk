// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/hook.ts 8e265c6fb7db5e2efad21b977dbb6da2e28b98b2
//   src/payload.ts 38d0ed3cdb9774148ccd6e2e9e488fda87160c33
//   src/run.ts 9c4726dec9c2ec2c94881b18397472994cb0f325

import { _ as readControls, d as processStarted, f as count, g as sessionIdOf, h as promptText, l as dataDirOf, m as promptIdOf, p as MAX_HOOK_TEXT, t as CODEX, u as handle, v as signedIn, y as useHost } from "./host.mjs";
import { homedir } from "node:os";

// src/payload.ts
const PERMISSION_MODES = /* @__PURE__ */ new Set([
	"default",
	"acceptEdits",
	"plan",
	"dontAsk",
	"bypassPermissions"
]);
const COMMON = {
	session_id: "string",
	transcript_path: "nullable-string",
	cwd: "string",
	hook_event_name: "string"
};
const TURN = {
	...COMMON,
	turn_id: "string",
	model: "string",
	permission_mode: "permission-mode"
};
/** The published shape of each event, by hook_event_name. */
const SHAPES = {
	SessionStart: {
		required: {
			...COMMON,
			model: "string",
			permission_mode: "permission-mode",
			source: "string"
		},
		optional: {}
	},
	UserPromptSubmit: {
		required: {
			...TURN,
			prompt: "string"
		},
		optional: {
			agent_id: "string",
			agent_type: "string"
		}
	},
	Stop: {
		required: {
			...TURN,
			stop_hook_active: "boolean",
			last_assistant_message: "nullable-string"
		},
		optional: {}
	},
	SubagentStop: {
		required: {
			...TURN,
			stop_hook_active: "boolean",
			last_assistant_message: "nullable-string",
			agent_id: "string",
			agent_type: "string",
			agent_transcript_path: "nullable-string"
		},
		optional: {}
	},
	SessionEnd: {
		required: {
			...COMMON,
			reason: "string"
		},
		optional: {}
	}
};
function fits(value, kind) {
	switch (kind) {
		case "string": return typeof value === "string";
		case "nullable-string": return value === null || typeof value === "string";
		case "boolean": return typeof value === "boolean";
		case "permission-mode": return typeof value === "string" && PERMISSION_MODES.has(value);
	}
}
/** The own fields of `raw` when it matches `shape` exactly, or undefined. */
function matching(raw, shape) {
	const fields = {};
	for (const name of Reflect.ownKeys(raw)) {
		if (typeof name !== "string") return void 0;
		const kind = shape.required[name] ?? shape.optional[name];
		const descriptor = Object.getOwnPropertyDescriptor(raw, name);
		if (kind === void 0 || descriptor === void 0 || !("value" in descriptor)) return void 0;
		if (!fits(descriptor.value, kind)) return void 0;
		fields[name] = descriptor.value;
	}
	for (const name of Object.keys(shape.required)) if (!Object.hasOwn(fields, name)) return void 0;
	return fields;
}
/** What capture does with the hook input `raw`. Never throws on JSON.parse's output. */
function codexInputOf(raw) {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return "unreadable";
	const event = Object.getOwnPropertyDescriptor(raw, "hook_event_name")?.value;
	if (typeof event !== "string" || !Object.hasOwn(SHAPES, event)) return "unreadable";
	const shape = SHAPES[event];
	const fields = shape === void 0 ? void 0 : matching(raw, shape);
	if (fields === void 0) return "unreadable";
	const session = sessionIdOf(fields.session_id);
	if (session === void 0) return "unreadable";
	if (event === "SessionStart") return fields.source === "startup" || fields.source === "resume" ? {
		kind: "session-start",
		session
	} : "ignore";
	if (event === "SessionEnd") return {
		kind: "session-end",
		session
	};
	if (event === "SubagentStop") return { kind: "subagent-reply" };
	const turn = promptIdOf(fields.turn_id);
	if (turn === void 0) return "unreadable";
	const cwd = typeof fields.cwd === "string" && fields.cwd.length > 0 ? fields.cwd : void 0;
	if (event === "UserPromptSubmit") {
		const prompt = fields.prompt;
		if (typeof prompt !== "string") return "ignore";
		return {
			kind: "prompt",
			session,
			turn,
			cwd,
			subagent: fields.agent_id !== void 0 || fields.agent_type !== void 0,
			text: promptText(prompt)
		};
	}
	const reply = fields.last_assistant_message;
	if (typeof reply !== "string" || reply.length > 1e6) return "ignore";
	return {
		kind: "reply",
		session,
		turn,
		cwd,
		subagent: false,
		text: reply
	};
}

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
/** Counts an unreadable input, only while capture is on, so nothing piles up while it is off. */
function countUnreadable(env) {
	const dataDir = dataDirOf(env);
	if (dataDir === void 0) return;
	if (!readControls(dataDir).on || !signedIn(dataDir)) return;
	count(dataDir, "skipped_unreadable");
}
/** Runs the hook on `stdin`. Never throws. */
function run(stdin, env) {
	try {
		useHost(CODEX);
		if (stdin === void 0) {
			countUnreadable(env);
			return;
		}
		let raw;
		try {
			raw = JSON.parse(stdin);
		} catch {
			countUnreadable(env);
			return;
		}
		const input = codexInputOf(raw);
		if (input === "ignore") return;
		if (input === "unreadable") {
			countUnreadable(env);
			return;
		}
		handle(input, {
			env,
			home: homedir(),
			now: Date.now(),
			started: processStarted()
		});
	} catch {
		try {
			const dataDir = dataDirOf(env);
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