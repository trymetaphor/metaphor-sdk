// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/loopback.ts 0d56050313db8bb21038c0cef09e953b3b4efae5
//   src/oauth.ts 8fa56558b5e0967cdc30807e502963a007ecf933
//   src/sender.ts 672fa85d4001c6035f53c307a8e09a99e6dba1e1
//   src/token-store.ts a6ff30312fea3f9d6fe5c858ead267401d0951d7

import { E as deleteSpool, O as spooled, _ as host, a as httpSender, c as fieldOf, d as safeUrl, g as CLAUDE_CODE, i as flush, k as writeAtomic, l as form, m as readConfig, p as SIGNED_IN_FILE, r as turnOff, s as CaptureError, u as request, x as pruneLedgers } from "./capture.mjs";
import { closeSync, constants, existsSync, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { createServer } from "node:http";

// src/loopback.ts
const CALLBACK_PATH = "/callback";
const LOOPBACK_PEERS = /* @__PURE__ */ new Set(["127.0.0.1", "::ffff:127.0.0.1"]);
function page(response, status, text) {
	response.writeHead(status, {
		"content-type": "text/plain; charset=utf-8",
		"cache-control": "no-store",
		"x-content-type-options": "nosniff",
		"referrer-policy": "no-referrer"
	});
	response.end(text);
}
/**
* Listens for the redirect. `accept` reads a callback's query: a code ends the wait, undefined
* refuses it and waits on, a throw ends the wait with that error.
*/
function listenLoopback(options) {
	return new Promise((resolveListener, rejectListener) => {
		let settle;
		const code = new Promise((resolve, reject) => {
			settle = {
				resolve,
				reject
			};
		});
		code.catch(() => {});
		let done = false;
		let timer;
		let host = "";
		const server = createServer((request, response) => {
			if (done) return page(response, 410, "This sign-in is finished. You can close this tab.");
			if (!LOOPBACK_PEERS.has(request.socket.remoteAddress ?? "")) return page(response, 403, "Refused.");
			if (request.method !== "GET" || request.headers.host !== host) return page(response, 400, "Refused.");
			const target = request.url ?? "";
			if (target !== "/callback" && !target.startsWith(`${"/callback"}?`)) return page(response, 404, "Not found.");
			let url;
			try {
				url = new URL(target, `http://${host}`);
			} catch {
				return page(response, 400, "Refused.");
			}
			if (url.pathname !== "/callback") return page(response, 404, "Not found.");
			let found;
			try {
				found = options.accept({ query: url.searchParams });
			} catch (error) {
				page(response, 400, "Sign-in did not finish. Go back to the terminal.");
				finish(response);
				settle?.reject(error instanceof CaptureError ? error : new CaptureError("callback"));
				return;
			}
			if (found === void 0) return page(response, 400, "Refused.");
			page(response, 200, "Signed in to Metaphor capture. You can close this tab.");
			finish(response);
			settle?.resolve(found);
		});
		/** Stops listening. Open connections close once `last`, the final answer, is sent. */
		function finish(last) {
			done = true;
			if (timer !== void 0) clearTimeout(timer);
			server.close();
			if (last === void 0 || last.writableFinished) server.closeAllConnections();
			else last.once("finish", () => server.closeAllConnections());
		}
		server.on("error", () => {
			if (host === "") rejectListener(new CaptureError("listen-failed"));
		});
		server.listen({
			host: "127.0.0.1",
			port: 0,
			exclusive: true
		}, () => {
			const address = server.address();
			if (address === null || typeof address === "string") {
				server.close();
				rejectListener(new CaptureError("listen-failed"));
				return;
			}
			const { port } = address;
			host = `127.0.0.1:${port}`;
			timer = setTimeout(() => {
				finish();
				settle?.reject(new CaptureError("sign-in-timed-out"));
			}, options.timeoutMs);
			timer.unref();
			resolveListener({
				redirectUri: `http://${host}${CALLBACK_PATH}`,
				code,
				close: () => {
					if (!done) {
						finish();
						settle?.reject(new CaptureError("sign-in-closed"));
					}
				}
			});
		});
	});
}
/**
* The platform's own opener and its arguments, the address given as one argument and never
* through a shell. Windows' `start` is a shell built-in, so rundll32 opens it there instead.
*/
function openerFor(platform, url) {
	switch (platform) {
		case "darwin": return {
			file: "/usr/bin/open",
			args: [url.href]
		};
		case "win32": return {
			file: "rundll32.exe",
			args: ["url.dll,FileProtocolHandler", url.href]
		};
		case "linux":
		case "freebsd":
		case "openbsd": return {
			file: "xdg-open",
			args: [url.href]
		};
		default: return;
	}
}
/** Opens `url` with the platform's opener. Only https is ever opened. */
const openBrowser = async (url) => {
	if (url.protocol !== "https:" && url.hostname !== "127.0.0.1") throw new CaptureError("unsafe-url");
	const opener = openerFor(process.platform, url);
	if (opener === void 0) return;
	await new Promise((resolve) => {
		const child = spawn(opener.file, opener.args, {
			shell: false,
			detached: true,
			stdio: "ignore"
		});
		child.on("error", () => resolve());
		child.on("spawn", () => {
			child.unref();
			resolve();
		});
	});
};

// src/oauth.ts
/** Where production's MCP host serves, as apps/mcp/wrangler.jsonc sets MCP_ORIGIN. */
const PRODUCTION_ORIGIN = "https://mcp.metaphorlabs.io";
/** The scopes the plugin asks for, and the one it must get. */
const CAPTURE_SCOPE = "capture";
const REQUESTED_SCOPE = `${CAPTURE_SCOPE} offline_access`;
/**
* Recall's sign-in, for a plugin that recalls before a prompt: `memory` to call the MCP host's
* tools, offline_access for a refresh token. It is its own grant, never added to capture's, so
* turning either off leaves the other as the person set it (token-store.ts, Slot).
*/
const RECALL_SCOPE = "memory";
const RECALL_REQUESTED_SCOPE = `${RECALL_SCOPE} offline_access`;
/** The scope each sign-in must be granted. A request for anything else is refused. */
const REQUIRED = {
	[REQUESTED_SCOPE]: CAPTURE_SCOPE,
	[RECALL_REQUESTED_SCOPE]: RECALL_SCOPE
};
/** Whether a granted scope, absent meaning the one asked for (RFC 6749, 5.1), holds `required`. */
function holds(granted, required) {
	return granted === void 0 || granted.split(" ").includes(required);
}
/** Where the OAuth server's metadata is, under the MCP host (RFC 8414, issuer `<origin>/auth`). */
const METADATA_PATH = "/.well-known/oauth-authorization-server/auth";
/** The resource every token is issued for (packages/auth MCP_PATH). */
const RESOURCE_PATH = "/mcp";
/** How long the person has to say yes in the browser. */
const SIGN_IN_TIMEOUT_MS = 3e5;
/** An access token's life when the server doesn't say. The server's is an hour. */
const DEFAULT_ACCESS_LIFETIME_S = 3600;
/** The longest access token life taken from an answer. A longer one is cut to this. */
const MAX_ACCESS_LIFETIME_S = 86400;
/** Callback fields that must appear at most once. */
const CALLBACK_SINGLES = [
	"state",
	"iss",
	"code",
	"error"
];
/** A PKCE verifier and its S256 challenge (RFC 7636). */
function pkcePair() {
	const verifier = randomBytes(32).toString("base64url");
	return {
		verifier,
		challenge: createHash("sha256").update(verifier).digest("base64url")
	};
}
/** A fresh, single-use state. */
function newState() {
	return randomBytes(32).toString("base64url");
}
/** Whether two secrets are equal, in time that doesn't depend on where they differ. */
function sameSecret(a, b) {
	const left = Buffer.from(a, "utf8");
	const right = Buffer.from(b, "utf8");
	return left.byteLength === right.byteLength && timingSafeEqual(left, right);
}
/** `origin` as the MCP host's origin: https, or http to this machine, and nothing past it. */
function originOf(text) {
	const url = safeUrl(text);
	if (url === void 0 || url.pathname !== "/" || url.search !== "") throw new CaptureError("bad-origin");
	return url;
}
/** Reads the server's metadata, holding each endpoint that gets a token to the MCP host. */
async function discover(fetchFn, origin) {
	const answer = await request(fetchFn, new URL(METADATA_PATH, origin), { method: "GET" });
	if (answer.status !== 200) throw new CaptureError("metadata-unavailable");
	const read = (name) => fieldOf(answer.json, name);
	const sameHost = (name) => {
		const url = safeUrl(read(name));
		return url !== void 0 && url.origin === origin.origin ? url : void 0;
	};
	const issuer = read("issuer");
	const authorizationEndpoint = safeUrl(read("authorization_endpoint"));
	const tokenEndpoint = sameHost("token_endpoint");
	const registrationEndpoint = sameHost("registration_endpoint");
	const revocation = read("revocation_endpoint");
	const revocationEndpoint = revocation === void 0 ? void 0 : sameHost("revocation_endpoint");
	const methods = read("code_challenge_methods_supported");
	if (typeof issuer !== "string" || issuer !== `${origin.origin}/auth` || authorizationEndpoint === void 0 || tokenEndpoint === void 0 || registrationEndpoint === void 0 || revocation !== void 0 && revocationEndpoint === void 0 || !(Array.isArray(methods) && methods.includes("S256"))) throw new CaptureError("metadata-invalid");
	return {
		issuer,
		authorizationEndpoint,
		tokenEndpoint,
		registrationEndpoint,
		revocationEndpoint,
		issParameter: read("authorization_response_iss_parameter_supported") === true
	};
}
/** Registers a public client for `redirectUri` and returns its client ID. */
async function register(fetchFn, metadata, redirectUri, scope = REQUESTED_SCOPE, clientName = host().oauthClientName) {
	const answer = await request(fetchFn, metadata.registrationEndpoint, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			client_name: clientName,
			application_type: "native",
			redirect_uris: [redirectUri],
			token_endpoint_auth_method: "none",
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
			scope
		})
	});
	const clientId = fieldOf(answer.json, "client_id");
	if (answer.status !== 201 && answer.status !== 200) throw new CaptureError("register-refused");
	if (typeof clientId !== "string" || clientId.length === 0 || clientId.length > 512) throw new CaptureError("register-invalid");
	return clientId;
}
/** The authorize URL the browser opens. */
function authorizeUrl(metadata, fields) {
	const url = new URL(metadata.authorizationEndpoint);
	url.search = new URLSearchParams({
		response_type: "code",
		client_id: fields.clientId,
		redirect_uri: fields.redirectUri,
		scope: fields.scope ?? "capture offline_access",
		state: fields.state,
		code_challenge: fields.challenge,
		code_challenge_method: "S256",
		resource: fields.resource
	}).toString();
	return url;
}
/**
* The code in a callback, once its state is the one sent and its `iss` the server's. Throws on
* an error the server sent back. Returns undefined for a callback that is not the answer, which
* the listener refuses and keeps waiting past.
*/
function codeOf(query, expected) {
	if (CALLBACK_SINGLES.some((name) => query.getAll(name).length > 1)) return void 0;
	const state = query.get("state");
	if (state === null || !sameSecret(state, expected.state)) return void 0;
	const iss = query.get("iss");
	if (iss !== null ? iss !== expected.issuer : expected.issRequired) throw new CaptureError("issuer-mismatch");
	if (query.get("error") !== null) throw new CaptureError("consent-refused");
	const code = query.get("code");
	if (code === null || code.length === 0 || code.length > 2048) throw new CaptureError("no-code");
	return code;
}
function tokensOf(json) {
	const access = fieldOf(json, "access_token");
	const refresh = fieldOf(json, "refresh_token");
	const type = fieldOf(json, "token_type");
	const expires = fieldOf(json, "expires_in");
	const scope = fieldOf(json, "scope");
	if (typeof access !== "string" || access.length === 0) return void 0;
	if (typeof type !== "string" || type.toLowerCase() !== "bearer") return void 0;
	if (refresh !== void 0 && (typeof refresh !== "string" || refresh.length === 0)) return;
	const granted = scope === void 0 ? void 0 : typeof scope === "string" ? scope : null;
	if (granted === null) return void 0;
	const lifetime = expires === void 0 ? DEFAULT_ACCESS_LIFETIME_S : typeof expires === "number" && Number.isSafeInteger(expires) && expires > 0 ? expires : void 0;
	if (lifetime === void 0) return void 0;
	return {
		accessToken: access,
		refreshToken: refresh,
		expiresInS: Math.min(lifetime, MAX_ACCESS_LIFETIME_S),
		scope: granted
	};
}
/** Swaps the code for tokens and returns the grant to keep. */
async function exchange(fetchFn, origin, metadata, fields) {
	const required = fields.required ?? "capture";
	const resource = new URL(RESOURCE_PATH, origin).href;
	const answer = await request(fetchFn, metadata.tokenEndpoint, {
		method: "POST",
		...form({
			grant_type: "authorization_code",
			code: fields.code,
			code_verifier: fields.verifier,
			redirect_uri: fields.redirectUri,
			client_id: fields.clientId,
			resource
		})
	});
	if (answer.status !== 200) throw new CaptureError("exchange-refused");
	const tokens = tokensOf(answer.json);
	if (tokens === void 0 || tokens.refreshToken === void 0) throw new CaptureError("exchange-invalid");
	if (!holds(tokens.scope, required)) throw new CaptureError(`${required}-not-granted`);
	return {
		origin: origin.origin,
		clientId: fields.clientId,
		tokenEndpoint: metadata.tokenEndpoint.href,
		revocationEndpoint: metadata.revocationEndpoint?.href,
		refreshToken: tokens.refreshToken,
		accessToken: tokens.accessToken,
		accessExpiresAt: fields.now + tokens.expiresInS * 1e3,
		grantedAt: fields.now
	};
}
/**
* Swaps the refresh token for new tokens. The server rotates refresh tokens, so the new one
* replaces the old, which no longer works: the caller must keep the result before using it.
* A grant that comes back without `required`, capture's unless named, is signed out.
*/
async function refresh(fetchFn, grant, now, required = CAPTURE_SCOPE) {
	const endpoint = safeUrl(grant.tokenEndpoint);
	if (endpoint === void 0 || endpoint.origin !== grant.origin) return { kind: "signed-out" };
	let answer;
	try {
		answer = await request(fetchFn, endpoint, {
			method: "POST",
			...form({
				grant_type: "refresh_token",
				refresh_token: grant.refreshToken,
				client_id: grant.clientId,
				resource: new URL(RESOURCE_PATH, grant.origin).href
			})
		});
	} catch {
		return { kind: "retry" };
	}
	if (answer.status === 429 || answer.status >= 500) return { kind: "retry" };
	if (answer.status !== 200) return { kind: "signed-out" };
	const tokens = tokensOf(answer.json);
	if (tokens === void 0) return { kind: "retry" };
	if (!holds(tokens.scope, required)) return { kind: "signed-out" };
	return {
		kind: "refreshed",
		grant: {
			...grant,
			accessToken: tokens.accessToken,
			refreshToken: tokens.refreshToken ?? grant.refreshToken,
			accessExpiresAt: now + tokens.expiresInS * 1e3
		}
	};
}
/** Revokes the grant's refresh token, and so its access tokens (RFC 7009). Best effort. */
async function revoke(fetchFn, grant) {
	const endpoint = grant.revocationEndpoint === void 0 ? void 0 : safeUrl(grant.revocationEndpoint);
	if (endpoint === void 0 || endpoint.origin !== grant.origin) return false;
	try {
		return (await request(fetchFn, endpoint, {
			method: "POST",
			...form({
				token: grant.refreshToken,
				token_type_hint: "refresh_token",
				client_id: grant.clientId
			})
		})).status === 200;
	} catch {
		return false;
	}
}
/**
* Signs the person in for capture through their browser and returns the grant. Throws a
* CaptureError when they say no, the time runs out or the server refuses.
*/
async function signIn(options = {}) {
	const scope = options.scope ?? "capture offline_access";
	const required = Object.hasOwn(REQUIRED, scope) ? REQUIRED[scope] : void 0;
	if (required === void 0) throw new CaptureError("bad-scope");
	const fetchFn = options.fetch ?? fetch;
	const now = options.now ?? Date.now;
	const origin = originOf(options.origin ?? "https://mcp.metaphorlabs.io");
	const metadata = await discover(fetchFn, origin);
	const state = newState();
	const { verifier, challenge } = pkcePair();
	const listener = await (options.listen ?? listenLoopback)({
		timeoutMs: options.timeoutMs ?? 3e5,
		accept: (callback) => codeOf(callback.query, {
			state,
			issuer: metadata.issuer,
			issRequired: metadata.issParameter
		})
	});
	try {
		const clientId = await register(fetchFn, metadata, listener.redirectUri, scope, options.clientName ?? host().oauthClientName);
		const url = authorizeUrl(metadata, {
			clientId,
			redirectUri: listener.redirectUri,
			state,
			challenge,
			resource: new URL(RESOURCE_PATH, origin).href,
			scope
		});
		options.onUrl?.(url.href);
		await (options.open ?? openBrowser)(url);
		return await exchange(fetchFn, origin, metadata, {
			clientId,
			code: await listener.code,
			verifier,
			redirectUri: listener.redirectUri,
			now: now(),
			required
		});
	} finally {
		listener.close();
	}
}

