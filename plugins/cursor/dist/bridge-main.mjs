// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/bridge-main.ts cd7b095a6d8d8a5320701809b18bea9f4e982c88
//   src/bridge.ts 361ccbad0593d867cf0c8dac99413ae160fa4923

import { Q as GrantStore, St as useHost, ct as CaptureError, dt as markedBy, et as PRODUCTION_ORIGIN, i as cursorStart, lt as request, m as signedOutText, n as CURSOR, pt as mayUseTools, r as cursorSetup, s as REFUSED_ENV, st as startSend, u as toolsToken, ut as PLUGIN_VERSION, w as MCP_PROTOCOL_VERSION } from "./host.mjs";
import { t as cursorDataDir } from "./data-dir.mjs";
import { fileURLToPath } from "node:url";

// src/bridge.ts
/** The longest message taken: what Metaphor's server takes (apps/mcp-core, MAX_MCP_BODY). */
const MAX_MESSAGE_BYTES = 655360;
/** The longest line read. One over MAX_MESSAGE_BYTES is read for its ID, to refuse it by. */
const MAX_LINE_BYTES = 8388608;
/** How long an answer may take. A memory given up on may still be kept, then saved again. */
const ANSWER_MS = 6e4;
/**
* Never `metaphor-<agent>/`, which the server takes for the plugin's own recall: it then gives each
* memory as one line. What the agent asks for comes as any other agent's does.
*/
const TOOLS_AGENT = `cursor-metaphor-tools/${PLUGIN_VERSION}`;
/** How often a refused token is renewed. A server that refuses each new one gets no more. */
const REFUSED_MS = 6e4;
/** The messages passed on. Any other is answered here, so a new one is a choice. */
const PASSED = /* @__PURE__ */ new Set([
	"initialize",
	"tools/list",
	"tools/call"
]);
const VERSION = /^\d{4}-\d{2}-\d{2}$/;
const TOO_OLD = "Metaphor was set up after this Cursor started. Quit Cursor and open it again to use it.";
/** Where Cursor's start can't be found, only what started after the computer did is surely new. */
const RESTART = "Metaphor can't tell if this Cursor started before setup. Restart your computer to use it.";
/** Where nothing says when anything started, a restart wouldn't help either. */
const CANT_TELL = `Metaphor can't tell when Cursor started here. Run ${cursorSetup.command} off, then sign in from Cursor's MCP settings.`;
const UNREACHABLE = "Metaphor couldn't be reached. Try again later.";
const UNAVAILABLE = "Metaphor is not available. Try again later.";
const own = (value, name) => typeof value === "object" && value !== null && Object.hasOwn(value, name) ? Reflect.get(value, name) : void 0;
const isId = (value) => typeof value === "string" || typeof value === "number" && Number.isFinite(value);
const failure = (id, code, message) => JSON.stringify({
	jsonrpc: "2.0",
	id,
	error: {
		code,
		message
	}
});
/** JSON-RPC's codes for a message that isn't JSON, isn't a request, and names no known method. */
const NOT_JSON = -32700;
const NOT_A_REQUEST = -32600;
const NO_SUCH_METHOD = -32601;
/** The first of the codes it leaves to a server. */
const NOT_SERVED = -32e3;
var Bridge = class {
	#context;
	/** The version Cursor and the server settled on, sent with every message after it. */
	#version = MCP_PROTOCOL_VERSION;
	#asked = /* @__PURE__ */ new Map();
	/**
	* The reads of the token under way, by the token the server refused, if it did. Calls made meanwhile
	* share one, so they start one renewer.
	*/
	#reading = /* @__PURE__ */ new Map();
	/** The last token renewed for being refused, and when. */
	#refused;
	constructor(context) {
		this.#context = context;
	}
	/** Takes one line from Cursor, and writes its answer when it needs one. Never throws. */
	async take(line) {
		const answer = await this.#answer(line);
		if (answer !== void 0) this.#context.write(answer);
	}
	async #answer(line) {
		if (line.trim() === "") return void 0;
		let message;
		try {
			message = JSON.parse(line);
		} catch {
			return failure(null, NOT_JSON, "The message is not JSON");
		}
		const method = own(message, "method");
		const id = own(message, "id");
		if (own(message, "jsonrpc") !== "2.0" || typeof method !== "string") return failure(null, NOT_A_REQUEST, "The message is not a request");
		if (id === void 0) {
			if (method === "notifications/cancelled") this.#cancel(own(own(message, "params"), "requestId"));
			return;
		}
		if (!isId(id)) return failure(null, NOT_A_REQUEST, "The message is not a request");
		if (Buffer.byteLength(line) > 655360) return failure(id, NOT_A_REQUEST, "The message is too long");
		if (method === "ping") return JSON.stringify({
			jsonrpc: "2.0",
			id,
			result: {}
		});
		if (!PASSED.has(method)) return failure(id, NO_SUCH_METHOD, "Method not found");
		if (this.#asked.has(id)) return failure(id, NOT_A_REQUEST, "The ID is in use");
		const asked = new AbortController();
		this.#asked.set(id, asked);
		try {
			const params = own(message, "params");
			const answer = await this.#pass(id, method, params, asked.signal);
			return asked.signal.aborted ? void 0 : answer;
		} finally {
			this.#asked.delete(id);
		}
	}
	#cancel(id) {
		if (isId(id)) this.#asked.get(id)?.abort();
	}
	/**
	* The tools' token, or what the person has to do to get one. `refused` is one the server has just
	* refused: another is asked for then.
	*/
	async #token(refused) {
		const { dataDir, store, startedFrom } = this.#context;
		const may = () => mayUseTools(dataDir, process.env);
		const notUsed = () => {
			if (may() || store.notedFor() === void 0 || markedBy(dataDir) !== "setup") return signedOutText();
			if (startedFrom === void 0) return CANT_TELL;
			return startedFrom === "cursor" ? TOO_OLD : RESTART;
		};
		try {
			if (!may()) return { said: notUsed() };
			let reading = this.#reading.get(refused);
			if (reading === void 0) {
				reading = this.#read(refused).finally(() => this.#reading.delete(refused));
				this.#reading.set(refused, reading);
			}
			const token = await reading;
			if (token !== void 0 && may()) return { token };
			return { said: may() && !store.ended() && await store.read(this.#now()) !== void 0 && may() ? UNREACHABLE : notUsed() };
		} catch {
			return { said: "Your keychain is locked. Unlock it, then try again." };
		}
	}
	#now() {
		return (this.#context.now ?? Date.now)();
	}
	#read(refused) {
		const { store, startRenewal, now, sleep } = this.#context;
		return toolsToken({
			store,
			startRenewal,
			refused,
			...now === void 0 ? {} : { now },
			...sleep === void 0 ? {} : { sleep }
		});
	}
	async #pass(id, method, params, signal) {
		let got = await this.#token();
		if ("said" in got) return told(id, method, got.said);
		let answer = await this.#ask(id, method, params, signal, got.token);
		if (answer === "refused" && this.#mayRenew(got.token)) {
			got = await this.#token(got.token);
			if ("said" in got) return told(id, method, got.said);
			if (signal.aborted) return told(id, method, UNAVAILABLE);
			answer = await this.#ask(id, method, params, signal, got.token);
		}
		return answer === "refused" ? told(id, method, UNAVAILABLE) : answer;
	}
	/** Whether `token`, just refused, may be renewed now. Calls refused together share one renewal. */
	#mayRenew(token) {
		const last = this.#refused;
		if (last?.token === token) return true;
		if (last !== void 0 && this.#now() - last.at < REFUSED_MS) return false;
		this.#refused = {
			token,
			at: this.#now()
		};
		return true;
	}
	/** The server's answer to a message sent under `token`, or that it refused the token. */
	async #ask(id, method, params, signal, token) {
		const { origin = PRODUCTION_ORIGIN, fetch: fetchFn = fetch } = this.#context;
		let status;
		let json;
		try {
			({status, json} = await request(fetchFn, new URL("/mcp", origin), {
				method: "POST",
				headers: {
					"user-agent": TOOLS_AGENT,
					authorization: `Bearer ${token}`,
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
					"mcp-protocol-version": this.#version
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id,
					method,
					...params === void 0 ? {} : { params }
				}),
				timeoutMs: ANSWER_MS,
				signal
			}));
		} catch (error) {
			return told(id, method, error instanceof CaptureError && error.code === "network" ? UNREACHABLE : UNAVAILABLE);
		}
		if (status === 401) return "refused";
		const result = own(json, "result");
		const error = own(json, "error");
		if (own(json, "jsonrpc") !== "2.0" || own(json, "id") !== id) return told(id, method, UNAVAILABLE);
		if (result === void 0 && error === void 0) return told(id, method, UNAVAILABLE);
		if (method === "initialize") this.#settle(own(result, "protocolVersion"));
		try {
			const answer = JSON.stringify({
				jsonrpc: "2.0",
				id,
				...result === void 0 ? { error } : { result }
			});
			return answer.includes(token) ? told(id, method, UNAVAILABLE) : answer;
		} catch {
			return told(id, method, UNAVAILABLE);
		}
	}
	#settle(version) {
		if (typeof version === "string" && VERSION.test(version)) this.#version = version;
	}
};
/** `text` as the answer to a message that wasn't passed on: a call's words reach the agent. */
function told(id, method, text) {
	if (method !== "tools/call") return failure(id, NOT_SERVED, text);
	return JSON.stringify({
		jsonrpc: "2.0",
		id,
		result: {
			content: [{
				type: "text",
				text
			}],
			isError: true
		}
	});
}
/** Splits what comes on stdin into lines, holding no more than one line's worth. */
var Lines = class {
	#held = [];
	#size = 0;
	#over = false;
	#take;
	constructor(take) {
		this.#take = take;
	}
	push(chunk) {
		let from = 0;
		for (let at = chunk.indexOf(10); at !== -1; at = chunk.indexOf(10, from)) {
			this.#hold(chunk.subarray(from, at));
			this.#end();
			from = at + 1;
		}
		this.#hold(chunk.subarray(from));
	}
	#hold(part) {
		this.#size += part.byteLength;
		if (this.#over) return;
		this.#held.push(part);
		this.#over = this.#size > MAX_LINE_BYTES;
	}
	#end() {
		const line = Buffer.concat(this.#held).toString("utf8");
		this.#held = [];
		this.#size = 0;
		this.#over = false;
		this.#take(line);
	}
};

