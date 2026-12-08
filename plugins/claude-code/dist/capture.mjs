// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   ../../contract/src/capture.ts 28a8fac54b865bb21d5ee2467cc52fbe2c0d48d9
//   ../../secrets/src/index.ts 2eda7d4d617624db812188605c9f8474ec3d6132
//   src/attended.ts d0beaf7ee9f83d8cf2e81a68418a42acb6007a45
//   src/capture.ts 9a68bd02710b2032a78748f3a990316b79bca037
//   src/clean.ts 9ebd9e6da6de8bfcc67108c631a95468bcf678fc
//   src/host.ts 0825e439a7dc60936088c8feabe4a7ec4967be16
//   src/http.ts 5dffdb8d57c2ac23a97f8926a3933c82999b8758
//   src/keys.ts 9f6155b932fac707f104997be110543c78005cd7
//   src/ledger.ts 676284cdc11759d1fc5846fc39cc858a6c924d09
//   src/policy.ts 7eeb3798191fcbb35f4d6327de9fea6f6f2e7a0a
//   src/send.ts 5648478f1554548e33829fbf7ae14b0a0a02798c
//   src/spool.ts f0049a25d6432c2f9d88a15c5b8c81cbf2ec8678
//   src/version.ts fdc2387e1fe4eed1f283b2f3a13e438e53be636e