// src/token-store.ts
/** Every grant ends this long after the person said yes, however often it is refreshed (D6). */
const MAX_GRANT_AGE_MS = 7776e6;
/** The file the grant falls back to, in the plugin's data directory. */
const GRANT_FILE = "grant.json";
/** Present once the person has been warned that the grant is kept in a file. */
const WARNED_FILE = "grant-file-warned";
const RECALL_GRANT_FILE = "recall-grant.json";
const RECALL_SIGNED_IN_FILE = "recall-signed-in";
const SLOTS = {
	capture: {
		grantFile: GRANT_FILE,
		signedInFile: SIGNED_IN_FILE,
		warnedFile: WARNED_FILE,
		account: () => host().keychainAccount,
		label: "Metaphor capture",
		warning: () => fileWarningOf(host().command)
	},
	recall: {
		grantFile: RECALL_GRANT_FILE,
		signedInFile: RECALL_SIGNED_IN_FILE,
		warnedFile: "recall-grant-file-warned",
		account: () => `${host().keychainAccount}-recall`,
		label: "Metaphor recall",
		warning: () => fileWarningOf(host().command, "recall")
	}
};
/**
* The keychain item's service, and Claude Code's account. Each agent keeps its grant under its
* own account (host.ts), a fixed name made of letters and `-`, safe to put in a command.
*/
const KEYCHAIN_SERVICE = "io.metaphorlabs.capture";
const KEYCHAIN_ACCOUNT = CLAUDE_CODE.keychainAccount;
/** How long one keychain command may take. A locked keychain that prompts is a failure. */
const KEYCHAIN_TIMEOUT_MS = 1e4;
const runFile = (file, args, stdin) => new Promise((resolve) => {
	const child = execFile(file, [...args], {
		timeout: KEYCHAIN_TIMEOUT_MS,
		encoding: "utf8",
		maxBuffer: 1048576,
		shell: false
	}, (error, stdout, stderr) => {
		resolve({
			code: error === null ? 0 : typeof error.code === "number" ? error.code : NaN,
			stdout: typeof stdout === "string" ? stdout : "",
			stderr: typeof stderr === "string" ? stderr : ""
		});
	});
	child.stdin?.on("error", () => {});
	child.stdin?.end(stdin ?? "");
});
const MISSING = { status: "missing" };
const UNREADABLE = { status: "unreadable" };
/**
* The grant is kept somewhere that couldn't be read just now. It may still be valid, so it is
* neither used nor deleted. Carries no part of the grant.
*/
var GrantUnreadableError = class extends Error {
	constructor() {
		super("The capture sign-in couldn't be read from where it is kept.");
		this.name = "GrantUnreadableError";
	}
};
const HEX = /^[0-9a-f]*$/;
/** `security`'s exit code for errSecItemNotFound: the only answer that means no item. */
const SECURITY_ITEM_NOT_FOUND = 44;
/** Whether reading back gave exactly `record`. */
function isRecord(kept, record) {
	return kept.status === "kept" && kept.record === record;
}
/** The macOS login keychain, through /usr/bin/security. */
function macKeychain(run = runFile, security = "/usr/bin/security", account = host().keychainAccount) {
	const read = async () => {
		const found = await run(security, [
			"find-generic-password",
			"-s",
			KEYCHAIN_SERVICE,
			"-a",
			account,
			"-w"
		]);
		if (found.code === SECURITY_ITEM_NOT_FOUND) return MISSING;
		if (found.code !== 0) return UNREADABLE;
		const hex = found.stdout.trim();
		if (hex.length === 0 || hex.length % 2 !== 0 || !HEX.test(hex)) return {
			status: "kept",
			record: ""
		};
		return {
			status: "kept",
			record: Buffer.from(hex, "hex").toString("utf8")
		};
	};
	return {
		kind: "keychain",
		read,
		async write(record) {
			const hex = Buffer.from(record, "utf8").toString("hex");
			await run(security, ["-i"], `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${account} -w ${hex}\n`);
			return isRecord(await read(), record);
		},
		async remove() {
			await run(security, [
				"delete-generic-password",
				"-s",
				KEYCHAIN_SERVICE,
				"-a",
				account
			]);
		}
	};
}
/** The Secret Service on Linux, through secret-tool, which reads the secret from stdin. */
function secretService(run, secretTool, account = host().keychainAccount, label = "Metaphor capture") {
	const attributes = [
		"service",
		KEYCHAIN_SERVICE,
		"account",
		account
	];
	const read = async () => {
		const found = await run(secretTool, ["lookup", ...attributes]);
		if (found.code === 0 && found.stdout.length > 0) return {
			status: "kept",
			record: found.stdout
		};
		if (found.code === 1 && found.stdout.length === 0 && (found.stderr ?? "").trim() === "") return MISSING;
		return UNREADABLE;
	};
	return {
		kind: "secret-service",
		read,
		async write(record) {
			await run(secretTool, [
				"store",
				`--label=${label}`,
				...attributes
			], record);
			return isRecord(await read(), record);
		},
		async remove() {
			await run(secretTool, ["clear", ...attributes]);
		}
	};
}
/** `grant.json`, or the slot's own file, in the data directory: 0600, written whole. */
function grantFile(dataDir, name = GRANT_FILE) {
	const path = join(dataDir, name);
	return {
		kind: "file",
		async read() {
			try {
				if (!lstatSync(path).isFile()) return MISSING;
				return {
					status: "kept",
					record: readFileSync(path, "utf8")
				};
			} catch (error) {
				return (error instanceof Error ? Reflect.get(error, "code") : void 0) === "ENOENT" ? MISSING : UNREADABLE;
			}
		},
		async write(record) {
			mkdirSync(dataDir, {
				recursive: true,
				mode: 448
			});
			writeAtomic(path, record);
			return true;
		},
		async remove() {
			rmSync(path, { force: true });
		}
	};
}
/** The first `name` on PATH that is a file, or undefined. */
function onPath(name, path) {
	for (const dir of (path ?? "").split(delimiter)) {
		if (dir.length === 0) continue;
		const candidate = join(dir, name);
		if (existsSync(candidate)) return candidate;
	}
}
/** The OS keychain for this platform, or undefined when there is none to use. */
function systemBackend(platform = process.platform, env = process.env, run = runFile, account = host().keychainAccount, label = "Metaphor capture") {
	if (platform === "darwin") return macKeychain(run, void 0, account);
	if (platform === "linux") {
		const tool = onPath("secret-tool", env.PATH);
		return tool === void 0 ? void 0 : secretService(run, tool, account, label);
	}
}
/** What the person is told, once, when the grant is kept in a file. */
function fileWarningOf(command, what = "capture") {
	const kept = `This machine has no system keychain, so the Metaphor ${what} sign-in is kept in a file only your user can read, in the plugin's data directory.`;
	return what === "recall" ? `${kept} Turning recall off deletes it.` : `${kept} Run ${command} off to delete it.`;
}
/** Claude Code's file warning. */
const FILE_WARNING = fileWarningOf("/metaphor:capture");
/** Parses a stored record, or undefined when it is not a whole grant. */
function grantOf(text) {
	let raw;
	try {
		raw = JSON.parse(text);
	} catch {
		return;
	}
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return void 0;
	const read = (name) => Object.hasOwn(raw, name) ? Reflect.get(raw, name) : void 0;
	const text_ = (name) => {
		const value = read(name);
		return typeof value === "string" && value.length > 0 ? value : void 0;
	};
	const number = (name) => {
		const value = read(name);
		return typeof value === "number" && Number.isFinite(value) ? value : void 0;
	};
	const origin = text_("origin");
	const clientId = text_("clientId");
	const tokenEndpoint = text_("tokenEndpoint");
	const refreshToken = text_("refreshToken");
	const accessToken = text_("accessToken");
	const accessExpiresAt = number("accessExpiresAt");
	const grantedAt = number("grantedAt");
	const revocation = read("revocationEndpoint");
	if (origin === void 0 || clientId === void 0 || tokenEndpoint === void 0 || refreshToken === void 0 || accessToken === void 0 || accessExpiresAt === void 0 || grantedAt === void 0 || !(revocation === void 0 || typeof revocation === "string")) return;
	return {
		origin,
		clientId,
		tokenEndpoint,
		revocationEndpoint: revocation,
		refreshToken,
		accessToken,
		accessExpiresAt,
		grantedAt
	};
}
/** The keychain didn't keep the grant. It is not put in a file instead: see GrantStore. */
var GrantNotKeptError = class extends Error {
	constructor() {
		super("The system keychain didn't keep the capture sign-in.");
		this.name = "GrantNotKeptError";
	}
};
/**
* Keeps the grant in the OS keychain when the machine has one, and in the file only when it
* has none. With a keychain the file is never read: anyone who can write the data directory
* could plant a grant there, and the grant decides whose account the turns go to.
*/
var GrantStore = class {
	#dataDir;
	#system;
	#file;
	#warn;
	#slot;
	constructor(dataDir, options = {}) {
		this.#dataDir = dataDir;
		this.#slot = SLOTS[options.slot ?? "capture"];
		this.#system = "system" in options ? options.system : systemBackend(process.platform, process.env, runFile, this.#slot.account(), this.#slot.label);
		this.#file = grantFile(dataDir, this.#slot.grantFile);
		this.#warn = options.warn ?? (() => {});
	}
	/** The one place grants are kept on this machine. */
	get #place() {
		return this.#system ?? this.#file;
	}
	/** Where a grant is kept on this machine. */
	get kind() {
		return this.#place.kind;
	}
	/**
	* The grant kept, or undefined when there surely is none or it is past its 90 days. Throws
	* GrantUnreadableError when it can't be read just now, such as from a locked keychain: the
	* person may well be signed in, so nothing is deleted.
	*/
	async read(now) {
		const kept = await this.#place.read();
		switch (kept.status) {
			case "unreadable": throw new GrantUnreadableError();
			case "missing": return;
		}
		const grant = grantOf(kept.record);
		if (grant === void 0 || now - grant.grantedAt > 7776e6) {
			await this.remove();
			return;
		}
		return grant;
	}
	/**
	* Every grant in the keychain and the file, even one the keychain makes the file ignore, so
	* turning off can revoke them all. Expired or malformed ones are skipped.
	*/
	async readAll(now) {
		const grants = [];
		let unreadable = false;
		for (const place of [this.#system, this.#file]) {
			const kept = place === void 0 ? MISSING : await place.read();
			if (kept.status === "unreadable") unreadable = true;
			if (kept.status !== "kept") continue;
			const grant = grantOf(kept.record);
			if (grant !== void 0 && now - grant.grantedAt <= 7776e6) grants.push(grant);
		}
		return {
			grants,
			unreadable
		};
	}
	/**
	* Keeps `grant`, replacing any earlier one, and returns where it went. Throws
	* GrantNotKeptError when the keychain didn't keep it: it is never put in the file instead.
	*/
	async write(grant) {
		const record = JSON.stringify(grant);
		mkdirSync(this.#dataDir, {
			recursive: true,
			mode: 448
		});
		if (!await this.#place.write(record)) throw new GrantNotKeptError();
		if (this.#system !== void 0) await this.#file.remove();
		else this.#warnOnce();
		writeAtomic(join(this.#dataDir, this.#slot.signedInFile), "");
		return this.#place.kind;
	}
	/** Deletes the grant from every place it could be. */
	async remove() {
		await this.#system?.remove();
		await this.#file.remove();
		rmSync(join(this.#dataDir, this.#slot.signedInFile), { force: true });
	}
	#warnOnce() {
		const marker = join(this.#dataDir, this.#slot.warnedFile);
		if (existsSync(marker)) return;
		writeAtomic(marker, "");
		this.#warn(this.#slot.warning());
	}
};

// src/sender.ts
const LOCK_FILE = "send.lock";
const STATE_FILE = "send-state.json";
/** Present once the server answered capture-off: the person's setting or the owner's off. */
const SERVER_OFF_FILE = "server-off";
/** The longest one sender runs. Turns left over go with the next. */
const MAX_RUN_MS = 12e4;
/** A lock not touched for this long was left by a sender that died. */
const LOCK_STALE_MS = 18e4;
/** The most requests to /capture in one run. A full spool takes 50 batches. */
const MAX_REQUESTS_PER_RUN = 60;
/** The shortest wait before a retry, and the longest backoff. */
const BASE_BACKOFF_MS = 2e3;
const MAX_BACKOFF_MS = 9e5;
/** Refresh an access token this long before it ends. */
const EXPIRY_MARGIN_MS = 6e4;
/**
* The wait before retry number `failures` (1 for the first): exponential from BASE_BACKOFF_MS,
* capped at MAX_BACKOFF_MS, with full jitter so many machines don't retry in step.
*/
function backoffMs(failures, random = Math.random) {
	const exponent = Math.min(Math.max(failures - 1, 0), 30);
	const ceiling = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** exponent);
	return Math.max(BASE_BACKOFF_MS, Math.floor(random() * ceiling));
}
/** The wait after a failed send: Retry-After when the server gave one, else the backoff. */
function retryWait(failures, retryAfterMs, random = Math.random) {
	if (retryAfterMs === void 0) return backoffMs(failures, random);
	return Math.max(retryAfterMs, BASE_BACKOFF_MS);
}
const FRESH = {
	failures: 0,
	notBefore: 0
};
function readState(dataDir) {
	let raw;
	try {
		raw = JSON.parse(readFileSync(join(dataDir, STATE_FILE), "utf8"));
	} catch {
		return FRESH;
	}
	if (typeof raw !== "object" || raw === null) return FRESH;
	const failures = Reflect.get(raw, "failures");
	const notBefore = Reflect.get(raw, "notBefore");
	if (typeof failures !== "number" || !Number.isSafeInteger(failures) || failures < 0) return FRESH;
	if (typeof notBefore !== "number" || !Number.isFinite(notBefore)) return FRESH;
	return {
		failures,
		notBefore
	};
}
function writeState(dataDir, state) {
	writeAtomic(join(dataDir, STATE_FILE), JSON.stringify(state));
}
/** Reads the lock file at `path`, or undefined when there is none (or it is a link). */
function readLock(path) {
	let fd;
	try {
		fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
	} catch {
		return;
	}
	try {
		const stats = fstatSync(fd);
		return {
			text: stats.isFile() ? readFileSync(fd, "utf8") : "",
			ino: stats.ino,
			touched: stats.mtimeMs
		};
	} finally {
		closeSync(fd);
	}
}
/**
* Makes a file at `path` holding `text`, or returns false when one is there already. The text
* is written to a file of this sender's own first and then linked into place, so no one ever
* reads the lock half written.
*/
function makeWith(path, text, id) {
	const own = `${path}.${id}`;
	try {
		writeFileSync(own, text, {
			mode: 384,
			flag: "wx"
		});
		linkSync(own, path);
		return true;
	} catch {
		return false;
	} finally {
		rmSync(own, { force: true });
	}
}
/** Whether process `pid` is running. EPERM means it runs as someone else. */
function running(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error instanceof Error && Reflect.get(error, "code") === "EPERM";
	}
}
/** Whether the process that wrote `file` has exited. Text it did not write never says so. */
function died(file) {
	let pid;
	try {
		const raw = JSON.parse(file.text);
		pid = typeof raw === "object" && raw !== null ? Reflect.get(raw, "pid") : void 0;
	} catch {
		return false;
	}
	return Number.isSafeInteger(pid) && typeof pid === "number" && pid > 0 && !running(pid);
}
/**
* Whether `lock` was left by a dead sender: untouched for too long, or its process gone. Age
* alone is enough, since an exited sender's pid may be running another process by now.
*/
function stale(lock, now) {
	return now - lock.touched > 18e4 || died(lock);
}
/**
* A takeover guard older than this was left by a sender that died while holding it, which
* takes a crash in the few microseconds the guard is held. One whose process is gone goes at
* once.
*/
const GUARD_STALE_MS = 1e4;
/**
* Removes the stale lock `seen` from `path`, one sender at a time: under a guard file made
* like the lock, it moves the lock aside only if it is still the same file, and puts back a
* lock that changed in the meantime. Returns false when another sender is taking it over.
*/
function removeStale(path, seen, id, record) {
	const guard = `${path}.takeover`;
	const left = readLock(guard);
	if (left !== void 0 && (Date.now() - left.touched > GUARD_STALE_MS || died(left))) drop(guard);
	if (!makeWith(guard, record, `${id}.guard`)) return false;
	const aside = `${path}.${id}.aside`;
	try {
		const current = readLock(path);
		if (current === void 0) return true;
		if (current.ino !== seen.ino || current.text !== seen.text) return false;
		renameSync(path, aside);
		if (readLock(aside)?.ino === seen.ino) return true;
		try {
			linkSync(aside, path);
		} catch {}
		return false;
	} catch {
		return false;
	} finally {
		drop(aside);
		removeOwn(guard, record);
	}
}
/** A claim's file name: its base, a dot and its number. Temporary files end in an id instead. */
const CLAIM_NAME = /^(.+)\.(\d{1,9})$/;
/** Claims made longer ago than this are pruned: far past every rule that keeps one live. */
const CLAIM_KEPT_MS = 864e5;
/** The names in `dir`, or none when it can't be read. */
function namesIn(dir) {
	try {
		return readdirSync(dir);
	} catch {
		return [];
	}
}
/** How far behind the clock a claim's stamp may land, as when its maker stalls in between. */
const STAMP_SLACK_MS = 1e4;
/** The highest number a claim takes, so its name still matches CLAIM_NAME. */
const LAST_CLAIM = 999999999;
/** The claims to `base` among `names`, each by the name it has, which is the one read. */
function claimsTo(names, base) {
	const found = [];
	for (const name of names) {
		const match = CLAIM_NAME.exec(name);
		if (match?.[1] === base) found.push({
			name,
			number: Number(match[2])
		});
	}
	return found;
}
/** Removes `path` if it can: a file another left is no reason to stop. */
function drop(path) {
	try {
		rmSync(path, { force: true });
	} catch {}
}
/**
* Removes claims under `prefix` touched over CLAIM_KEPT_MS from `now`, either way. Every rule
* that keeps a claim live ends far sooner, so only dead claims go. A claim spent tokens leave
* behind goes too, so the claims never pile up.
*/
function pruneClaims(dir, prefix, now) {
	for (const name of namesIn(dir)) {
		if (!name.startsWith(prefix) || !CLAIM_NAME.test(name)) continue;
		const path = join(dir, name);
		const file = readLock(path);
		if (file !== void 0 && Math.abs(now - file.touched) > CLAIM_KEPT_MS) drop(path);
	}
}
/** Removes the claim at `path` while it still holds `record`, the one its maker wrote. */
function removeOwn(path, record) {
	if (readLock(path)?.text === record) rmSync(path, { force: true });
}
/**
* Makes a claim to `base` in `dir`, holding `record` and touched at `now`, unless a live claim
* to it is there; `dead` says which claims are not live. A claimant that finds another live
* claim once its own is made withdraws: that happens only when one claimant judged another's
* claim dead while its maker still ran, and then neither goes on. Returns the claim's path.
*/
function claim(dir, base, record, id, stamp, dead) {
	const liveBeside = (mine) => {
		for (const { name } of claimsTo(namesIn(dir), base)) {
			if (name === mine) continue;
			const file = readLock(join(dir, name));
			if (file !== void 0 && !dead(file, name)) return true;
		}
		return false;
	};
	let mine = 0;
	for (const { name, number } of claimsTo(namesIn(dir), base)) {
		const file = readLock(join(dir, name));
		if (file !== void 0 && !dead(file, name)) return void 0;
		mine = Math.max(mine, number + 1);
	}
	if (mine > LAST_CLAIM) return void 0;
	const name = `${base}.${mine}`;
	const path = join(dir, name);
	if (!makeWith(path, record, id)) return void 0;
	try {
		const at = stamp();
		utimesSync(path, new Date(at), new Date(at));
		if (stamp() - at <= STAMP_SLACK_MS && !liveBeside(name)) return path;
	} catch {}
	removeOwn(path, record);
}
/** A spend claim gives way after this long, live pid or not: the pid may be another process's. */
const SPEND_STALE_MS = 36e5;
/**
* Claims the spend of refresh token `token`, or returns undefined while another sender holds the
* claim. A claim stays once the token is spent, so a sender that read the grant before the spend
* can't spend it again after the spender exits. It gives way after SPEND_STALE_MS, or as soon as
* its maker has died while the kept grant still holds the token (`kept` reads it again): a sender
* that died before its spend left the token unspent, and one that spent it but lost the answer
* left a grant the server has ended, which a second spend costs nothing more. The claim's name
* holds a hash of the token, never the token.
*/
async function claimSpend(dataDir, token, now, kept) {
	const entered = Date.now();
	const base = `refresh-${createHash("sha256").update(token).digest("hex").slice(0, 32)}`;
	pruneClaims(dataDir, "refresh-", now);
	const aged = (file) => Math.abs(now - file.touched) > SPEND_STALE_MS;
	const orphans = /* @__PURE__ */ new Set();
	for (const { name } of claimsTo(namesIn(dataDir), base)) {
		const file = readLock(join(dataDir, name));
		if (file === void 0 || aged(file)) continue;
		if (!died(file)) return void 0;
		orphans.add(name);
	}
	if (orphans.size > 0 && !await kept()) return void 0;
	const id = randomBytes(16).toString("hex");
	const record = JSON.stringify({
		id,
		pid: process.pid
	});
	const path = claim(dataDir, base, record, id, () => now + Date.now() - entered, (file, name) => aged(file) || orphans.has(name) && died(file));
	if (path === void 0) return void 0;
	return { release: () => removeOwn(path, record) };
}
/** A lock's name: one plain file name in the data directory, never a path. */
const LOCK_NAME = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,64}$/;
/**
* Takes the sender lock, or returns undefined when a live sender holds it. The lock is a file
* holding a random id and this process's pid. One not touched for LOCK_STALE_MS, or whose
* process has exited, is taken over through removeStale, by the one taker that claims it: the
* claim is to that lock file alone, named by its inode and text, which holds a random id. `name`
* takes a lock of another name in the same way, such as one another agent's plugin refreshes its
* recall grant under.
*
* The lock stays one file of that name. A sender of a release before claims sees only that
* file, and such a sender runs for as long as a session started before an update stays open.
*/
function takeLock(dataDir, now, name = LOCK_FILE) {
	if (!LOCK_NAME.test(name)) throw new Error("A lock name is one plain file name.");
	const entered = Date.now();
	const path = join(dataDir, name);
	const id = randomBytes(16).toString("hex");
	const record = JSON.stringify({
		id,
		pid: process.pid
	});
	const lock = {
		held: () => readLock(path)?.text === record,
		touch(at) {
			if (lock.held()) utimesSync(path, new Date(at), new Date(at));
		},
		release() {
			if (!lock.held()) return;
			const guard = `${path}.takeover`;
			const left = readLock(guard);
			if (left !== void 0 && died(left)) drop(guard);
			if (!makeWith(guard, record, `${id}.guard`)) return;
			try {
				if (lock.held()) rmSync(path, { force: true });
			} finally {
				removeOwn(guard, record);
			}
		}
	};
	for (let attempt = 0; attempt < 3; attempt += 1) {
		if (makeWith(path, record, id)) {
			lock.touch(now);
			return lock.held() ? lock : void 0;
		}
		const seen = readLock(path);
		if (seen === void 0) continue;
		if (!stale(seen, now)) return void 0;
		const prefix = `${name}.takeover-`;
		pruneClaims(dataDir, prefix, now);
		const claimed = claim(dataDir, `${prefix}${createHash("sha256").update(`${seen.ino}\n${seen.text}`).digest("hex").slice(0, 32)}`, record, id, () => now + Date.now() - entered, (file) => stale(file, now));
		if (claimed === void 0) return void 0;
		try {
			if (!removeStale(path, seen, id, record)) return void 0;
		} finally {
			removeOwn(claimed, record);
		}
	}
}
function paused(config, now) {
	return config.pausedUntil !== void 0 && config.pausedUntil > now;
}
/** Signed out: the controls say off, and the spool, backoff and grant are deleted. */
async function captureOff(dataDir, store) {
	turnOff(dataDir);
	rmSync(join(dataDir, STATE_FILE), { force: true });
	await store.remove();
}
/** The server said off: the controls say off and the spool and backoff go. The grant stays. */
function serverOff(dataDir) {
	turnOff(dataDir);
	rmSync(join(dataDir, STATE_FILE), { force: true });
	writeAtomic(join(dataDir, SERVER_OFF_FILE), "");
}
/** The kept grant, or `unreadable` when where it is kept can't be read just now. */
async function readGrant(store, now) {
	try {
		return await store.read(now);
	} catch (error) {
		if (error instanceof GrantUnreadableError) return "unreadable";
		throw error;
	}
}
/**
* Swaps the grant's refresh token for new tokens, under the lock. The kept grant is read again
* first, so a newer one (a sign-in since this run began) is used rather than refreshed over.
* The spend is claimed (claimSpend), so a sender that lost the lock while it stalled can't spend
* the same token; while another holds the claim this answers "retry". The server rotates refresh
* tokens, so the new grant is kept the moment it comes back, before it is used and whether or
* not this run goes on.
*/
async function renew(fetchFn, store, grant, now, origin, dataDir, onRefreshed) {
	const kept = await readGrant(store, now);
	if (kept === "unreadable") return "retry";
	if (kept === void 0 || kept.origin !== origin) return "signed-out";
	if (kept.refreshToken !== grant.refreshToken && kept.accessExpiresAt > now + EXPIRY_MARGIN_MS) return {
		grant: kept,
		fresh: false
	};
	const spend = await claimSpend(dataDir, kept.refreshToken, now, async () => {
		const again = await readGrant(store, now);
		return again !== "unreadable" && again?.refreshToken === kept.refreshToken;
	});
	if (spend === void 0) return "retry";
	const result = await refresh(fetchFn, kept, now);
	if (result.kind === "retry" || result.kind === "refreshed" && result.grant.refreshToken === kept.refreshToken) spend.release();
	switch (result.kind) {
		case "refreshed":
			onRefreshed?.(result.grant);
			try {
				await store.write(result.grant);
			} catch (error) {
				if (!(error instanceof GrantNotKeptError)) throw error;
			}
			return {
				grant: result.grant,
				fresh: true
			};
		case "signed-out": return "signed-out";
		case "retry": return "retry";
	}
}
/** Sends what is spooled, as one run. A server's answer never makes it throw. */
async function runSender(options) {
	const { dataDir, store } = options;
	const now = options.now ?? Date.now;
	const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
	const random = options.random ?? Math.random;
	const log = options.log ?? (() => {});
	const fetchFn = options.fetch ?? fetch;
	const origin = originOf(options.origin ?? "https://mcp.metaphorlabs.io").origin;
	pruneLedgers(dataDir, now());
	if (!readConfig(dataDir).on) {
		deleteSpool(dataDir);
		return "off";
	}
	const lock = takeLock(dataDir, now());
	if (lock === void 0) return "locked";
	const started = now();
	try {
		const kept = await readGrant(store, now());
		if (kept === "unreadable") {
			const failures = readState(dataDir).failures + 1;
			writeState(dataDir, {
				failures,
				notBefore: now() + backoffMs(failures, random)
			});
			log("sender.grant_unreadable", { failures });
			return "unreadable";
		}
		let grant = kept;
		if (grant === void 0 || grant.origin !== origin) {
			await captureOff(dataDir, store);
			return "signed-out";
		}
		let fresh = false;
		let refreshedFor401 = false;
		const backOff = (failures, event) => {
			writeState(dataDir, {
				failures,
				notBefore: now() + backoffMs(failures, random)
			});
			log(event, { failures });
		};
		let sent = 0;
		let requests = 0;
		for (;;) {
			if (now() - started > 12e4) return "out-of-time";
			if (!lock.held()) return "locked";
			lock.touch(now());
			const config = readConfig(dataDir);
			if (!config.on) {
				deleteSpool(dataDir);
				return "off";
			}
			if (paused(config, now())) return "paused";
			const state = readState(dataDir);
			if (state.notBefore > now()) {
				const wait = state.notBefore - now();
				if (now() - started + wait > 12e4) return "waiting";
				await sleep(wait);
				continue;
			}
			if (spooled(dataDir).length === 0) return "sent";
			if (requests >= 60) {
				log("sender.capped", {
					sent,
					requests
				});
				return "capped";
			}
			if (grant.accessExpiresAt - EXPIRY_MARGIN_MS <= now()) {
				const renewed = await renew(fetchFn, store, grant, now(), origin, dataDir);
				if (renewed === "signed-out") {
					await captureOff(dataDir, store);
					log("sender.signed_out", { sent });
					return "signed-out";
				}
				if (renewed === "retry") {
					backOff(state.failures + 1, "sender.refresh_retry");
					continue;
				}
				grant = renewed.grant;
				fresh = renewed.fresh;
			}
			const http = httpSender({
				origin,
				accessToken: grant.accessToken,
				fetch: fetchFn,
				now
			});
			let last;
			switch (await flush(dataDir, { async send(body) {
				requests += 1;
				last = await http.send(body);
				return last;
			} })) {
				case "empty": return "sent";
				case "answered":
				case "refused":
					sent += 1;
					if (state.failures > 0 || state.notBefore > 0) writeState(dataDir, FRESH);
					refreshedFor401 = false;
					fresh = false;
					continue;
				case "capture-off":
					serverOff(dataDir);
					log("sender.capture_off", { sent });
					return "capture-off";
				case "unauthorized": {
					if (fresh) {
						await captureOff(dataDir, store);
						log("sender.signed_out", { sent });
						return "signed-out";
					}
					if (refreshedFor401) {
						backOff(state.failures + 1, "sender.unauthorized");
						return "unauthorized";
					}
					refreshedFor401 = true;
					if (!lock.held()) return "locked";
					const renewed = await renew(fetchFn, store, grant, now(), origin, dataDir);
					if (renewed === "signed-out") {
						await captureOff(dataDir, store);
						log("sender.signed_out", { sent });
						return "signed-out";
					}
					if (renewed === "retry") {
						backOff(state.failures + 1, "sender.unauthorized");
						return "unauthorized";
					}
					grant = renewed.grant;
					fresh = renewed.fresh;
					continue;
				}
				case "stop":
					backOff(state.failures + 1, "sender.stopped");
					return "stopped";
				case "retry": {
					const failures = state.failures + 1;
					const answer = last;
					const wait = retryWait(failures, answer?.kind === "retry" ? answer.retryAfterMs : void 0, random);
					writeState(dataDir, {
						failures,
						notBefore: now() + wait
					});
					log("sender.retry", {
						failures,
						waitMs: wait
					});
					continue;
				}
			}
		}
	} finally {
		lock.release();
	}
}

export { renew as a, GrantNotKeptError as c, PRODUCTION_ORIGIN as d, REQUESTED_SCOPE as f, signIn as h, readState as i, GrantStore as l, revoke as m, STATE_FILE as n, runSender as o, originOf as p, readGrant as r, takeLock as s, SERVER_OFF_FILE as t, GrantUnreadableError as u };
//# sourceMappingURL=sender.mjs.map