// src/bridge-main.ts
/** The renewer, built beside this file. */
const RENEWER_ENTRY = "tools-refresh-main.mjs";
const PARENT_CHECK_MS = 2e3;
function main() {
	const parent = process.ppid;
	const dataDir = cursorDataDir(process.env);
	if (!cursorSetup.offered() || dataDir === void 0) return;
	if (parent === 1) return;
	const started = cursorStart();
	useHost({
		...CURSOR,
		onlyStartedSince: () => started?.at
	});
	const entry = fileURLToPath(new URL(`./${RENEWER_ENTRY}`, import.meta.url));
	const bridge = new Bridge({
		dataDir,
		startedFrom: started?.from,
		store: new GrantStore(dataDir, { slot: "tools" }),
		startRenewal: (refused) => startSend(dataDir, {
			entry,
			...refused === void 0 ? {} : { set: { [REFUSED_ENV]: String(refused) } }
		}),
		write: (line) => {
			process.stdout.write(`${line}\n`);
		}
	});
	const lines = new Lines((line) => {
		if (process.ppid !== parent) process.exit(0);
		bridge.take(line);
	});
	const end = () => process.exit(0);
	setInterval(() => {
		if (process.ppid !== parent) end();
	}, PARENT_CHECK_MS);
	process.stdout.on("error", end);
	process.stdin.on("error", end);
	process.stdin.on("end", end);
	process.stdin.on("close", end);
	process.stdin.on("data", (chunk) => {
		lines.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
	});
}
main();

export {  };
//# sourceMappingURL=bridge-main.mjs.map