import { chmodSync, closeSync, constants, existsSync, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, unlinkSync, writeSync } from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { execFile, execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

// ../../secrets/src/index.ts
/** What a credential is replaced with. */
const SECRET_MARK = "[secret]";
const KNOWN = /\b(?:sk_(?:live|test)_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g;
const GENERIC = /\b(?=[A-Za-z0-9_-]{24,}\b)(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*[A-Z])[A-Za-z0-9_-]+\b/g;
const RUN = /[A-Za-z0-9_-]{24,}/g;
const mixed = (run) => /\d/.test(run) && /[a-z]/.test(run) && /[A-Z]/.test(run);
/**
* Replaces every credential the engine's rules match in `text` with SECRET_MARK. Known shapes
* go first. This is what the engine runs on every event; its behaviour must not change here.
*/
function redact(text) {
	return text.replace(KNOWN, SECRET_MARK).replace(RUN, (run) => mixed(run) ? run.replace(GENERIC, SECRET_MARK) : run);
}
const PEM = /-----BEGIN[ A-Z0-9]{0,40}PRIVATE KEY(?: BLOCK)?-----[^-]*(?:-(?!----(?:BEGIN|END))[^-]*)*(?:-----END[ A-Z0-9]{0,40}PRIVATE KEY(?: BLOCK)?-----)?/g;
const JWT = /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g;
const URL_PASSWORD = /(?<![A-Za-z0-9+.-])([A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s:/@]*:)[^\s/?]+@/g;
const AUTH_SCHEME = /(?<![A-Za-z0-9_])(Bearer|Basic)([ \t]+)([A-Za-z0-9._~+/=-]{16,})/gi;
const ASSIGNMENT = /(?<![A-Za-z0-9_.-])(-{0,2})(["']?)([A-Za-z_][A-Za-z0-9_.-]*)\2([ \t]*)([=:])([ \t]*)(?:"([^"\n]*)"|'([^'\n]*)'|([^\s"'`;]+))/g;
const SECRET_NAME = /(?:^|_)(?:SECRET|TOKEN|PASSWORD|PASSWD|PASSPHRASE|PASS|PWD|CREDENTIALS?|AUTHORIZATION|DSN|(?:API|ACCESS|PRIVATE|AUTH|SIGNING|ENCRYPTION|MASTER|SECRET|CLIENT|ACCOUNT|SERVICE|APP|LICENSE)_?KEY)(?:_(?:BASE|VALUE))?$/;
const REFERENCE = /^(?:\$[A-Z_][A-Z0-9_]*|\$\{[A-Za-z_]\w*(?::?[-=?+][^{}\n]*)?\}|\$\([^()\n]*\)|\$?\{\{(?:[^{}\n]*\}\})?|<[^<>\n]*>|%\(\w+\)s|%\w+%)$/;
const NOT_SECRET = /^(?:(.)\1*|true|false|null|nil|none|undefined|yes|no|on|off|\d{1,9}|string|number|boolean|str|int|bytes|bool|float|any|unknown|object|[|>][-+0-9]{0,2})$/i;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.]*$/;
const PATH = /^[A-Za-z_$][\w$]*(?:\.[\w$]+)+$/;
const TOKEN_LIKE = /^[A-Za-z0-9+/=_.~-]{8,}$/;
const CALL = /^[A-Za-z_$][\w$.]*\(/;
const QUERY = /([?&#])([A-Za-z][A-Za-z0-9_.-]*)=([^&#\s"'`<>()[\]{}]+)/g;
const QUERY_NAME = /^(?:KEY|SIG|CODE)$|(?:^|_)SIGNATURE$/;
const DEFAULT = /\$\{([A-Za-z_]\w*)(:?[-=+])([^{}\n]+)\}/g;
const BLOCK_SCALAR = /^([ \t]*)(?:-[ \t]+)?(["']?)([A-Za-z_][A-Za-z0-9_.-]*)\2[ \t]*:[ \t]*[|>][-+0-9]{0,2}[ \t]*\n((?:\1[ \t]+[^\n]*(?:\n|$))+)/gm;
const PROVIDER = /(?<![A-Za-z0-9_-])(?:A(?:SIA|BIA|CCA)[0-9A-Z]{16}(?![A-Za-z0-9])|gh[ousr]_[A-Za-z0-9]{36,}|rk_(?:live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9+/=]{24,}|xoxe\.xox[bp]-[A-Za-z0-9-]{10,}|xox[ce]-[A-Za-z0-9-]{10,}|xapp-[A-Za-z0-9-]{10,}|https:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9/]{20,}|AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9_-])|GOCSPX-[A-Za-z0-9_-]{20,}|ya29\.[A-Za-z0-9_-]{20,}|v1\.0-[a-f0-9]{24}-[a-f0-9]{146}|cf(?:ut|at|oat|ast|k)_[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{36,}|glpat-[A-Za-z0-9_-]{20,}|hf_[A-Za-z0-9]{30,}|pypi-[A-Za-z0-9_-]{50,}|mtph_[A-Za-z0-9_-]{16,})/g;
/** A name in upper snake case: apiKey, api-key and api.key all become API_KEY. */
const snake = (name) => name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[.-]/g, "_").toUpperCase();
const OPENER = {
	")": "(",
	"]": "[",
	"}": "{"
};
/**
* `value` without the commas and closing brackets after it, which are code around it. A
* bracket the value opened itself, as in {abc123}, belongs to the value and stays.
*/
function trimClosers(value) {
	const open = {
		"(": 0,
		"[": 0,
		"{": 0
	};
	const shut = {
		"(": 0,
		"[": 0,
		"{": 0
	};
	for (const char of value) {
		if (char in open) open[char] = (open[char] ?? 0) + 1;
		const opener = OPENER[char];
		if (opener !== void 0) shut[opener] = (shut[opener] ?? 0) + 1;
	}
	let end = value.length;
	while (end > 0) {
		const char = value.charAt(end - 1);
		const opener = OPENER[char];
		if (opener === void 0 && char !== ",") break;
		if (opener !== void 0) {
			if ((shut[opener] ?? 0) <= (open[opener] ?? 0)) break;
			shut[opener] = (shut[opener] ?? 0) - 1;
		}
		end--;
	}
	return [value.slice(0, end), value.slice(end)];
}
/** Whether `char` is a space or a tab. */
const blank = (char) => char === " " || char === "	";
/**
* Whether the assignment at `offset` is configuration rather than code: it starts a line (in
* .env, YAML or compose, also after `export ` or a YAML list's `- `), follows a `;`, `?` or `&`
* (a connection string or a URL query), or is a --flag. Each call reads back only over the
* blanks and the one word before the assignment, which no other assignment reads, so the scan
* stays linear.
*/
function configuration(text, offset, dashes) {
	if (dashes !== "") return true;
	const previous = text.charAt(offset - 1);
	if (previous === ";" || previous === "?" || previous === "&") return true;
	let i = offset - 1;
	while (i >= 0 && blank(text.charAt(i))) i--;
	if (i < offset - 1 && text.charAt(i) === "-") i--;
	else if (i < offset - 1 && i >= 5 && text.slice(i - 5, i + 1) === "export") i -= 6;
	else return i < 0 || text.charAt(i) === "\n";
	while (i >= 0 && blank(text.charAt(i))) i--;
	return i < 0 || text.charAt(i) === "\n";
}
/**
* Whether more follows `end` on its line, after a blank, so the value is the first word of a
* phrase. A closing bracket, comma or comment after it ends the value instead, as in
* { password: hunter2pass }.
*/
function phrase(text, end) {
	let i = end;
	while (i < text.length && blank(text.charAt(i))) i++;
	const next = text.charAt(i);
	return i > end && next !== "" && !"\r\n#,;)]}".includes(next);
}
/** Whether a value is left as written: empty, already masked, a reference or no secret. */
const keep = (value) => value === "" || value === "[secret]" || REFERENCE.test(value) || NOT_SECRET.test(value);
/** An identifier with no mix of letters and digits, which a generated secret would have. */
const plainIdentifier = (value) => IDENTIFIER.test(value) && !(/\d/.test(value) && /[A-Za-z]/.test(value));
/**
* One ASSIGNMENT match, with its value masked if the name names a secret.
*
* The same `password=password` is a literal in a .env file and a variable in a Python call.
* The two are told apart by where the assignment sits. In configuration (`configuration`), and
* for NAME=value with an upper-case name, which is how environment variables are set, every
* bare literal is masked: POSTGRES_PASSWORD: example hides "example". In code, a bare value
* that is a plain identifier or an expression is left, and only a token is masked, so
* f(password=password, token=DEFAULT_TOKEN) stays as written. A quoted value is a literal
* anywhere and is masked, with one exception: words with spaces between them, in code or under
* a camelCase key, are prose such as "forgotPassword": "Forgot your password?", which i18n
* files and UI code hold far more often than passphrases. In configuration and under an
* environment name, DB_PASSWORD="correct horse battery staple" is masked. The cost is a
* password that looks like a plain identifier, assigned bare in code, such as
* login(password=hunter), and a passphrase under a camelCase key in code, which pass.
*/
function assignment(match, dashes, quote, name, before, sep, after, double, single, bare, offset, text) {
	if (!SECRET_NAME.test(snake(name))) return match;
	const head = `${dashes}${quote}${name}${quote}${before}${sep}${after}`;
	const config = sep === "=" && before === "" && after === "" && /[A-Z]/.test(name) && name === name.toUpperCase() || configuration(text, offset, dashes);
	const quoted = double ?? single;
	if (quoted !== void 0) {
		const prose = /\s/.test(quoted) && (!config || /[a-z][A-Z]/.test(name));
		if (keep(quoted) || prose) return match;
		const mark = double !== void 0 ? "\"" : "'";
		return `${head}${mark}${SECRET_MARK}${mark}`;
	}
	if (bare === void 0 || bare.startsWith("[secret]")) return match;
	const [value, closers] = trimClosers(bare);
	if (keep(value) || CALL.test(value) || PATH.test(value)) return match;
	if (sep === ":" && phrase(text, offset + match.length)) return match;
	if (config) {
		if (closers !== "" && plainIdentifier(value)) return match;
	} else if (!TOKEN_LIKE.test(value) || plainIdentifier(value)) return match;
	return `${head}${SECRET_MARK}${closers}`;
}
/** One QUERY match, with its value masked if the parameter's name names a secret. */
function query(match, lead, name, value) {
	const upper = snake(name);
	if (!SECRET_NAME.test(upper) && !QUERY_NAME.test(upper)) return match;
	return REFERENCE.test(value) ? match : `${lead}${name}=${SECRET_MARK}`;
}
/** One DEFAULT match, with its literal masked if the variable names a secret. */
function fallback(match, name, op, value) {
	if (!SECRET_NAME.test(snake(name)) || value === "[secret]" || REFERENCE.test(value)) return match;
	return `$\{${name}${op}${SECRET_MARK}}`;
}
/** One BLOCK_SCALAR match, with its body replaced by one mark if the key names a secret. */
function blockScalar(match, _indent, _quote, name, body) {
	if (!SECRET_NAME.test(snake(name))) return match;
	const indent = /^[ \t]*/.exec(body)?.[0] ?? "";
	const end = body.endsWith("\n") ? "\n" : "";
	return `${match.slice(0, match.length - body.length)}${indent}${SECRET_MARK}${end}`;
}
/** The developer shapes alone, without the engine's rules. */
function developerShapes(text) {
	return text.replace(PEM, SECRET_MARK).replace(JWT, SECRET_MARK).replace(URL_PASSWORD, `$1${SECRET_MARK}@`).replace(QUERY, query).replace(DEFAULT, fallback).replace(BLOCK_SCALAR, blockScalar).replace(AUTH_SCHEME, (match, scheme, gap, credentials) => /\d/.test(credentials) && /[A-Za-z]/.test(credentials) ? `${scheme}${gap}${SECRET_MARK}` : match).replace(ASSIGNMENT, assignment).replace(PROVIDER, SECRET_MARK);
}
/**
* Replaces every credential in `text` with SECRET_MARK, by the engine's rules and the
* developer shapes. Run it on text that leaves a developer's machine. Running it twice gives
* the same text as running it once.
*/
function redactDeveloper(text) {
	return redact(developerShapes(text));
}
/**
* Above this share of definite secrets a text is mostly secret: what is left is a frame
* around credentials, such as a pasted .env file or key, with too little of the person's own
* words to be worth keeping. The capture plugin drops such a turn rather than send it.
* Dropping every turn with any match would lose too much ordinary code talk to false
* positives, so a turn at or below this is sent masked.
*/
const MOSTLY_SECRET = .5;
/**
* A turn shorter than this is never mostly secret. In a short turn one key or one long name is
* most of the text, so the share says little, and masking already hides the key.
*/
const MOSTLY_SECRET_MIN_LENGTH = 200;
/**
* The share of `text`'s characters that are definite secrets, from 0 to 1: what the developer
* shapes and the engine's known prefixes match. The engine's generic rule is left out. It
* matches any long run mixing digits and both cases, so a name such as
* handleOAuth2CallbackForGitHubProvider would count.
*/
function maskedShare(text) {
	if (text.length === 0) return 0;
	const masked = developerShapes(text).replace(KNOWN, SECRET_MARK);
	const marks = (value) => value.split(SECRET_MARK).length - 1;
	const added = marks(masked) - marks(text);
	const kept = masked.length - added * 8;
	return Math.min(1, Math.max(0, (text.length - kept) / text.length));
}
/** Whether the capture plugin should drop `text` rather than send it masked. */
function mostlySecret(text) {
	return text.length >= 200 && maskedShare(text) > .5;
}

// src/clean.ts
/** The longest text the server keeps for one turn, in characters (code points). */
const MAX_TURN_TEXT = 32e3;
/** Blocks removed whole, with what they hold, from prompts and replies alike. */
const INJECTED = /* @__PURE__ */ new Set([
	"system-reminder",
	"system_reminder",
	"system-note",
	"local-command-stdout",
	"local-command-stderr",
	"local-command-caveat",
	"user-prompt-submit-hook",
	"task-notification",
	"bash-input",
	"bash-stdout",
	"bash-stderr",
	"cross-session-message",
	"teammate-message",
	"agent-message",
	"non-user-message",
	"coordinator-task",
	"channel",
	"webhook-payload",
	"skill-watcher-idle-wake",
	"persisted-output",
	"truncated-output",
	"interrupted-output",
	"repl-output",
	"new-diagnostics",
	"ide_selection",
	"ide_opened_file",
	"mcp-resource",
	"mcp-server-note",
	"guidance-loaded"
]);
/** Claude Code's wrapper around a slash command, read for the typed line and then removed. */
const COMMAND_TAGS = /* @__PURE__ */ new Set([
	"command-name",
	"command-message",
	"command-args"
]);
/** Tags a person types at the start of a prompt, such as pasted HTML or XML. */
const TYPED_TAGS = /* @__PURE__ */ new Set([
	"!--",
	"!doctype",
	"?xml",
	"a",
	"body",
	"button",
	"code",
	"div",
	"form",
	"h1",
	"h2",
	"h3",
	"head",
	"html",
	"img",
	"input",
	"li",
	"p",
	"pre",
	"script",
	"section",
	"span",
	"style",
	"svg",
	"table",
	"template",
	"ul"
]);
/** The longest tag name read; a longer run of name characters is not a tag. */
const MAX_TAG_NAME = 64;
/**
* Reads tags at increasing positions of one text. The search for each tag's `>` is shared, so
* reading every tag of a text is linear in its length.
*/
var TagReader = class {
	text;
	/** Where the last `>` search ended: -2 before the first, -1 when there is none left. */
	gt = -2;
	constructor(text) {
		this.text = text;
	}
	/** The tag starting at `at`, which holds `<`, or undefined when none starts there. */
	at(at) {
		const text = this.text;
		let i = at + 1;
		const close = text[i] === "/";
		if (close) i += 1;
		const start = i;
		while (i < text.length && i - start <= MAX_TAG_NAME && /[A-Za-z0-9_:.!?-]/.test(text[i] ?? "")) i += 1;
		if (i === start || i - start > MAX_TAG_NAME || !/[A-Za-z!?]/.test(text[start] ?? "")) return;
		const next = text[i];
		if (next !== void 0 && next !== ">" && next !== "/" && !/\s/.test(next)) return void 0;
		if (this.gt !== -1 && this.gt < i) this.gt = text.indexOf(">", i);
		const end = this.gt === -1 ? -1 : this.gt + 1;
		return {
			name: text.slice(start, i).toLowerCase(),
			close,
			selfClosing: end !== -1 && text[end - 2] === "/",
			end
		};
	}
};
/**
* `text` without any block whose tag is in `names`. Blocks are removed outermost first: inside
* one, a nested block of the same name must close before the outer one does. A stray close tag
* is removed, and an unclosed block runs to the end of the text.
*/
function stripBlocks(text, names) {
	const tags = new TagReader(text);
	let out = "";
	let from = 0;
	let open;
	for (let at = text.indexOf("<"); at !== -1; at = text.indexOf("<", at + 1)) {
		const tag = tags.at(at);
		if (tag === void 0 || !names.has(tag.name)) continue;
		if (open === void 0) {
			out += text.slice(from, at);
			if (tag.end === -1) return out;
			from = tag.end;
			if (!tag.close && !tag.selfClosing) open = {
				name: tag.name,
				depth: 1
			};
		} else if (tag.name === open.name) {
			if (tag.end === -1) return out;
			if (tag.selfClosing) continue;
			open.depth += tag.close ? -1 : 1;
			if (open.depth === 0) {
				open = void 0;
				from = tag.end;
			}
		}
	}
	return open === void 0 ? out + text.slice(from) : out;
}
/** `text` without `<<name>>` sentinels, which Claude Code sends as prompts of its own. */
function stripSentinels(text) {
	return text.replace(/<<[A-Za-z][A-Za-z0-9_-]{0,63}>>/g, "");
}
/**
* `text` without the marker lines Claude Code puts around pasted text. The pasted text is the
* person's own and stays.
*/
function stripPasteMarkers(text) {
	return text.split("\n").filter((line) => !/^<\/?pasted_content(?: [^\n>]*)?>\s*$/.test(line)).join("\n");
}
/** The inner text of the first `<name>` block, or undefined. */
function blockText(text, name) {
	const tags = new TagReader(text);
	for (let at = text.indexOf(`<${name}`); at !== -1; at = text.indexOf(`<${name}`, at + 1)) {
		const tag = tags.at(at);
		if (tag === void 0 || tag.name !== name || tag.close || tag.end === -1) continue;
		const end = text.indexOf(`</${name}>`, tag.end);
		return end === -1 ? void 0 : text.slice(tag.end, end);
	}
}
/** A command name as Claude Code writes one: a slash, then letters, digits and `:._-`. */
const COMMAND_NAME = /^\/?[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/;
/**
* The line a person typed as a slash command, rebuilt from Claude Code's command wrapper in
* `text`, which injected blocks were already stripped from. Undefined when there is no wrapper,
* and "bad" when the wrapper doesn't hold a command name.
*/
function typedCommand(text) {
	const raw = blockText(text, "command-name");
	if (raw === void 0) return void 0;
	const name = raw.trim();
	if (!COMMAND_NAME.test(name)) return "bad";
	const command = name.startsWith("/") ? name : `/${name}`;
	const args = stripPasteMarkers(stripBlocks(blockText(text, "command-args") ?? "", COMMAND_TAGS)).replace(/\s+/g, " ").trim();
	return args.length > 0 ? `${command} ${args}` : command;
}
/**
* `text` with every injected block and sentinel removed and a slash command cut to its typed
* line. Undefined when what is left is not the person's words.
*/
function stripInjected(text) {
	const stripped = stripSentinels(stripBlocks(text, INJECTED));
	const command = typedCommand(stripped);
	if (command === "bad") return void 0;
	if (command !== void 0) return command;
	return stripPasteMarkers(stripBlocks(stripped, COMMAND_TAGS)).trim();
}
/**
* Whether a prompt starts with something a person doesn't type: a `<<` sentinel or a tag not
* in TYPED_TAGS. Claude Code wraps the turns it makes itself in such tags.
*/
function wrapped(text) {
	const start = text.trimStart();
	if (start.startsWith("<<")) return true;
	if (!start.startsWith("<")) return false;
	const tag = new TagReader(start).at(0);
	return tag !== void 0 && !TYPED_TAGS.has(tag.name);
}
/**
* `text` cut to MAX_TURN_TEXT characters, at the last paragraph break before the limit when
* there is one. Characters are code points, as the server counts them.
*/
function truncate(text) {
	const points = Array.from(text);
	if (points.length <= 32e3) return {
		text,
		truncated: false
	};
	const head = points.slice(0, MAX_TURN_TEXT).join("");
	const breakAt = head.lastIndexOf("\n\n");
	return {
		text: (breakAt > 0 ? head.slice(0, breakAt) : head).trimEnd(),
		truncated: true
	};
}
/** Whether `text` says nothing: no letter or digit in any script. */
function trivial(text) {
	return !/[\p{L}\p{N}]/u.test(text);
}
/** Cleans one side of a turn: what to spool, or why it is skipped. */
function clean(text, role = "user") {
	const stripped = stripInjected(text);
	if (stripped === void 0) return { kind: "injected" };
	if (role === "user" && (text.trimStart().startsWith("<<") || wrapped(stripped))) return { kind: "injected" };
	if (mostlySecret(stripped)) return { kind: "secret" };
	const masked = redactDeveloper(stripped).trim();
	if (trivial(masked.replaceAll("[secret]", ""))) return { kind: "empty" };
	const cut = truncate(masked);
	return {
		kind: "keep",
		text: cut.text,
		truncated: cut.truncated
	};
}

// src/keys.ts
/** The namespace of every capture key. Never change it: every key already sent would change. */
const CAPTURE_NAMESPACE = "ac2bdbcb-4648-46d3-b3a9-13203c55fa9d";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function isTurnKey(value) {
	return typeof value === "string" && UUID.test(value);
}
/** A UUIDv5 (RFC 9562, section 5.5) of `name` under `namespace`, in lowercase. */
function uuidV5(namespace, name) {
	const space = Buffer.from(namespace.replaceAll("-", ""), "hex");
	const bytes = createHash("sha1").update(space).update(name, "utf8").digest().subarray(0, 16);
	bytes.writeUInt8((bytes.readUInt8(6) & 15 | 80) >>> 0, 6);
	bytes.writeUInt8((bytes.readUInt8(8) & 63 | 128) >>> 0, 8);
	const hex = bytes.toString("hex");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
/** The key of one side of one turn. IDs hold no newline (payload.ts), so the name is unambiguous. */
function turnKey(session, turn, role) {
	const key = uuidV5(CAPTURE_NAMESPACE, `${session}\n${turn}\n${role}`);
	if (!isTurnKey(key)) throw new Error("A UUIDv5 did not have the UUID shape");
	return key;
}

// ../../contract/src/capture.ts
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
	"skipped_unreadable"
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
/** The counts the server reads (@metaphoriclabs/contract/capture), and the plugin's own. */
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
const FILE_MODE$1 = 384;
const DIR_MODE$1 = 448;
/**
* The spool directory, made 0700 if it is missing. Refuses a directory that is a symlink,
* which could point the spool somewhere the person didn't choose.
*/
function spoolDir(dataDir) {
	mkdirSync(dataDir, {
		recursive: true,
		mode: DIR_MODE$1
	});
	const dir = join(dataDir, SPOOL_DIR);
	mkdirSync(dir, {
		recursive: true,
		mode: DIR_MODE$1
	});
	const stat = lstatSync(dir);
	if (!stat.isDirectory()) throw new Error("The spool is not a directory");
	if ((stat.mode & 511) !== DIR_MODE$1) chmodSync(dir, DIR_MODE$1);
	return dir;
}
/** Writes `text` to `path` whole: a new 0600 file, renamed over `path`. */
function writeAtomic(path, text) {
	const temp = join(dirname(path), `.${randomBytes(8).toString("hex")}.tmp`);
	const fd = openSync(temp, "wx", FILE_MODE$1);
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
	mkdirSync(dataDir, {
		recursive: true,
		mode: DIR_MODE$1
	});
	const path = join(dataDir, COUNTS_FILE);
	const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, FILE_MODE$1);
	try {
		const stat = fstatSync(fd);
		if (!stat.isFile()) throw new Error("counts.log is not a file");
		if (stat.size >= MAX_COUNTS_BYTES) return;
		writeSync(fd, `${name}\n`);
	} finally {
		closeSync(fd);
	}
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
	return {
		key,
		role,
		text: body,
		at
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
		count(dataDir, "spool_dropped");
	}
}
/** Spools one side of a turn and keeps the spool within its limits. */
function spool(dataDir, turn) {
	const dir = spoolDir(dataDir);
	writeAtomic(join(dir, `${turn.key}.json`), JSON.stringify(turn));
	enforceCaps(dataDir, turn.at);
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
* Removes the turns spooled under `keys`, whatever they hold, and returns how many there were.
* A forget-session runs this, under the sender lock, so no send has them out.
*/
function dropKeys(dataDir, keys) {
	const dir = spoolDir(dataDir);
	let dropped = 0;
	for (const key of keys) {
		if (!isTurnKey(key)) continue;
		try {
			unlinkSync(join(dir, `${key}.json`));
			dropped += 1;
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
		mode: DIR_MODE$1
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
/** Deletes the spool and every count. Run when capture is turned off or the server says off. */
function deleteSpool(dataDir) {
	rmSync(join(dataDir, SPOOL_DIR), {
		recursive: true,
		force: true
	});
	rmSync(join(dataDir, COUNTS_FILE), { force: true });
	let names;
	try {
		names = readdirSync(dataDir);
	} catch {
		return;
	}
	for (const name of names) if (name.endsWith(".sending")) rmSync(join(dataDir, name), { force: true });
}

// src/ledger.ts
const LEDGER_DIR = "sessions";
/** A ledger not written for this long is deleted. */
const LEDGER_MAX_AGE_MS = 2592e6;
/** One ledger stops growing here: about 27,000 keys. Keys past it can't be forgotten by session. */
const MAX_LEDGER_BYTES = 1048576;
/** Keys taken by a forget-session that has not finished. */
const TAKING_SUFFIX = ".taking";
const FILE_MODE = 384;
const DIR_MODE = 448;
function ledgerDir(dataDir) {
	mkdirSync(dataDir, {
		recursive: true,
		mode: DIR_MODE
	});
	const dir = join(dataDir, LEDGER_DIR);
	mkdirSync(dir, {
		recursive: true,
		mode: DIR_MODE
	});
	const stat = lstatSync(dir);
	if (!stat.isDirectory()) throw new Error("The ledger is not a directory");
	if ((stat.mode & 511) !== DIR_MODE) chmodSync(dir, DIR_MODE);
	return dir;
}
function fileOf(session) {
	return `${createHash("sha256").update(session, "utf8").digest("hex")}.log`;
}
/** Notes that `session` spooled the turn `key`. */
function record(dataDir, session, key) {
	const path = join(ledgerDir(dataDir), fileOf(session));
	const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, FILE_MODE);
	try {
		const stat = fstatSync(fd);
		if (!stat.isFile()) throw new Error("A ledger is not a file");
		if (stat.size >= MAX_LEDGER_BYTES) return;
		writeSync(fd, `${key}\n`);
	} finally {
		closeSync(fd);
	}
}
function keysIn(path) {
	let text;
	try {
		if (!lstatSync(path).isFile()) return [];
		text = readFileSync(path, "utf8");
	} catch {
		return [];
	}
	const keys = /* @__PURE__ */ new Set();
	for (const line of text.split("\n")) if (isTurnKey(line)) keys.add(line);
	return [...keys];
}
/**
* Takes `session`'s ledger for a forget, and returns its keys, each once. The ledger is moved
* aside first, so a hook that spools meanwhile starts a new one and no key is lost. Keys taken by
* a forget that never finished are taken again. Only the holder of the sender lock calls this.
*/
function takeKeys(dataDir, session) {
	const dir = ledgerDir(dataDir);
	const name = fileOf(session);
	const taking = join(dir, `${name}${TAKING_SUFFIX}`);
	const part = join(dir, `.${randomBytes(8).toString("hex")}.part`);
	try {
		renameSync(join(dir, name), part);
	} catch {}
	const keys = /* @__PURE__ */ new Set([...keysIn(taking), ...keysIn(part)]);
	if (keys.size === 0) {
		rmSync(part, { force: true });
		rmSync(taking, { force: true });
		return [];
	}
	writeAtomic(taking, [...keys].map((key) => `${key}\n`).join(""));
	rmSync(part, { force: true });
	return [...keys];
}
/** Takes `forgotten` out of the keys taken for `session`'s forget; the file goes once empty. */
function forgotten(dataDir, session, keys) {
	const taking = join(ledgerDir(dataDir), `${fileOf(session)}${TAKING_SUFFIX}`);
	const gone = new Set(keys);
	const left = keysIn(taking).filter((key) => !gone.has(key));
	if (left.length === 0) rmSync(taking, { force: true });
	else writeAtomic(taking, left.map((key) => `${key}\n`).join(""));
}
/** How many keys `session` has to forget, taken or not. */
function countKeys(dataDir, session) {
	const dir = join(dataDir, LEDGER_DIR);
	const name = fileOf(session);
	return (/* @__PURE__ */ new Set([...keysIn(join(dir, name)), ...keysIn(join(dir, `${name}${TAKING_SUFFIX}`))])).size;
}
/**
* The keys of every ledger written in the last `maxAgeMs`, taken or not, newest first: the
* ledgers by when they were last written, and each one's keys from its last line back. At most
* `limit`, each once; `more` says keys were left out past it, or that the ledgers' place is not a
* directory. Reads only, and follows no link.
* Run when capture is turned off, under the sender lock, to take back the turns still waiting.
*/
function recentKeys(dataDir, now, maxAgeMs, limit) {
	const dir = join(dataDir, LEDGER_DIR);
	let names;
	try {
		if (!lstatSync(dir).isDirectory()) return {
			keys: [],
			more: true
		};
		names = readdirSync(dir);
	} catch {
		return {
			keys: [],
			more: false
		};
	}
	const ledgers = [];
	for (const name of names) {
		if (!name.endsWith(".log") && !name.endsWith(`.log${TAKING_SUFFIX}`)) continue;
		const path = join(dir, name);
		try {
			const stat = lstatSync(path);
			if (stat.isFile() && now - stat.mtimeMs <= maxAgeMs) ledgers.push({
				path,
				at: stat.mtimeMs
			});
		} catch {}
	}
	ledgers.sort((a, b) => b.at - a.at);
	const keys = /* @__PURE__ */ new Set();
	for (const { path } of ledgers) for (const key of keysIn(path).reverse()) {
		if (keys.has(key)) continue;
		if (keys.size === limit) return {
			keys: [...keys],
			more: true
		};
		keys.add(key);
	}
	return {
		keys: [...keys],
		more: false
	};
}
/** Deletes every ledger not written for LEDGER_MAX_AGE_MS. */
function pruneLedgers(dataDir, now) {
	let names;
	try {
		names = readdirSync(join(dataDir, LEDGER_DIR));
	} catch {
		return;
	}
	for (const name of names) {
		const path = join(dataDir, LEDGER_DIR, name);
		try {
			if (now - lstatSync(path).mtimeMs > 2592e6) rmSync(path, { force: true });
		} catch {}
	}
}
/** Deletes every ledger. Run when the person turns capture off. */
function deleteLedgers(dataDir) {
	rmSync(join(dataDir, LEDGER_DIR), {
		recursive: true,
		force: true
	});
}

// src/attended.ts
/** The entry points that are a person at an interactive session. */
const INTERACTIVE_ENTRYPOINTS = /* @__PURE__ */ new Set(["cli", "claude-vscode"]);
/** Whether a person is at this run. All three variables in the header must say so. */
function attended(env) {
	const entrypoint = env.CLAUDE_CODE_ENTRYPOINT;
	return entrypoint !== void 0 && INTERACTIVE_ENTRYPOINTS.has(entrypoint) && env.CLAUDE_CODE_SESSION_ATTENDED === "1" && env.CLAUDE_JOB_DIR === void 0;
}

// src/host.ts
const CLAUDE_CODE = {
	client: "claude-code",
	agent: "claude-code",
	oauthClientName: "Metaphor capture for Claude Code",
	keychainAccount: "claude-code",
	assistant: "Claude",
	product: "Claude Code",
	command: "/metaphor:capture",
	attended
};
let current = CLAUDE_CODE;
/** The host this process serves. */
function host() {
	return current;
}

// src/policy.ts
/** The controls file, in the plugin's data directory. */
const CONFIG_FILE = "capture.json";
/** A file that turns capture off for its directory and everything below it. */
const REPO_OPT_OUT = join(".metaphor", "no-capture");
const OFF = {
	on: false,
	pausedUntil: void 0,
	pausedSession: void 0,
	deny: [],
	allow: []
};
/** The most entries one list may hold, and the longest entry. Beyond them the file is off. */
const MAX_LIST = 500;
const MAX_ENTRY = 1024;
const CONFIG_KEYS = /* @__PURE__ */ new Set([
	"on",
	"paused_until",
	"paused_session",
	"deny",
	"allow"
]);
function list(value) {
	if (value === void 0) return [];
	if (!Array.isArray(value) || value.length > MAX_LIST) return void 0;
	const entries = [];
	for (const entry of value) {
		if (typeof entry !== "string" || entry.length === 0 || entry.length > MAX_ENTRY) return;
		entries.push(entry);
	}
	return entries;
}
/** The controls `text` holds, or OFF when it is not exactly a controls file. */
function configOf(text) {
	let raw;
	try {
		raw = JSON.parse(text);
	} catch {
		return OFF;
	}
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return OFF;
	const read = (name) => Object.hasOwn(raw, name) ? Reflect.get(raw, name) : void 0;
	if (Object.keys(raw).some((key) => !CONFIG_KEYS.has(key))) return OFF;
	const on = read("on");
	const pausedUntil = read("paused_until");
	const pausedSession = read("paused_session");
	const deny = list(read("deny"));
	const allow = list(read("allow"));
	if (on !== true) return OFF;
	if (pausedUntil !== void 0 && !(typeof pausedUntil === "number" && pausedUntil >= 0)) return OFF;
	if (pausedSession !== void 0 && typeof pausedSession !== "string") return OFF;
	if (deny === void 0 || allow === void 0) return OFF;
	return {
		on: true,
		pausedUntil,
		pausedSession,
		deny,
		allow
	};
}
/** The controls in `dataDir`, or OFF when there are none or they can't be read. */
function readConfig(dataDir) {
	let text;
	try {
		text = readFileSync(join(dataDir, CONFIG_FILE), "utf8");
	} catch {
		return OFF;
	}
	return configOf(text);
}
/**
* Present while a capture grant is kept. The grant store writes and deletes it with the grant,
* so a hook can tell whether anyone is signed in without opening the keychain.
*/
const SIGNED_IN_FILE = "signed-in";
/** Whether a capture grant is kept. With none, nothing is spooled: no token, no capture. */
function signedIn(dataDir) {
	try {
		return lstatSync(join(dataDir, SIGNED_IN_FILE)).isFile();
	} catch {
		return false;
	}
}
/** `path` with symlinks resolved by the system when it exists, so /tmp and /private/tmp match. */
function real(path) {
	try {
		return realpathSync.native(path);
	} catch {
		return resolve(path);
	}
}
/** `path` as compared: without letter case where the file systems usually ignore it. */
function folded(path, platform) {
	return platform === "darwin" || platform === "win32" ? path.toLowerCase() : path;
}
/** Whether `path` is `root` or inside it. */
function within(path, root, platform) {
	const p = folded(path, platform);
	const r = folded(root, platform);
	return p === r || p.startsWith(r.endsWith(sep) ? r : `${r}${sep}`);
}
/** The repo root holding `cwd`: the nearest directory with a `.git`, or undefined. */
function repoRoot(cwd) {
	let dir = cwd;
	for (let depth = 0; depth < 4096; depth += 1) {
		if (existsSync(join(dir, ".git"))) return dir;
		const parent = dirname(dir);
		if (parent === dir) return void 0;
		dir = parent;
	}
}
/**
* A git remote URL as `host/path`, lowercase, without scheme, user, password, port or `.git`:
* `git@github.com:Acme/App.git` and `https://github.com/acme/app` are both `github.com/acme/app`.
*/
function normalizeRemote(url) {
	let rest = url.trim().toLowerCase();
	const scheme = /^[a-z][a-z0-9+.-]*:\/\//.exec(rest);
	if (scheme !== null) {
		rest = rest.slice(scheme[0].length);
		const slash = rest.indexOf("/");
		const authority = slash === -1 ? rest : rest.slice(0, slash);
		rest = `${authority.slice(authority.lastIndexOf("@") + 1).replace(/:\d*$/, "")}${slash === -1 ? "" : rest.slice(slash)}`;
	} else {
		const colon = rest.indexOf(":");
		if (colon !== -1) {
			const host = rest.slice(0, colon);
			rest = `${host.slice(host.lastIndexOf("@") + 1)}/${rest.slice(colon + 1)}`;
		}
	}
	return rest.replace(/\/+$/, "").replace(/\.git$/, "").replace(/\/+/g, "/");
}
/** How long one git command may take before the turn is skipped. */
const GIT_TIMEOUT_MS = 1500;
/** This process's environment with its GIT_* settings removed, so they can't redirect git. */
function gitEnv() {
	const env = {};
	for (const [name, value] of Object.entries(process.env)) if (value !== void 0 && !name.startsWith("GIT_")) env[name] = value;
	env.GIT_TERMINAL_PROMPT = "0";
	return env;
}
/** Each fetch and push URL after insteadOf. No output is a repo with no remotes. */
const LISTED = ["remote", "-v"];
/** The URLs as written, which an entry may name instead. Exit 1 means there are none. */
const WRITTEN = [
	"config",
	"--get-regexp",
	"^remote\\..*\\.(url|pushurl)$"
];
/** Runs git in `root`. */
function git(root, args) {
	return execFileSync("git", [
		"-C",
		root,
		...args
	], {
		encoding: "utf8",
		env: gitEnv(),
		stdio: [
			"ignore",
			"pipe",
			"ignore"
		],
		timeout: GIT_TIMEOUT_MS,
		maxBuffer: 1048576
	});
}
/** Whether `error` is git exiting with `status`. */
function exited(error, status) {
	return error instanceof Error && Reflect.get(error, "status") === status;
}
/**
* The remotes of the repo at `root`, normalized: every url and pushurl as written, and as git
* rewrites them with insteadOf. Undefined when git fails or times out.
*/
function remotesOf(root) {
	try {
		const listed = git(root, LISTED);
		let written = "";
		try {
			written = git(root, WRITTEN);
		} catch (error) {
			if (!exited(error, 1)) throw error;
		}
		return remotesIn(listed, written);
	} catch {
		return;
	}
}
/** The remotes in git's two answers, normalized. */
function remotesIn(listed, written) {
	const urls = /* @__PURE__ */ new Set();
	for (const line of listed.split("\n")) {
		const url = /^\S+\t(\S+)/.exec(line)?.[1];
		if (url !== void 0) urls.add(normalizeRemote(url));
	}
	for (const line of written.split("\n")) {
		const url = /^\S+\s+(.+)$/.exec(line)?.[1];
		if (url !== void 0) urls.add(normalizeRemote(url));
	}
	return [...urls];
}
/** Whether an entry names a remote, so a repo's remotes are read to decide a turn. */
function remotesNeeded(config) {
	return [...config.deny, ...config.allow].some((entry) => !isPathEntry(entry));
}
/** Whether a list entry is a path rather than a remote. */
function isPathEntry(entry) {
	return isAbsolute(entry) || entry === "~" || entry.startsWith("~/");
}
function expand(entry, home) {
	return entry === "~" ? home : entry.startsWith("~/") ? join(home, entry.slice(2)) : entry;
}
/**
* Whether a `.metaphor/no-capture` file sits in `cwd` or any directory above it, up to the
* file system's root. It covers everything below it, nested repos and submodules included.
*/
function optedOut(cwd) {
	let dir = cwd;
	for (let depth = 0; depth < 4096; depth += 1) {
		if (existsSync(join(dir, REPO_OPT_OUT))) return true;
		const parent = dirname(dir);
		if (parent === dir) return false;
		dir = parent;
	}
	return true;
}
/** Whether the directory `cwd` is denied, by the built-in list, the person's or the repo's. */
function denied(cwdPath, config, homePath, platform = process.platform) {
	const cwd = real(cwdPath);
	const home = real(homePath);
	if (folded(cwd, platform) === folded(home, platform)) return true;
	for (const secret of [
		".ssh",
		".aws",
		".config"
	]) if (within(cwd, join(home, secret), platform)) return true;
	if (optedOut(cwd)) return true;
	let remotes = [];
	if (remotesNeeded(config)) {
		const root = repoRoot(cwd);
		if (root !== void 0) {
			const found = (host().remotes ?? remotesOf)(root);
			if (found === void 0) return true;
			remotes = found;
		}
	}
	const matches = (entry) => {
		if (isPathEntry(entry)) return within(cwd, real(expand(entry, home)), platform);
		const pattern = normalizeRemote(entry);
		return remotes.some((remote) => remote === pattern || remote.startsWith(`${pattern}/`));
	};
	if (config.deny.some(matches)) return true;
	if (config.allow.length === 0) return false;
	return !config.allow.some(matches);
}
/** Whether to capture a turn at `where`, or why it is skipped. */
function decide(where, config, env, home, now, platform = process.platform) {
	if (!config.on) return {
		capture: false,
		skip: "off"
	};
	if (!host().attended(env)) return {
		capture: false,
		skip: "headless"
	};
	if (where.subagent) return {
		capture: false,
		skip: "subagent"
	};
	if (config.pausedUntil !== void 0 && now < config.pausedUntil) return {
		capture: false,
		skip: "paused"
	};
	if (config.pausedSession !== void 0 && config.pausedSession === where.session) return {
		capture: false,
		skip: "paused"
	};
	if (where.cwd === void 0 || !isAbsolute(where.cwd)) return {
		capture: false,
		skip: "denied"
	};
	if (denied(where.cwd, config, home, platform)) return {
		capture: false,
		skip: "denied"
	};
	return { capture: true };
}

// src/version.ts
/** The plugin's version, as .claude-plugin/plugin.json gives it. A test keeps the two equal. */
const PLUGIN_VERSION = "0.0.0";

// src/http.ts
/** How long one request may take, from sending to the whole answer. */
const REQUEST_TIMEOUT_MS = 15e3;
/** The most of an answer read. Every answer the plugin reads is a few KiB. */
const MAX_ANSWER_BYTES = 262144;
/** The User-Agent of every request: the agent's name and the plugin's version, nothing more. */
function userAgent() {
	return `metaphor-${host().agent}/${PLUGIN_VERSION}`;
}
/** Why a step of sign-in or sending failed. The code is all it carries. */
var CaptureError = class extends Error {
	code;
	constructor(code) {
		super(`Metaphor capture: ${code}`);
		this.name = "CaptureError";
		this.code = code;
	}
};
const LOOPBACK_HOSTS = /* @__PURE__ */ new Set([
	"127.0.0.1",
	"[::1]",
	"localhost"
]);
/** Whether `url` names this machine. */
function isLoopback(url) {
	return LOOPBACK_HOSTS.has(url.hostname);
}
/**
* `text` as an address the plugin may send to: https, or http to this machine. No user or
* password in it, and no fragment.
*/
function safeUrl(text) {
	if (typeof text !== "string") return void 0;
	let url;
	try {
		url = new URL(text);
	} catch {
		return;
	}
	if (url.username !== "" || url.password !== "" || url.hash !== "") return void 0;
	if (url.protocol === "https:") return url;
	if (url.protocol === "http:" && isLoopback(url)) return url;
}
async function bodyOf$1(response) {
	const reader = response.body?.getReader();
	if (reader === void 0) return void 0;
	const parts = [];
	let size = 0;
	for (;;) {
		const next = await reader.read();
		if (next.done) break;
		size += next.value.byteLength;
		if (size > MAX_ANSWER_BYTES) {
			await reader.cancel();
			return;
		}
		parts.push(next.value);
	}
	try {
		return JSON.parse(Buffer.concat(parts).toString("utf8"));
	} catch {
		return;
	}
}
/**
* Sends one request. A network failure, a time-out or a redirect is `network`; any answer the
* server gives comes back with its status.
*/
async function request(fetchFn, url, init) {
	let response;
	try {
		response = await fetchFn(url, {
			method: init.method,
			headers: {
				"user-agent": userAgent(),
				accept: "application/json",
				...init.headers
			},
			...init.body === void 0 ? {} : { body: init.body },
			redirect: "manual",
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
		});
	} catch {
		throw new CaptureError("network");
	}
	if (response.status === 0 || response.status >= 300 && response.status < 400) {
		await response.body?.cancel();
		throw new CaptureError("redirected");
	}
	let json;
	try {
		json = await bodyOf$1(response);
	} catch {
		throw new CaptureError("network");
	}
	return {
		status: response.status,
		headers: response.headers,
		json
	};
}
/** A JSON object's own field, or undefined. */
function fieldOf(value, name) {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return void 0;
	return Object.hasOwn(value, name) ? Reflect.get(value, name) : void 0;
}
/** A form body, as OAuth's token and revoke endpoints read one. */
function form(fields) {
	return {
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams(fields).toString()
	};
}

// src/send.ts
/** The most turns and bytes one request may carry (apps/api/src/mcp-capture.ts). */
const MAX_BATCH_TURNS = 20;
/**
* The request body for `turns`, with the counts the server reads. A count is sent as at most
* MAX_CAPTURE_COUNT, which the server takes; the rest of it is lost once the server answers.
*/
function bodyOf(turns, counts) {
	const sent = {};
	for (const name of SENT_COUNTS) {
		const value = counts[name];
		if (value !== void 0 && value > 0) sent[name] = Math.min(value, MAX_CAPTURE_COUNT);
	}
	if (Object.keys(sent).length > 0 && counts.anchor !== void 0 && turns.some((turn) => turn.key === counts.anchor)) sent[CAPTURE_ANCHOR] = counts.anchor;
	return {
		client: host().client,
		plugin_version: PLUGIN_VERSION,
		turns: turns.map(({ key, role, text }) => ({
			key,
			role,
			text
		})),
		...Object.keys(sent).length > 0 ? { counts: sent } : {}
	};
}
const bytes = (value) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
/** The oldest turns that fit one request. A turn is at most MAX_TURN_TEXT, so one always fits. */
function nextBatch(turns) {
	const batch = [];
	for (const turn of turns) {
		if (batch.length === 20) break;
		if (bytes(bodyOf([...batch, turn], {})) > 261120) break;
		batch.push(turn);
	}
	return batch;
}
/** Whether a spooled text still meets the server's rules. Spooled text was cleaned, so it does. */
function sendable(turn) {
	return /\S/.test(turn.text) && Array.from(turn.text).length <= 32e3;
}
/**
* Sends one batch of the spool through `sender` and applies the answer. Returns what happened,
* so the run loop can decide whether to send the next batch now.
*/
async function flush(dataDir, sender) {
	const all = spooled(dataDir);
	const bad = all.filter((turn) => !sendable(turn));
	unspoolSent(dataDir, bad);
	const batch = nextBatch(all.filter(sendable));
	if (batch.length === 0) return "empty";
	const counts = takeCounts(dataDir, batch.map((turn) => turn.key), all.filter(sendable).map((turn) => turn.key));
	const body = bodyOf(batch, counts);
	const answer = await sender.send(body);
	switch (answer.kind) {
		case "answered": {
			const sent = new Set(batch.map((turn) => turn.key));
			const answered = answer.turns.filter((turn) => sent.has(turn.key));
			if (answered.length === 0) {
				count(dataDir, "retries");
				return "retry";
			}
			const keys = new Set(answered.map((turn) => turn.key));
			unspoolSent(dataDir, batch.filter((turn) => keys.has(turn.key)));
			for (const turn of answered) if (turn.status === "conflict") count(dataDir, "send_conflicts");
			answeredCounts(dataDir, counts.anchor !== void 0);
			return answer.kind;
		}
		case "capture-off":
			deleteSpool(dataDir);
			return answer.kind;
		case "retry":
			count(dataDir, "retries");
			return answer.kind;
		case "unauthorized":
		case "stop": return answer.kind;
		case "refused":
			unspoolSent(dataDir, batch);
			for (const _ of batch) count(dataDir, "spool_dropped");
			return answer.kind;
	}
}
/** Where the server answers captures, under the MCP host. */
const CAPTURE_PATH = "/capture";
/** The longest wait a Retry-After is taken at. Longer is cut to this. */
const MAX_RETRY_AFTER_MS = 36e5;
/** Retry-After as milliseconds (RFC 9110: seconds or an HTTP date), capped, or undefined. */
function retryAfterOf(value, now) {
	if (value === null) return void 0;
	const text = value.trim();
	const wait = /^\d{1,10}$/.test(text) ? Number(text) * 1e3 : Date.parse(text) - now;
	if (!Number.isFinite(wait) || wait < 0) return void 0;
	return Math.min(wait, MAX_RETRY_AFTER_MS);
}
/** The per-turn statuses of a 200, or undefined when the body is not that. */
function turnsOf(json) {
	const turns = fieldOf(json, "turns");
	if (!Array.isArray(turns)) return void 0;
	const read = [];
	for (const turn of turns) {
		const key = fieldOf(turn, "key");
		const status = fieldOf(turn, "status");
		if (!isTurnKey(key)) return void 0;
		if (status !== "accepted" && status !== "same" && status !== "conflict") return void 0;
		read.push({
			key,
			status
		});
	}
	return read;
}
/** What the server's answer to a capture means for the spool. */
function answerOf(status, json, retryAfter, now) {
	if (status === 200) {
		const turns = turnsOf(json);
		return turns === void 0 ? { kind: "retry" } : {
			kind: "answered",
			turns
		};
	}
	if (status === 401) return { kind: "unauthorized" };
	if (status === 403) return fieldOf(fieldOf(json, "error"), "code") === "capture-off" ? { kind: "capture-off" } : { kind: "stop" };
	if (status === 408 || status === 429 || status >= 500) {
		const wait = retryAfterOf(retryAfter, now);
		return wait === void 0 ? { kind: "retry" } : {
			kind: "retry",
			retryAfterMs: wait
		};
	}
	return { kind: "refused" };
}
/** Sends captures to the MCP host `origin` with `accessToken`. */
function httpSender(options) {
	const fetchFn = options.fetch ?? fetch;
	const now = options.now ?? Date.now;
	const origin = safeUrl(options.origin);
	return { async send(body) {
		if (origin === void 0) return { kind: "stop" };
		let answer;
		try {
			answer = await request(fetchFn, new URL(CAPTURE_PATH, origin), {
				method: "POST",
				headers: {
					authorization: `Bearer ${options.accessToken}`,
					"content-type": "application/json"
				},
				body: JSON.stringify(body)
			});
		} catch {
			return { kind: "retry" };
		}
		return answerOf(answer.status, answer.json, answer.headers.get("retry-after"), now());
	} };
}
/** The built run loop, beside the built hook (package.json `build`). */
const SENDER_ENTRY = "send-main.mjs";
/** The variables the detached sender keeps: what Node, the keychain and the network need. */
const SENDER_ENV = [
	"PATH",
	"HOME",
	"USER",
	"LOGNAME",
	"TMPDIR",
	"LANG",
	"DBUS_SESSION_BUS_ADDRESS",
	"XDG_RUNTIME_DIR",
	"NODE_EXTRA_CA_CERTS",
	"SystemRoot",
	"APPDATA",
	"LOCALAPPDATA",
	"USERPROFILE"
];
const launchDetached = (entry, env) => {
	const child = spawn(process.execPath, [entry], {
		detached: true,
		stdio: "ignore",
		env,
		shell: false,
		windowsHide: true
	});
	child.on("error", () => {});
	child.unref();
};
/**
* Starts sending the spool in the background, as a detached `node send-main.mjs` that outlives the
* hook, and returns at once. The run loop decides whether to send at all: capture off or
* paused, no sign-in, a backoff not yet over, or another sender running each end it without a
* request.
*/
function startSend(dataDir, options = {}) {
	const entry = options.entry ?? fileURLToPath(new URL(`./${"send-main.mjs"}`, import.meta.url).href);
	if (!existsSync(entry)) return;
	const from = options.env ?? process.env;
	const env = {};
	for (const name of SENDER_ENV) {
		const value = from[name];
		if (value !== void 0) env[name] = value;
	}
	env.CLAUDE_PLUGIN_DATA = dataDir;
	(options.launch ?? launchDetached)(entry, env);
}

// src/capture.ts
/** The plugin's data directory, which Claude Code names in CLAUDE_PLUGIN_DATA. */
function dataDirOf(env) {
	const dir = env.CLAUDE_PLUGIN_DATA;
	return dir !== void 0 && dir.length > 0 && isAbsolute(dir) ? dir : void 0;
}
const SKIP_COUNT = {
	headless: "skipped_headless",
	subagent: "skipped_subagent",
	paused: "skipped_paused",
	denied: "skipped_denied"
};
/** Runs one hook. Throws only on a file error, which the entry point counts. */
function handle(input, context) {
	const dataDir = dataDirOf(context.env);
	if (dataDir === void 0) return;
	const config = readConfig(dataDir);
	if (!config.on || !signedIn(dataDir)) {
		if (existsSync(dataDir)) deleteSpool(dataDir);
		return;
	}
	switch (input.kind) {
		case "subagent-reply":
			count(dataDir, "skipped_subagent");
			return;
		case "other-agent":
			count(dataDir, "skipped_unreadable");
			return;
		case "session-end":
			startSend(dataDir);
			return;
		case "prompt":
		case "reply": {
			const verdict = decide(input, config, context.env, context.home, context.now);
			if (!verdict.capture) {
				if (verdict.skip !== "off") count(dataDir, SKIP_COUNT[verdict.skip]);
				return;
			}
			if (input.turn === void 0) {
				count(dataDir, "skipped_no_turn");
				return;
			}
			const role = input.kind === "prompt" ? "user" : "assistant";
			const cleaned = clean(input.text, role);
			if (cleaned.kind === "secret") count(dataDir, "skipped_secret");
			if (cleaned.kind === "injected") count(dataDir, "skipped_injected");
			if (cleaned.kind !== "keep") return;
			if (cleaned.truncated) count(dataDir, "truncated");
			const key = turnKey(input.session, input.turn, role);
			spool(dataDir, {
				key,
				role,
				text: cleaned.text,
				at: context.now
			});
			record(dataDir, input.session, key);
			if (input.kind === "reply") startSend(dataDir);
			return;
		}
	}
}
/**
* Turns capture off: the controls say off and the spool and counts are gone. The off command
* calls disconnectCapture (account.ts), which also revokes the grant and deletes it and the
* session ledger.
*/
function turnOff(dataDir) {
	mkdirSync(dataDir, {
		recursive: true,
		mode: 448
	});
	writeAtomic(join(dataDir, CONFIG_FILE), `${JSON.stringify({ on: false })}\n`);
	deleteSpool(dataDir);
}

export { takeKeys as C, dropKeys as D, deleteSpool as E, spooled as O, recentKeys as S, count as T, host as _, httpSender as a, forgotten as b, fieldOf as c, safeUrl as d, CONFIG_FILE as f, CLAUDE_CODE as g, signedIn as h, flush as i, writeAtomic as k, form as l, readConfig as m, handle as n, retryAfterOf as o, SIGNED_IN_FILE as p, turnOff as r, CaptureError as s, dataDirOf as t, request as u, countKeys as v, SPOOL_DIR as w, pruneLedgers as x, deleteLedgers as y };
//# sourceMappingURL=capture.mjs.map