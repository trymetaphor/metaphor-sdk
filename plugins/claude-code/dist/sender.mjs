// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   ../../secrets/src/index.ts 36e4f83622fb9ac87c3b007d7b8433fbc074ae03
//   src/agent-process.ts 1436066c803346027112b5f2449f683eebcfba36
//   src/agent-setup.ts 6a8609dbe751ff973e2b0dbefdc7b09eaed0167e
//   src/attended.ts ea6a97c9a80e7cda1a95c94895e3528b30bbe74b
//   src/capture.ts 4cdc77ab15d811fe483c75a1e10b8115f460d40b
//   src/clean.ts 4ecd993cf72e1066a1b07b0cf088c67e077a76d4
//   src/host.ts 2781250d01de23a067205dcd61d86e6c719e107c
//   src/http.ts e06dbf718f1536d50e66ef854c52b22f3cb90c81
//   src/keychain-entry.ts ce7947c0cea6243b53f53859bdd114ec6c49ee5a
//   src/ledger.ts 6ed77f68a0d67af96306ca3ff6867e0dcb87db74
//   src/loopback.ts e111c3d24784682bfa5e19f8b50b3714bd220425
//   src/oauth.ts 2b1e6292371f88e18fc6bc98db1d38ae529240e1
//   src/paste-marks.ts 816f70b226b574ada3832f09fe36891110ad38d8
//   src/pasted.ts c2fdfe0256bba2a1798642dae7d768a083b34abb
//   src/policy.ts 405bdb8d8cb49cb306b8d22522170219f818644b
//   src/running.ts 6c2744d6f1d7415479e98e35d18dedcdda20001b
//   src/send.ts 2c7a719d65b31e824dde2bd981a8e45ee4c33873
//   src/sender.ts 558cc7668bd6855660e78698c9440df77995fbe7
//   src/signed-in-since.ts 0c88c7b4e76f1fff89ad62d8ff945cfc63d4396c
//   src/small-talk.ts d18ee61397d50e870e1324ed4b24277a7dd250bb
//   src/token-store.ts 8a8c8f2ad9cd8d24d2873c80f977acefb0f0ef4d
//   src/told.ts a508bf87da13c67a2032e47a7deda0bcebd29644
//   src/version.ts deec95a1d8c818cb29f7c71595bb3377e644504b

import { C as writeAtomic, D as setupOffered, E as turnKey, F as MAX_CAPTURE_COUNT, O as OTHERS_TAGS, P as CAPTURE_ANCHOR, S as waitingHere, T as isTurnKey, _ as spool, b as takeCounts, d as deleteSpool, i as SENT_COUNTS, l as count, m as enforceCaps, o as addLine, p as dropOthers, s as answeredCounts, u as countDropped, v as spoolPrompt, w as conversationId, x as unspoolSent, y as spooled } from "./spool.mjs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { chmodSync, closeSync, constants, existsSync, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync, writeSync } from "node:fs";
import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";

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
const AUTH_SCHEME = /(?<![A-Za-z0-9_])(Bearer|Basic)([ \t]+)(?![A-Za-z_-]+=(?:Bearer|Basic)[ \t])([A-Za-z0-9._~+/=-]{16,})/gi;
const AUTH_NEXT_LINE = /(?<![A-Za-z0-9_])(Bearer)([ \t]*\r?\n[ \t\r\n]*)([A-Za-z0-9._~+/-]{16,}={0,2})(?=[ \t]*(?:[\r\n]|$))/gi;
const ASSIGNMENT = /(?<![A-Za-z0-9_.-])(-{0,2})(["']?)([A-Za-z_][A-Za-z0-9_.-]*)\2([ \t]*)([=:])([ \t]*)(?:"([^"\n]*)"|'([^'\n]*)'|([^\s"'`;]+))/g;
const HIDDEN_ASSIGNMENT = /(?<![A-Za-z0-9_.-])(-{0,2})(["']?)([A-Za-z_][A-Za-z0-9_.-]*(?<=secret|token|password|passwd|passphrase|pass|pwd|credentials?|authorization|dsn|key|base|value))\2([ \t]*)([=:])([ \t]*(?:(?<=: )[|>][-+0-9]{0,2}[ \t]+)?)(?!["']?[A-Za-z_][A-Za-z0-9_.-]*(?:["']?:[ \t]|\())(?:"([^"\n]*)"|'([^'\n]*)'|([^\s"'`;]+))/gi;
const LINE_END = /[ \t]*(?:[\r\n]|$)/y;
const SCHEME_ALONE = /[:=][ \t]*(["']?)(?:bearer|basic)\1$/i;
const SECRET_NAME = /(?:^|_)(?:SECRET|TOKEN|PASSWORD|PASSWD|PASSPHRASE|PASS|PWD|CREDENTIALS?|AUTHORIZATION|DSN|(?:API|ACCESS|PRIVATE|AUTH|SIGNING|ENCRYPTION|MASTER|SECRET|CLIENT|ACCOUNT|SERVICE|APP|LICENSE)_?KEY)(?:_(?:BASE|VALUE))?$/;
const REFERENCE = /^(?:\$[A-Z_][A-Z0-9_]*|\$\{[A-Za-z_]\w*(?::?[-=?+][^{}\n]*)?\}|\$\([^()\n]*\)|\$?\{\{(?:[^{}\n]*\}\})?|<[^<>\n]*>|%\(\w+\)s|%\w+%)$/;
const NOT_SECRET = /^(?:(.)\1*|true|false|null|nil|none|undefined|yes|no|on|off|\d{1,9}|string|number|boolean|str|int|bytes|bool|float|any|unknown|object|[|>][-+0-9]{0,2})$/i;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.]*$/;
const PATH = /^[A-Za-z_$][\w$]*(?:\.[\w$]+)+$/;
const TOKEN_LIKE = /^[A-Za-z0-9+/=_.~-]{8,}$/;
const ACCENTED = /[\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u024f\u1e00-\u1eff]|[\u0300-\u036f]/g;
const TOKEN_START = /^[A-Za-z0-9+/=_.~-]{8,}/;
const SENTENCE_AFTER = /^[,;:!?)\]}]*[\u0080-\uffff]/;
const CALL = /^[A-Za-z_$][\w$.]*\(/;
const QUERY = /([?&#])([A-Za-z][A-Za-z0-9_.-]*)=([^&#\s"'`<>()[\]{}]+)/g;
const QUERY_NAME = /^(?:KEY|SIG|CODE)$|(?:^|_)SIGNATURE$/;
const DEFAULT = /\$\{([A-Za-z_]\w*)(:?[-=+])([^{}\n]+)\}/g;
const BLOCK_HEAD = /(?<![A-Za-z0-9_.-])([A-Za-z_][A-Za-z0-9_.-]*)["']?[ \t]*:[ \t]*(?:[!&][^\s]{0,99}[ \t]+){0,2}[|>][-+0-9]{0,2}(?:[ \t]+#[^\n\r\u2028\u2029]*)?[ \t]*(?:\r\n|[\n\r\u2028\u2029])/g;
const INDENT = /(?:[ \t]*\r?\n)*([ \t]*)/y;
const NEXT_LINE = /(?<![A-Za-z0-9_.-])([A-Za-z_][A-Za-z0-9_.-]*)(["']?[ \t]*[:=][ \t]*\r?\n[ \t\r\n]*)(["']?)([^\s"'`]{8,})\3(?=[ \t]*(?:[\r\n]|$))/g;
const COMPOUND = /^(?:\d+|(?:base|sha|oauth|utf|aes)-?\d+)(?:-[a-z]+)+$/i;
const NAME_ALONE = /^(?:[A-Za-z_][A-Za-z0-9_.-]*:|[A-Z][A-Z0-9_]*=)$/;
const ASSIGNED = /^[A-Za-z_][A-Za-z0-9_.-]*=[^=]/;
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
/** Whether `value` holds a letter and a digit, as a generated secret does and most words don't. */
const lettersAndDigits = (value) => /\d/.test(value) && /[A-Za-z]/.test(value);
/** Whether `value` is a dotted path in code. A token may hold a dot too, and part of it is a secret. */
const dotted = (value) => PATH.test(value) && redact(value) === value;
/** An identifier with no mix of letters and digits, which a generated secret would have. */
const plainIdentifier = (value) => IDENTIFIER.test(value) && !lettersAndDigits(value);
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
* login(password=hunter), and a passphrase under a camelCase key in code, which pass. A token
* that a character past ASCII follows is masked too (`accentedToken`).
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
	if (keep(value) || CALL.test(value) || dotted(value)) return match;
	if (sep === ":" && phrase(text, offset + match.length)) return TOKEN_LIKE.test(value) && lettersAndDigits(value) && !COMPOUND.test(value) ? `${head}${SECRET_MARK}${closers}` : match;
	if (config) {
		if (closers !== "" && plainIdentifier(value)) return match;
	} else if (!TOKEN_LIKE.test(value) || plainIdentifier(value)) {
		const end = accentedToken(value);
		return end === 0 ? match : `${head}${SECRET_MARK}${value.slice(end)}${closers}`;
	}
	return `${head}${SECRET_MARK}${closers}`;
}
/**
* One HIDDEN_ASSIGNMENT match, masked as an assignment is unless its value looks like a placeholder:
* it starts with a sign and doesn't mix letters and digits. Strings in code are full of those, such
* as ";Password={0}", "password=@password" or ";Password=" + password + ";".
*/
function hidden(...match) {
	const value = match[7] ?? match[8] ?? match[9] ?? "";
	return /^[A-Za-z0-9]/.test(value) || lettersAndDigits(value) ? assignment(...match) : match[0];
}
/**
* How much of `value`, a bare value in code or prose, is a token that a character past ASCII
* follows or is part of: password=abc12345é, or password=abc12345 before a full-width stop. 0 when
* none is. Accented letters count as letters, and it must mix letters and digits, so no ordinary
* word in a language with accents, such as password=réinitialisation, is taken for one.
*/
function accentedToken(value) {
	const plain = value.replace(ACCENTED, "a");
	const token = TOKEN_START.exec(plain)?.[0] ?? "";
	if (!(token.length === plain.length && plain !== value) && !SENTENCE_AFTER.test(plain.slice(token.length))) return 0;
	return keep(token) || dotted(token) || !lettersAndDigits(token) ? 0 : token.length;
}
/**
* `text` with each value that stands alone on the line after a secret's name masked, if it looks like
* one (NEXT_LINE). The scan goes on from the value when it doesn't, since the value may be a name with
* its own value below it.
*/
function nextLines(text) {
	let out = "";
	let done = 0;
	NEXT_LINE.lastIndex = 0;
	for (let match = NEXT_LINE.exec(text); match !== null; match = NEXT_LINE.exec(text)) {
		const [whole, name = "", between = "", quote = "", value = ""] = match;
		const start = match.index + name.length + between.length;
		if (!SECRET_NAME.test(snake(name)) || !secretAlone(value)) {
			NEXT_LINE.lastIndex = start;
			continue;
		}
		out += `${text.slice(done, start)}${quote}${SECRET_MARK}${quote}`;
		done = match.index + whole.length;
	}
	return out + text.slice(done);
}
/** Whether `value`, alone on a line under a secret's name, looks like a secret. */
function secretAlone(value) {
	if (!lettersAndDigits(value) || keep(value) || CALL.test(value) || dotted(value)) return false;
	const slash = value.indexOf("/");
	return !(slash !== -1 && value.lastIndexOf(".") > slash || value.includes("://") || NAME_ALONE.test(value) || ASSIGNED.test(value));
}
/**
* One AUTH_SCHEME or AUTH_NEXT_LINE match, masked if its value holds a letter and a digit. On the
* scheme's own line the value may look like a name, since a base32 token can end in one "=".
*/
function credentials(match, scheme, gap, value) {
	const name = gap.includes("\n") && NAME_ALONE.test(value);
	return lettersAndDigits(value) && !name ? `${scheme}${gap}${SECRET_MARK}` : match;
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
/** How many spaces and tabs the line that holds `offset` starts with. */
function indentAt(text, offset) {
	let start = offset;
	while (start > 0 && !"\n\r\u2028\u2029".includes(text.charAt(start - 1))) start--;
	let end = start;
	while (blank(text.charAt(end))) end++;
	return end - start;
}
/**
* `text` with the value of every YAML block scalar under a secret's name replaced by one mark. The
* value is the lines indented past the key's line, and blank lines among them. Only a line feed ends
* a line of it, so a stray carriage return doesn't end the masking. A key is at the end of its line
* and a value is read once, so the scan is linear.
*/
function blockScalars(text) {
	let out = "";
	let done = 0;
	const lines = `${text}\n`;
	BLOCK_HEAD.lastIndex = 0;
	for (let head = BLOCK_HEAD.exec(lines); head !== null; head = BLOCK_HEAD.exec(lines)) {
		if (!SECRET_NAME.test(snake(head[1] ?? ""))) continue;
		const body = BLOCK_HEAD.lastIndex;
		const outer = indentAt(text, head.index);
		let indent;
		let end = body;
		while (end < text.length) {
			INDENT.lastIndex = end;
			const blanks = INDENT.exec(text)?.[1] ?? "";
			if (INDENT.lastIndex >= text.length || blanks.length <= outer) break;
			indent ??= blanks;
			const feed = text.indexOf("\n", INDENT.lastIndex);
			end = feed === -1 ? text.length : feed + 1;
		}
		if (indent === void 0) continue;
		const ending = text.charAt(end - 1) === "\n" ? "\n" : "";
		out += `${text.slice(done, body)}${indent}${SECRET_MARK}${ending}`;
		done = end;
		BLOCK_HEAD.lastIndex = end;
	}
	return out + text.slice(done);
}
/** The developer shapes alone, without the engine's rules. */
function developerShapes(text) {
	return nextLines(blockScalars(text.replace(PEM, SECRET_MARK).replace(JWT, SECRET_MARK).replace(URL_PASSWORD, `$1${SECRET_MARK}@`).replace(QUERY, query).replace(DEFAULT, fallback))).replace(AUTH_SCHEME, credentials).replace(AUTH_NEXT_LINE, credentials).replace(ASSIGNMENT, assignment).replace(HIDDEN_ASSIGNMENT, hidden).replace(PROVIDER, SECRET_MARK);
}
/**
* `text` with the secrets masked that only the line they stand on tells. Run it before joining a
* text's lines, and `redactDeveloper` after. All else waits for the joined text, since masking a
* part of a secret here would hide the rest of it from the rule that knows the whole, such as a
* token wrapped onto the next line. So a bare value must end its line, and an Authorization scheme
* is left. A private key goes first, because its lines may start in a block scalar and end after it.
*/
function redactLines(text) {
	return nextLines(blockScalars(text.replace(PEM, SECRET_MARK))).replace(ASSIGNMENT, (...match) => {
		const [whole, , , , , , , , , bare, offset, lines] = match;
		LINE_END.lastIndex = offset + whole.length;
		return bare !== void 0 && !LINE_END.test(lines) || SCHEME_ALONE.test(whole) ? whole : assignment(...match);
	});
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

// src/pasted.ts
const MARKER_LINE = /^<(\/?)pasted_content( [^\n>]*)?>\s*$/;
/** The ID a marker line carries. An opener can carry more than its ID, such as a path. */
const markerId = (attributes = "") => /^ id="([^"]*)"/.exec(attributes)?.[1] ?? attributes.trim();
/** The marker lines of `text`, in order. */
const markerLines = (text) => text.split("\n").filter((line) => MARKER_LINE.test(line)).map((line) => line.trimEnd()).join("\n");
/**
* `text` without the marker lines around pasted text, and where that text now is. The pasted text
* is the person's own and stays. A part ends only at the close with its opener's own id. In a
* session that marks pastes, Claude Code escapes a marker line that is itself pasted
* (`<\/pasted_content`, seen on 2.1.353), so an opener or a close out of turn is unexpected: a part
* with no close runs to the end, and a close with no opener takes in all that is before it. In a
* session that marks none it escapes none either, so a pasted pair reads as Claude Code's own.
* outsideMarks finds the pair out unless the paste also copied the two line breaks before it.
*
* `text` is what stripping injected blocks left of `prompt`. A tag typed before a paste can pair
* with one inside it, and the block between them then holds a marker line. With any marker line
* gone, no part can be placed, so all of `text` is one.
*/
function takePasteMarkers(text, prompt) {
	const { text: kept, pasted } = placeParts(text);
	return markerLines(text) === markerLines(prompt) ? {
		text: kept,
		pasted
	} : {
		text: kept,
		pasted: within$1([{
			from: 0,
			to: Infinity
		}], 0, kept.length)
	};
}
/**
* The parts between marker lines, and whether any marker line is not as Claude Code writes them: it
* has no pair, or is an opener that doesn't follow two line breaks. Every opener Claude Code wrote
* in the runs of 2.1.348 to 2.1.353 did, also at the start of a prompt and right after a close.
*/
function placeParts(text) {
	const pasted = [];
	const kept = [];
	let length = 0;
	let open;
	let misplaced = false;
	const end = (from, to) => {
		if (to > from) pasted.push({
			from,
			to
		});
	};
	const lines = text.split("\n");
	for (const [at, line] of lines.entries()) {
		const marker = MARKER_LINE.exec(line);
		if (marker === null) {
			kept.push(line);
			length += line.length + 1;
			continue;
		}
		const id = markerId(marker[2]);
		if (marker[1] === "") {
			misplaced ||= open !== void 0 || at < 2 || lines[at - 1] !== "";
			open ??= {
				id,
				from: length
			};
		} else if (open === void 0) {
			misplaced = true;
			pasted.length = 0;
			end(0, length);
		} else if (open.id === id) {
			end(open.from, length);
			open = void 0;
		} else misplaced = true;
	}
	if (open !== void 0) {
		misplaced = true;
		end(open.from, length);
	}
	const joined = kept.join("\n");
	return {
		text: joined,
		pasted: within$1(pasted, 0, joined.length),
		misplaced
	};
}
/** A tag that names pasted text, however it is written: a marker line this file didn't read. */
const PASTE_TAG = /<[\s\\/]*pasted[\s_-]*content/i;
/** One line break, CRLF counting once. */
const LINE_BREAK = /\r\n|[\n\r\u2028\u2029]/g;
/**
* What of the raw `prompt` lies outside its marked parts: its length in UTF-16 units, as Claude
* Code counts a paste, its line breaks, and whether a paste tag is left that can't be taken for
* Claude Code's own: one in it, or a marker line anywhere that is misplaced. The two breaks
* Claude Code always adds before an opener are left out (measured on 2.1.353, also after breaks the
* person typed). The one it adds after a close, when what follows starts with none, can't be told
* from a typed one, so it counts.
*/
function outsideMarks(prompt) {
	const { text, pasted, misplaced } = placeParts(prompt);
	let length = 0;
	let breaks = 0;
	let tag = misplaced;
	let at = 0;
	for (const part of [...pasted, void 0]) {
		let stretch = text.slice(at, part?.from ?? text.length);
		if (part !== void 0) stretch = stretch.replace(/\n\n$/, "");
		length += stretch.length;
		breaks += stretch.match(LINE_BREAK)?.length ?? 0;
		tag ||= PASTE_TAG.test(stretch);
		at = part?.to ?? at;
	}
	return {
		length,
		breaks,
		tag
	};
}
/** `parts` cut to `from`..`to` and counted from `from`. */
function within$1(parts, from, to) {
	return parts.map((part) => ({
		from: Math.max(part.from, from) - from,
		to: Math.min(part.to, to) - from
	})).filter((part) => part.to > part.from);
}
/** `marked` cut to `from`..`to`. */
function sliceMarked(marked, from, to) {
	return {
		text: marked.text.slice(from, to),
		pasted: within$1(marked.pasted, from, to)
	};
}
/** `marked` without the white space at its ends, as `trim` takes it. */
function trimMarked(marked) {
	const from = marked.text.length - marked.text.trimStart().length;
	return sliceMarked(marked, from, Math.max(from, marked.text.trimEnd().length));
}
/**
* `rewrite` run on `marked`, for a rewrite that can only be run, not followed, such as masking
* secrets. The text is always what `rewrite` makes of the whole. Rewriting it a stretch at a time,
* cut where a part starts or ends, gives each part's new place, as long as the stretches join to
* the same text. When they don't, a secret lies across a cut, and all of the text is one part.
*/
function rewriteMarked(marked, rewrite) {
	const text = rewrite(marked.text);
	if (marked.pasted.length === 0) return {
		text,
		pasted: []
	};
	if (text === marked.text) return marked;
	const pasted = [];
	let joined = "";
	let at = 0;
	for (const part of marked.pasted) {
		joined += rewrite(marked.text.slice(at, part.from));
		const from = joined.length;
		joined += rewrite(marked.text.slice(part.from, part.to));
		if (joined.length > from) pasted.push({
			from,
			to: joined.length
		});
		at = part.to;
	}
	joined += rewrite(marked.text.slice(at));
	if (joined === text) return {
		text,
		pasted
	};
	return {
		text,
		pasted: within$1([{
			from: 0,
			to: text.length
		}], 0, text.length)
	};
}
/**
* `marked`'s parts as the server reads them: counted in characters (code points), and at most
* MAX_PASTED_PARTS, the parts with the least between them joined first.
*/
function pastedPartsOf(marked) {
	const parts = [];
	let unit = 0;
	let points = 0;
	const pointsAt = (to) => {
		while (unit < to) {
			unit += (marked.text.codePointAt(unit) ?? 0) > 65535 ? 2 : 1;
			points += 1;
		}
		return points;
	};
	for (const part of marked.pasted) {
		const from = pointsAt(part.from);
		const to = pointsAt(part.to);
		if (to > from) parts.push({
			from,
			to
		});
	}
	const extra = parts.length - 50;
	if (extra <= 0) return parts;
	const gapBefore = (at) => (parts[at]?.from ?? 0) - (parts[at - 1]?.to ?? 0);
	const joins = new Set(parts.map((_, at) => at).slice(1).sort((a, b) => gapBefore(a) - gapBefore(b)).slice(0, extra));
	const joined = [];
	parts.forEach((part, at) => {
		const before = joins.has(at) ? joined.pop() : void 0;
		joined.push({
			from: before?.from ?? part.from,
			to: part.to
		});
	});
	return joined;
}

// src/clean.ts
/** The longest text the server keeps for one turn, in characters (code points). */
const MAX_TURN_TEXT = 32e3;
/**
* Blocks removed whole, with what they hold, from prompts and replies alike: this chat's own work, and
* what others sent. A prompt that holds one of OTHERS_TAGS isn't kept, nor is its reply (capture.ts).
*/
const INJECTED = /* @__PURE__ */ new Set([
	...OTHERS_TAGS,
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
	"teammate-message",
	"agent-message",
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
/**
* The line Claude Code 2.1.353 puts before a message from another session: "Another Claude
* session sent a message:", then the `<cross-session-message>` block. It is removed only where
* that block follows it, so a person who types the sentence keeps it.
*/
const PEER_LEAD = /(^|\n)[ \t]*Another Claude session sent a message:[ \t]*(?:\r?\n[ \t]*)?(?=<cross-session-message[\s>/])/g;
/** `text` without the line that introduces a message from another session (PEER_LEAD). */
function stripPeerLead(text) {
	return text.replace(PEER_LEAD, "$1");
}
/** `text` without `<<name>>` sentinels, which Claude Code sends as prompts of its own. */
function stripSentinels(text) {
	return text.replace(/<<[A-Za-z][A-Za-z0-9_-]{0,63}>>/g, "");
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
/** A slash command with `rewrite` done to its arguments alone. They are trimmed after it. */
function withArguments(command, rewrite) {
	const lead = command.text.indexOf(" ") + 1;
	const args = trimMarked(rewriteMarked(sliceMarked(command, lead, command.text.length), rewrite));
	return {
		text: command.text.slice(0, lead) + args.text,
		pasted: args.pasted.map(({ from, to }) => ({
			from: from + lead,
			to: to + lead
		}))
	};
}
/** A slash command on one line, as it is sent. */
const oneLine = (command) => withArguments(command, (part) => part.replace(/\s+/g, " "));
/**
* A slash command on one line, with its secrets masked. Those known only by the line they stand on,
* such as a YAML value under its key, are masked before the lines are joined, and the rest after,
* once a name and its value, or a token and its end, are on one line.
*/
const maskedCommand = (command) => rewriteMarked(oneLine(withArguments(command, redactLines)), redactDeveloper);
/**
* What a person typed as a slash command, rebuilt from Claude Code's command wrapper in
* `text`, which injected blocks were already stripped from `prompt` to give. Undefined when there is no wrapper,
* and "bad" when the wrapper doesn't hold a command name.
*/
function typedCommand(text, prompt) {
	const raw = blockText(text, "command-name");
	if (raw === void 0) return void 0;
	const name = raw.trim();
	if (!COMMAND_NAME.test(name)) return "bad";
	const command = name.startsWith("/") ? name : `/${name}`;
	const args = trimMarked(takePasteMarkers(stripBlocks(blockText(text, "command-args") ?? "", COMMAND_TAGS), prompt));
	if (args.text.length === 0) return {
		text: command,
		pasted: []
	};
	const lead = `${command} `;
	return {
		text: `${lead}${args.text}`,
		pasted: args.pasted.map(({ from, to }) => ({
			from: from + lead.length,
			to: to + lead.length
		})),
		command: true
	};
}
/** stripInjected, with which parts of what is left were pasted. */
function stripInjectedMarked(text) {
	const stripped = stripSentinels(stripBlocks(stripPeerLead(text), INJECTED));
	const command = typedCommand(stripped, text);
	if (command === "bad") return void 0;
	if (command !== void 0) return command;
	return trimMarked(takePasteMarkers(stripBlocks(stripped, COMMAND_TAGS), text));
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
/**
* A run of Claude Code's placeholders for a pasted image, "[Image #2]", each with one space after
* it, so the words either side stay one space apart. Each starts with a fixed `[` and nothing in
* one can start the next, so the scan is linear.
*/
const IMAGE_PLACEHOLDERS = /(?:\[Image #\d{1,9}\][ \t]?)+/g;
/**
* `text` without Claude Code's image placeholders (IMAGE_PLACEHOLDERS). A run with a word against
* each side leaves one space, so "see[Image #1]here" reads "see here", not "seehere".
*/
function stripImagePlaceholders(text) {
	return text.replace(IMAGE_PLACEHOLDERS, (run, at) => {
		const before = text[at - 1];
		const after = text[at + run.length];
		return before === void 0 || after === void 0 || /\s/.test(before) || /\s/.test(after) ? "" : " ";
	});
}
/** Whether `text` says nothing: no letter or digit in any script. */
function trivial(text) {
	return !/[\p{L}\p{N}]/u.test(text);
}
/** Cleans one side of a turn: what to spool, or why it is skipped. */
function clean(text, role = "user") {
	const injectedOut = stripInjectedMarked(text);
	if (injectedOut === void 0) return { kind: "injected" };
	const own = role === "user" ? trimMarked(rewriteMarked(injectedOut, stripImagePlaceholders)) : injectedOut;
	const stripped = own.text;
	if (role === "user" && (text.trimStart().startsWith("<<") || wrapped(stripped))) return { kind: "injected" };
	const { command } = injectedOut;
	if (mostlySecret(stripped) || command && mostlySecret(oneLine(own).text)) return { kind: "secret" };
	const marked = trimMarked(command ? maskedCommand(own) : rewriteMarked(own, redactDeveloper));
	const masked = marked.text;
	if (trivial(masked.replaceAll("[secret]", ""))) return { kind: "empty" };
	const cut = truncate(masked);
	const pasted = pastedPartsOf(sliceMarked(marked, 0, cut.text.length));
	return {
		kind: "keep",
		text: cut.text,
		truncated: cut.truncated,
		...role === "user" && pasted.length > 0 ? { pasted } : {}
	};
}

// src/agent-process.ts
const PS_TIMEOUT_MS = 500;
/** Setup alone asks of every process, once. */
const PS_ALL_TIMEOUT_MS = 5e3;
const PID = /^[1-9]\d{0,9}$/;
const LSTART = /^\w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4}$/;
/** One field of one process. macOS answers for one in 2 ms, and reads every process for two (58 ms). */
function said(ps, field, of) {
	return execFileSync(ps, [
		"-o",
		`${field}=`,
		"-p",
		of
	], {
		encoding: "utf8",
		env: {
			LC_ALL: "C",
			TZ: "UTC"
		},
		stdio: [
			"ignore",
			"pipe",
			"ignore"
		],
		timeout: PS_TIMEOUT_MS,
		killSignal: "SIGKILL"
	}).trim();
}
/** A shell by its name or path. A login shell's name starts with a hyphen. */
const SHELL = /^(?:.*\/|-)?(?:sh|ash|bash|dash|fish|ksh|zsh)$/;
/** More shells than anything runs a program through. Past them nobody can say. */
const MAX_SHELLS = 16;
/**
* The process that ran this program, for one Claude Code runs without naming itself, as it does the
* tools' headers helper: the nearest process above it that isn't a shell. Some shells stay for a
* single command and some don't, and a shell's start would pass for a new Claude Code's. Claude Code
* runs the helper through one `/bin/sh` (seen on macOS, 2.1.358), and a person's setup may add more.
* "unclear" is one that can't be found, where undefined means `ps` couldn't be asked, as on Windows.
*/
function callerPid(ps = "/bin/ps", parent = String(process.ppid)) {
	let name;
	try {
		name = said(ps, "comm", parent);
	} catch {
		return;
	}
	if (name === "") return void 0;
	try {
		let at = parent;
		for (let shells = 0; SHELL.test(name); shells += 1) {
			at = said(ps, "ppid", at);
			if (shells === MAX_SHELLS || !PID.test(at)) return "unclear";
			name = said(ps, "comm", at);
		}
		return name === "" ? "unclear" : at;
	} catch {
		return "unclear";
	}
}
/**
* When each process that started later than `now` did, in milliseconds: the clock was set back since.
* None where `ps` can't say.
*/
function startedAhead(now, ps = "/bin/ps") {
	try {
		const starts = execFileSync(ps, ["-axo", "lstart="], {
			encoding: "utf8",
			env: {
				LC_ALL: "C",
				TZ: "UTC"
			},
			stdio: [
				"ignore",
				"pipe",
				"ignore"
			],
			timeout: PS_ALL_TIMEOUT_MS,
			killSignal: "SIGKILL"
		}).split("\n").map((line) => line.trim()).filter((line) => LSTART.test(line)).map((line) => Date.parse(`${line} UTC`)).filter((at) => at > now);
		return [...new Set(starts)];
	} catch {
		return [];
	}
}
/** When `pid` started, in milliseconds. */
function startOf(ps, pid) {
	const started = said(ps, "lstart", pid);
	const at = LSTART.test(started) ? Date.parse(`${started} UTC`) : NaN;
	return Number.isNaN(at) ? void 0 : at;
}
/** Whether `pid` runs this program: its parent, its parent's own, or one with only shells between. */
function runsThis(ps, pid) {
	const parent = String(process.ppid);
	return parent === pid || said(ps, "ppid", parent) === pid || callerPid(ps, parent) === pid;
}
/**
* When `pid` started, in milliseconds, or undefined unless it is known to run this hook. `ps` is
* set only by tests.
*/
function agentStartedAt(pid, ps = "/bin/ps") {
	if (pid === void 0 || !PID.test(pid)) return void 0;
	try {
		if (!runsThis(ps, pid)) return void 0;
		return startOf(ps, pid);
	} catch {
		return;
	}
}

// src/agent-setup.ts
/** Brings the tools' connection up to date in a session already open. */
const RECONNECT_COMMAND = "/mcp reconnect plugin:metaphor:metaphor";
/** Ends a sign-in Claude Code itself made from `/mcp`, before setup. */
const LOGOUT_COMMAND = "claude mcp logout plugin:metaphor:metaphor";
/** A new sign-in is for the window it was made in and those started after it. */
const RESTART_OTHERS = "Restart any other Claude Code window that is open. Until then it recalls and saves nothing.";
/** The same where the memory tools can't tell which windows started after setup. */
const RESTART_OTHERS_FIRST = "Restart any other Claude Code window before anyone uses it. Until then its memory tools use this sign-in.";
/** Said where Claude Code may hold a sign-in of its own, which setup neither uses nor can end. */
const OLD_TOOLS_SIGN_IN = `If anyone signed in through /mcp on this computer before, end that sign-in too: run ${LOGOUT_COMMAND} in a terminal.`;
/** Said by `off` where the memory tools may use a sign-in Claude Code made from `/mcp`. */
const CLAUDES_SIGN_IN = `The memory tools may still be signed in through /mcp. To sign them out, run ${LOGOUT_COMMAND} in a terminal.`;
const CLAUDE_CODE_SETUP = {
	command: "/metaphor:setup",
	offered: setupOffered,
	startUsing: ({ tools, here, everywhere }) => ({
		same: !tools ? "" : here ? ` To use the memory tools in this session, run ${RECONNECT_COMMAND}.` : " To use the memory tools in this window, restart Claude Code.",
		next: everywhere ? RESTART_OTHERS_FIRST : RESTART_OTHERS
	}),
	endOld: OLD_TOOLS_SIGN_IN,
	oldMayServe: CLAUDES_SIGN_IN
};

// src/attended.ts
/** The variables Claude Code sets, named above. */
const SET = [
	"CLAUDE_CODE_ENTRYPOINT",
	"CLAUDE_CODE_SESSION_ATTENDED",
	"CLAUDE_JOB_DIR"
];
/** The entry points that are a person at an interactive session. */
const INTERACTIVE_ENTRYPOINTS = /* @__PURE__ */ new Set(["cli", "claude-vscode"]);
/** Whether a person is at this run. All three variables in the header must say so. */
function attended(env) {
	const entrypoint = env.CLAUDE_CODE_ENTRYPOINT;
	return entrypoint !== void 0 && INTERACTIVE_ENTRYPOINTS.has(entrypoint) && env.CLAUDE_CODE_SESSION_ATTENDED === "1" && env.CLAUDE_JOB_DIR === void 0;
}
/**
* Whether a person may read what a command started with `env` prints: one is at the run, or Claude
* Code didn't start it, as when they run it in a terminal of their own.
*/
function mayBeRead(env) {
	return attended(env) || SET.every((name) => env[name] === void 0);
}

// src/paste-marks.ts
/** The longest paste Claude Code leaves unmarked, in UTF-16 units and in line breaks. */
const MAX_UNMARKED = 800;
const MAX_UNMARKED_BREAKS = 2;
/** The oldest Claude Code that was seen to mark pastes. */
const FIRST_MARKING = [
	2,
	1,
	348
];
const AGENT = /^claude-code_(\d{1,6})-(\d{1,6})-(\d{1,6})(?:_[a-z_-]*)?$/;
/**
* Whether the pastes in a prompt were marked by the Claude Code that set `env`. `prompt` is the
* cleaned text and `raw` the prompt as Claude Code gave it.
*/
function marksPastes(env, prompt, raw) {
	if (env.CLAUDE_CODE_ENTRYPOINT !== "cli" || prompt.startsWith("/")) return false;
	const version = AGENT.exec(env.AI_AGENT ?? "")?.slice(1).map(Number);
	if (version === void 0) return false;
	for (const [at, first] of FIRST_MARKING.entries()) {
		const part = version[at] ?? 0;
		if (part > first) break;
		if (part < first) return false;
	}
	const { length, breaks, tag } = outsideMarks(raw);
	return length <= 800 && breaks <= 2 && !tag;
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
	newChat: "Type /clear or start a new chat",
	attended,
	agentStarted: (env) => agentStartedAt(env.CLAUDE_PID),
	startedAhead: (now) => startedAhead(now),
	setup: CLAUDE_CODE_SETUP,
	marksPastes,
	promptsShareTurn: true
};
let current = CLAUDE_CODE;
/** The host this process serves. */
function host() {
	return current;
}
/** The host's setup. Only code that runs where there is one may ask. */
function agentSetup() {
	const { setup, agent } = current;
	if (setup === void 0) throw new Error(`The plugin for ${agent} has no setup`);
	return setup;
}
/** Names the host for the rest of this process. Entry points call it first. */
function useHost(next) {
	current = next;
}

// src/policy.ts
/** The controls file, in the plugin's data directory. */
const CONFIG_FILE = "capture.json";
/** Recall's own setting: whether it is on. */
const RECALL_CONFIG_FILE = "recall.json";
/** A file that turns capture off for its directory and everything below it. */
const REPO_OPT_OUT = join(".metaphor", "no-capture");
const NO_EXCLUSIONS = {
	pausedUntil: void 0,
	pausedSession: void 0,
	deny: [],
	allow: []
};
/** No controls file: off, with nothing excluded. */
const ABSENT = {
	on: false,
	exclusions: NO_EXCLUSIONS
};
/** A file that can't be read as controls: off, with everything excluded. */
const UNREADABLE$1 = {
	on: false,
	exclusions: void 0
};
/** The most entries one list may hold, and the longest entry. Beyond them it can't be read. */
const MAX_LIST = 500;
const MAX_ENTRY = 1024;
/** The latest time a pause may end: the latest a Date holds, so it can always be said. */
const MAX_TIME = 864e13;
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
/** The controls `text` holds, or UNREADABLE when it is not exactly a controls file. */
function controlsOf(text) {
	let raw;
	try {
		raw = JSON.parse(text);
	} catch {
		return UNREADABLE$1;
	}
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return UNREADABLE$1;
	const read = (name) => Object.hasOwn(raw, name) ? Reflect.get(raw, name) : void 0;
	if (Object.keys(raw).some((key) => !CONFIG_KEYS.has(key))) return UNREADABLE$1;
	const on = read("on");
	const pausedUntil = read("paused_until");
	const pausedSession = read("paused_session");
	const deny = list(read("deny"));
	const allow = list(read("allow"));
	if (on !== void 0 && typeof on !== "boolean") return UNREADABLE$1;
	if (pausedUntil !== void 0 && !(typeof pausedUntil === "number" && pausedUntil >= 0 && pausedUntil <= MAX_TIME)) return UNREADABLE$1;
	if (pausedSession !== void 0 && typeof pausedSession !== "string") return UNREADABLE$1;
	if (deny === void 0 || allow === void 0) return UNREADABLE$1;
	return {
		on: on === true,
		exclusions: {
			pausedUntil,
			pausedSession,
			deny,
			allow
		}
	};
}
/**
* Present once capture is turned off, until `allow` turns it on. Written before the controls
* file, so an off holds when that file can't be written: hooks spool nothing, and a send
* already running stops at its next turn, though the file may still say on.
*/
const OFF_FILE = "capture-off";
/**
* The controls in `dataDir`: ABSENT with no file, UNREADABLE when it can't be read. Off, with
* the file's pause and lists, while OFF_FILE is present.
*/
function readControls(dataDir) {
	const path = join(dataDir, CONFIG_FILE);
	let text;
	try {
		text = readFileSync(path, "utf8");
	} catch (error) {
		return error instanceof Error && Reflect.get(error, "code") === "ENOENT" && !isLink(path) ? ABSENT : UNREADABLE$1;
	}
	const controls = controlsOf(text);
	return controls.on && turnedOff(dataDir) ? {
		on: false,
		exclusions: controls.exclusions
	} : controls;
}
/**
* Whether capture was turned off by an off, the server's included. A controls file that can't be read,
* or is gone, stops capture too, but nobody asked for that: people edit the file by hand.
*/
function turnedOff(dataDir) {
	return existsSync(join(dataDir, OFF_FILE));
}
/**
* Whether what waits must be deleted: capture is off, and not only for a controls file that can't be
* read just now, as one an editor has half saved. That stops capture and keeps what waits.
*/
const isOff = (dataDir, controls) => !controls.on && (controls.exclusions !== void 0 || turnedOff(dataDir));
/** Whether `path` is a link. One whose target is missing is a file that can't be read. */
function isLink(path) {
	try {
		return lstatSync(path).isSymbolicLink();
	} catch {
		return false;
	}
}
/**
* Present while a capture grant is kept. The grant store writes and deletes it with the grant,
* so a hook can tell whether anyone is signed in without opening the keychain.
*/
const SIGNED_IN_FILE = "sign-in";
/** The name earlier versions use. A new sign-in or an off removes it, and nothing here writes it. */
const OLDER_SIGNED_IN_FILE = "signed-in";
/** Capture's grant, where there is no keychain to keep it in. */
const GRANT_FILE = "grant.json";
/** Whether any of `names` is a file in `dataDir`. */
const anyFile = (dataDir, names) => names.some((name) => {
	try {
		return lstatSync(join(dataDir, name)).isFile();
	} catch {
		return false;
	}
});
/**
* Whether a use is noted as signed in. An earlier version's note counts only beside the grant file it
* kept in this folder: what it kept in the keychain is never used (GrantStore).
*/
const noted = (dataDir, note, older, grantFile) => anyFile(dataDir, [note]) || anyFile(dataDir, [older]) && anyFile(dataDir, [grantFile]);
/** Whether a capture grant is kept. With none, nothing is spooled: no token, no capture. */
const signedIn = (dataDir) => noted(dataDir, SIGNED_IN_FILE, OLDER_SIGNED_IN_FILE, GRANT_FILE);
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
/**
* Runs git in `root` as a child the caller awaits, killed at GIT_TIMEOUT_MS or once `signal`
* ends. Answers git's exit status with its output; rejects when it was killed or couldn't start.
*/
function gitWithoutBlocking(root, args, signal) {
	return new Promise((answer, fail) => {
		execFile("git", [
			"-C",
			root,
			...args
		], {
			encoding: "utf8",
			env: gitEnv(),
			timeout: GIT_TIMEOUT_MS,
			killSignal: "SIGKILL",
			maxBuffer: 1048576,
			signal
		}, (error, out) => {
			if (error === null) answer({
				status: 0,
				out
			});
			else if (typeof error.code === "number" && error.killed !== true) answer({
				status: error.code,
				out: ""
			});
			else fail(error);
		}).stdin?.end();
	});
}
/**
* What remotesOf answers, read without blocking this process: for a host whose hooks run inside
* the agent's own process (Host.remotes). Undefined when git fails, times out or is cut off by
* `signal`, which kills it.
*/
async function readRemotes(root, signal) {
	if (signal.aborted) return void 0;
	try {
		const listed = await gitWithoutBlocking(root, LISTED, signal);
		if (listed.status !== 0) return void 0;
		const written = await gitWithoutBlocking(root, WRITTEN, signal);
		if (written.status !== 0 && written.status !== 1) return void 0;
		return remotesIn(listed.out, written.out);
	} catch {
		return;
	}
}
/** The folder whose remotes decide a turn in `cwdPath`: the top of its repo, as denied() finds it. */
function remotesRootOf(cwdPath) {
	return repoRoot(real(cwdPath));
}
/** Whether an entry names a remote, so a repo's remotes are read to decide a turn. */
function remotesNeeded(exclusions) {
	if (exclusions === void 0) return false;
	return [...exclusions.deny, ...exclusions.allow].some((entry) => !isPathEntry(entry));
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
function denied(cwdPath, exclusions, homePath, platform = process.platform) {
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
	if (remotesNeeded(exclusions)) {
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
	if (exclusions.deny.some(matches)) return true;
	if (exclusions.allow.length === 0) return false;
	return !exclusions.allow.some(matches);
}
/**
* The environment variable that keeps a session's turns out of capture: `METAPHOR_CAPTURE=off`.
* Hooks inherit the session's environment, so a person or a script that starts Claude Code with
* it set captures nothing from that session. Only capture reads it, here in decide(): recall and
* the `remember` tool keep working. Any other value, or none, leaves capture as the controls say.
*/
const CAPTURE_ENV = "METAPHOR_CAPTURE";
/** Whether the session's environment turns capture off (CAPTURE_ENV). */
function captureEnvOff(env) {
	return env[CAPTURE_ENV]?.trim().toLowerCase() === "off";
}
/**
* Why the person's exclusions keep `where` out, or undefined when they don't. Capture and recall
* both ask this, whether capture is on or off.
*/
function excluded(exclusions, where, home, now, platform = process.platform) {
	if (exclusions === void 0) return "denied";
	if (exclusions.pausedUntil !== void 0 && now < exclusions.pausedUntil) return "paused";
	if (exclusions.pausedSession !== void 0 && exclusions.pausedSession === where.session) return "paused";
	if (where.cwd === void 0 || !isAbsolute(where.cwd)) return "denied";
	return denied(where.cwd, exclusions, home, platform) ? "denied" : void 0;
}
/**
* Whether a turn spooled earlier may still be sent, under the pause and lists as they stand now.
* A turn that doesn't say where it came from is held while any of them could apply to it. So is
* one whose folder is gone: moved or renamed, its old path says nothing of what now covers it.
*/
function stillAllowed(exclusions, from, home, now) {
	const { session, cwd } = from;
	if (session === void 0 || cwd === void 0) {
		const { pausedUntil, pausedSession, deny, allow } = exclusions;
		return !(pausedUntil !== void 0 && now < pausedUntil || pausedSession !== void 0) && deny.length === 0 && allow.length === 0;
	}
	if (!existsSync(cwd)) return false;
	return excluded(exclusions, {
		session,
		cwd
	}, home, now) === void 0;
}
/** Whether to capture a turn at `where`, or why it is skipped. */
function decide(where, controls, env, home, now, platform = process.platform) {
	if (!controls.on) return {
		capture: false,
		skip: "off"
	};
	if (captureEnvOff(env)) return {
		capture: false,
		skip: "paused"
	};
	if (!host().attended(env)) return {
		capture: false,
		skip: "headless"
	};
	if (where.subagent) return {
		capture: false,
		skip: "subagent"
	};
	const skip = excluded(controls.exclusions, where, home, now, platform);
	return skip === void 0 ? { capture: true } : {
		capture: false,
		skip
	};
}

// src/signed-in-since.ts
const SINCE_FILE = "signed-in-since.json";
/** Each chat's tie: a file named by a hash of the chat's ID, which holds its sign-in's mark. */
const CHATS_DIR = "chats";
/** The mark of each first sign-in that was never kept, one on a line. */
const NOT_KEPT_FILE = "signed-in-not-kept";
/** A tie this old is dropped. The chat then counts as one with none. */
const TIE_MAX_AGE_MS = 31536e6;
const isNumbers = (value) => Array.isArray(value) && value.every((each) => typeof each === "number");
function markOf(raw) {
	if (typeof raw !== "object" || raw === null) return void 0;
	const id = Reflect.get(raw, "id");
	const from = Reflect.get(raw, "from");
	const first = Reflect.get(raw, "first");
	const at = Reflect.get(raw, "at");
	const client = Reflect.get(raw, "client");
	const pid = Reflect.get(raw, "pid");
	const started = Reflect.get(raw, "started");
	const sessions = Reflect.get(raw, "sessions");
	const ahead = Reflect.get(raw, "ahead");
	if (ahead !== void 0 && !isNumbers(ahead)) return void 0;
	if (typeof id !== "string" || id.length === 0) return void 0;
	if (from !== void 0 && from !== "allow") return void 0;
	if (first !== void 0 && first !== true) return void 0;
	if (typeof at !== "number" || !Number.isSafeInteger(at) || at < 0) return void 0;
	if (typeof client !== "string" || client.length === 0) return void 0;
	if (!Array.isArray(sessions)) return void 0;
	if (pid !== void 0 || started !== void 0) {
		if (typeof pid !== "string" || typeof started !== "number") return void 0;
	}
	return {
		id,
		...from === void 0 ? {} : { from },
		...first === void 0 ? {} : { first },
		at,
		client,
		...typeof pid === "string" && typeof started === "number" ? {
			pid,
			started
		} : {},
		...ahead === void 0 ? {} : { ahead },
		sessions: sessions.filter((each) => typeof each === "string")
	};
}
function read(dataDir) {
	const path = join(dataDir, SINCE_FILE);
	try {
		if (!lstatSync(path).isFile()) return "unreadable";
		return markOf(JSON.parse(readFileSync(path, "utf8"))) ?? "unreadable";
	} catch (error) {
		return (error instanceof Error ? Reflect.get(error, "code") : void 0) === "ENOENT" ? "none" : "unreadable";
	}
}
const write = (dataDir, mark) => writeAtomic(join(dataDir, SINCE_FILE), JSON.stringify(mark));
/** The mark's ID, undefined when no page signed anyone in here, or "unreadable". */
function signInMark(dataDir) {
	const mark = read(dataDir);
	if (mark === "none") return void 0;
	return mark === "unreadable" ? mark : mark.id;
}
/** Which page the sign-in kept now came from: setup's, for everything, or `allow`'s. */
function markedBy(dataDir) {
	const mark = read(dataDir);
	return typeof mark === "string" ? mark : mark.from ?? "setup";
}
/** The sign-in kept now: its mark's ID and its client. */
function signInOf(dataDir) {
	const mark = read(dataDir);
	return typeof mark === "string" ? mark : {
		id: mark.id,
		client: mark.client
	};
}
/** Whether a grant of `client` may be used here: any may until setup has run, then its own alone. */
function mayUseClient(dataDir, client) {
	const now = signInOf(dataDir);
	if (now === "unreadable") return now;
	return now === "none" || now.client === client;
}
/** When the sign-in marked now was marked, undefined with no mark that can be read. */
function markedAt(dataDir) {
	const mark = read(dataDir);
	return typeof mark === "string" ? void 0 : mark.at;
}
/** The marks that noteNotKept noted. A note that can't be read names none, which keeps chats quiet. */
function notKept(dataDir) {
	const path = join(dataDir, NOT_KEPT_FILE);
	try {
		if (!lstatSync(path).isFile()) return /* @__PURE__ */ new Set();
		return new Set(readFileSync(path, "utf8").split("\n"));
	} catch {
		return /* @__PURE__ */ new Set();
	}
}
const tieFile = (dataDir, session) => join(dataDir, CHATS_DIR, createHash("sha256").update(session).digest("hex"));
/**
* The mark of the sign-in `session` is tied to, or "none", as where that sign-in was never kept. A tie
* that can't be read is to no sign-in.
*/
function tieOf(dataDir, session) {
	const path = tieFile(dataDir, session);
	try {
		if (!lstatSync(path).isFile()) return "unreadable";
		const mark = readFileSync(path, "utf8");
		return notKept(dataDir).has(mark) ? "none" : mark;
	} catch (error) {
		return (error instanceof Error ? Reflect.get(error, "code") : void 0) === "ENOENT" ? "none" : "unreadable";
	}
}
function tie(dataDir, session, mark) {
	mkdirSync(join(dataDir, CHATS_DIR), {
		recursive: true,
		mode: 448
	});
	writeAtomic(tieFile(dataDir, session), mark);
}
/** The name of each tie's file, or "unreadable" where their folder can't be listed. */
function tieNames(dataDir) {
	try {
		return readdirSync(join(dataDir, CHATS_DIR));
	} catch (error) {
		return (error instanceof Error ? Reflect.get(error, "code") : void 0) === "ENOENT" ? [] : "unreadable";
	}
}
/**
* Whether a tie is kept, which tells of a sign-in whose mark is gone. So does a folder that can't be
* read. A tie to a sign-in that was never kept tells of none.
*/
const hasTies = (dataDir) => {
	const names = tieNames(dataDir);
	if (names === "unreadable") return true;
	const failed = notKept(dataDir);
	if (failed.size === 0) return names.length > 0;
	return names.some((name) => {
		try {
			return !failed.has(readFileSync(join(dataDir, CHATS_DIR, name), "utf8"));
		} catch {
			return true;
		}
	});
};
/** Whether a sign-in is marked, other than one that was never kept. */
const hasMark = (dataDir) => {
	const mark = read(dataDir);
	return mark !== "none" && (mark === "unreadable" || !notKept(dataDir).has(mark.id));
};
/** What stands where the ties' folder goes: that folder, nothing, or something else. */
function tiesFolder(dataDir) {
	const path = join(dataDir, CHATS_DIR);
	if (lstatSync(path, { throwIfNoEntry: false }) === void 0) return "none";
	return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true ? "folder" : "damaged";
}
/**
* Makes room for a new sign-in's ties: takes away what stands in their folder's place, and what isn't
* a file where `session`'s own goes. Every other tie that can't be read stays, and keeps its chat
* quiet. A chat whose tie went with the folder has none, and is quiet too: this is never the first
* sign-in here (hasTies).
*/
function mendTies(dataDir, session) {
	if (tiesFolder(dataDir) === "damaged") rmSync(join(dataDir, CHATS_DIR), { force: true });
	if (session === void 0) return;
	const path = tieFile(dataDir, session);
	if (lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true) rmSync(path, {
		recursive: true,
		force: true
	});
}
/** What every sign-in leaves, also one made before there were marks and ended since. */
const SETTINGS = [CONFIG_FILE, RECALL_CONFIG_FILE];
/** Whether anything here tells that someone has signed in on this computer. */
const signedInBefore = (dataDir) => hasMark(dataDir) || SETTINGS.some((name) => lstatSync(join(dataDir, name), { throwIfNoEntry: false }) !== void 0) || hasTies(dataDir);
function pruneTies(dataDir, now) {
	const names = tieNames(dataDir);
	if (names === "unreadable") return;
	for (const name of names) {
		const path = join(dataDir, CHATS_DIR, name);
		const found = lstatSync(path, { throwIfNoEntry: false });
		if (found?.isFile() && now - found.mtimeMs > 31536e6) rmSync(path, { force: true });
	}
}
/**
* Marks a new sign-in, before any of it is kept. A first one too: nobody can tell here whether the
* sessions already open are the same person's. `replaces` says that it takes the place of one kept.
*/
function markSignIn(dataDir, now, client, by, from, replaces = false) {
	const id = randomUUID();
	if (from === "allow") {
		const first = !replaces && !signedInBefore(dataDir);
		const { session } = by;
		const was = session === void 0 ? void 0 : tieOf(dataDir, session);
		mendTies(dataDir, session);
		pruneTies(dataDir, now);
		if (session !== void 0) tie(dataDir, session, id);
		try {
			write(dataDir, {
				id,
				from,
				...first ? { first } : {},
				at: now,
				client,
				sessions: []
			});
		} catch (error) {
			if (session !== void 0 && was === "none") rmSync(tieFile(dataDir, session), { force: true });
			else if (session !== void 0 && was !== void 0 && was !== "unreadable") tie(dataDir, session, was);
			throw error;
		}
		return;
	}
	const pid = by.env?.CLAUDE_PID;
	const started = by.env === void 0 ? void 0 : host().agentStarted?.(by.env);
	const ahead = host().startedAhead?.(now) ?? [];
	write(dataDir, {
		id,
		at: now,
		client,
		...pid === void 0 || started === void 0 ? {} : {
			pid,
			started
		},
		...ahead.length === 0 ? {} : { ahead },
		sessions: by.session === void 0 ? [] : [by.session]
	});
}
/**
* Notes that the first sign-in, marked `id`, was never kept: no one has signed in here yet, so the next
* sign-in is the first, and a chat tied to this one is free to use it. Any other mark is left out. Run
* only once none of its grants is kept. It only adds a line, so it does no harm however late it runs.
*/
function noteNotKept(dataDir, id) {
	const mark = read(dataDir);
	if (typeof mark === "string" || mark.id !== id || mark.first !== true) return;
	addLine(dataDir, NOT_KEPT_FILE, id);
}
const startedSince = (mark, started) => started !== void 0 && started >= mark.at && mark.ahead?.includes(started) !== true;
/**
* Whether what is typed in `session`, in the agent `env` names, may use the sign-in kept now.
* `began` is when the chat was made, for an agent that says so, such as OpenCode.
*/
function mayUseSignIn(dataDir, session, env, began) {
	const mark = read(dataDir);
	if (mark === "none") return true;
	if (mark === "unreadable") return false;
	if (mark.from === "allow") return tieOf(dataDir, session) === mark.id || began !== void 0 && began > mark.at;
	const { onlyStartedSince } = host();
	if (onlyStartedSince !== void 0) return startedSince(mark, onlyStartedSince());
	const started = host().agentStarted?.(env);
	if (started === void 0) return mark.sessions.includes(session);
	if (startedSince(mark, started)) return true;
	if (mark.started === void 0) return mark.sessions.includes(session);
	return mark.pid === env.CLAUDE_PID && mark.started === started;
}
/**
* Whether the agent `env` names may use the memory tools' sign-in kept now. Claude Code doesn't
* tell the tools' helper which session asks, so where neither setup nor the helper can say when its
* agent started (Windows) every agent is let in: kept out, the tools would never work there. Where
* setup could, an agent whose start can't be read is kept out. Where only the helper can, setup's
* own window can't be told from one open before it, and both are kept out.
*
* After `allow`, none is let in: its page signs in no tools here. With no mark, none either: only
* setup keeps a tools sign-in, so its mark was deleted, as with the data folder of a plugin that was
* removed, and the keychain can't say whose it is.
*/
function mayUseTools(dataDir, env) {
	const mark = read(dataDir);
	if (typeof mark === "string" || mark.from === "allow") return false;
	const { onlyStartedSince } = host();
	if (onlyStartedSince !== void 0) return startedSince(mark, onlyStartedSince());
	const started = host().agentStarted?.(env);
	if (started === void 0) return mark.started === void 0;
	return startedSince(mark, started) || mark.pid === env.CLAUDE_PID && mark.started === started;
}
/** Whether mayUseTools lets in every window whose start it can't tell, as setup couldn't its own. */
function toolsServeAll(dataDir) {
	if (host().onlyStartedSince !== void 0) return false;
	const mark = read(dataDir);
	return typeof mark !== "string" && mark.from === void 0 && mark.started === void 0;
}
/**
* Ties a chat to the sign-in `allow` keeps now, unless it is tied to one already. One that is `old`,
* resumed or forked, is tied only to the first sign-in made here: after another, nobody can tell
* under whose it began. `began` is when the hook that says so started: one that was running before
* they signed in tells of a chat from before.
*
* An agent also resumes chats by itself, as after an update, and its hook doesn't say so: that can't
* move a chat with a tie. Nor does it name the chat a fork was made from, so a fork has no tie.
*/
function tieChat(dataDir, session, began, old = false) {
	const mark = read(dataDir);
	if (typeof mark === "string" || mark.from !== "allow" || began <= mark.at) return;
	if (old && mark.first !== true) return;
	if (tieOf(dataDir, session) !== "none") return;
	tie(dataDir, session, mark.id);
}
/**
* Ties a chat with no tie to the sign-in marked `under`, as the person asks from it with `allow`. One
* tied to another sign-in keeps that. Returns whether it did.
*/
function joinChat(dataDir, session, under) {
	const mark = read(dataDir);
	if (typeof mark === "string" || mark.from !== "allow" || mark.id !== under) return false;
	if (tieOf(dataDir, session) !== "none") return false;
	tie(dataDir, session, under);
	return true;
}
/** When this process started: a hook's, just after what it tells of. */
const processStart = () => Math.floor(performance.timeOrigin);
/**
* Whether a "startup" comes from an agent that was running as `allow` signed someone in. Claude Code
* also runs this hook for a plugin it loads into an open session, so the chat may be from before. Where
* no one can say when the agent started (Windows), it counts as a new chat.
*/
function joinedLate(dataDir, source, env) {
	const mark = read(dataDir);
	if (source !== "startup" || typeof mark === "string" || mark.from !== "allow") return false;
	const started = host().agentStarted?.(env);
	return started !== void 0 && started <= mark.at;
}
/**
* What the start of a session, told by a hook that began at `began`, means for the sign-in kept now.
* `kept` says whether one is kept, or on its way in (token-store.ts signInKept). A chat begun while
* nobody is signed in is no one's: tied to the last sign-in, `allow` run in it later couldn't let it
* in.
*/
function noteBegun(dataDir, start, env, began, kept) {
	const { session, source } = start;
	if (kept && source !== "compact" && source !== "other" && !joinedLate(dataDir, source, env)) tieChat(dataDir, session, began, source === "resume" || source === "fork");
	if (source === "startup") noteNewSession(dataDir, session, env);
}
/**
* Notes a session that starts as a new one after setup, where the agent's own start isn't known. Two
* that start at once may lose one of the notes: that session stays quiet until it is started again.
*/
function noteNewSession(dataDir, session, env) {
	const first = read(dataDir);
	if (typeof first === "string" || first.from === "allow") return;
	if (host().agentStarted?.(env) !== void 0) return;
	const mark = read(dataDir);
	if (typeof mark === "string" || mark.id !== first.id || mark.sessions.includes(session)) return;
	write(dataDir, {
		...mark,
		sessions: [...mark.sessions, session].slice(-200)
	});
}

// src/ledger.ts
const LEDGER_DIR = "sessions";
/** A ledger not written for this long is deleted. */
const LEDGER_MAX_AGE_MS = 2592e6;
/** One ledger stops growing here: about 17,000 turns. Keys past it can't be forgotten by session. */
const MAX_LEDGER_BYTES = 3145728;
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
const digest = (text) => createHash("sha256").update(text, "utf8").digest("hex");
/** The end of the name of each ledger kept under the sign-in `under`, setup's mark. */
const endOf = (under) => under === void 0 ? ".log" : `.${digest(under).slice(0, 16)}.log`;
const hashOf = (session) => typeof session === "string" ? digest(session) : session.hash;
/** Whether `kept` is the session `session`, by its ID or its hash. */
function sameSession(session, kept) {
	return digest(session) === hashOf(kept);
}
const fileOf = (session, under) => `${hashOf(session)}${endOf(under)}`;
/** A ledger's name: its session's hash, then what endOf gives. */
const NAME = /^[0-9a-f]{64}((?:\.[0-9a-f]{16})?\.log)(?:\.taking)?$/;
/** Notes that `session` spooled the turn `key`, typed under the sign-in `under`. */
function record(dataDir, session, key, under) {
	append(dataDir, session, key, under);
}
const TOLD = "told ";
/**
* Notes that the person had been told before they sent the prompt `key`. False when it can't be
* written: the turn then goes without the fields, and is still kept.
*/
function recordTold(dataDir, session, key) {
	try {
		append(dataDir, session, `${TOLD}${key}`, signInMark(dataDir));
		return true;
	} catch {
		return false;
	}
}
/** Whether recordTold noted `key`. False when it can't be read, or a forget took it. */
function wasTold(dataDir, session, key) {
	return linesOf(dataDir, session).includes(`${TOLD}${key}`);
}
const SAID = "said ";
/**
* Claims `key` for the prompt `words` names, under the sign-in `under`: `mine` for the first to ask,
* `again` for that prompt's hook run once more, and `taken` once another prompt has it. The first
* line in the file wins, so of two hooks at once one gets the key and the other sees it taken. `unknown`
* when the ledger takes no line, full or not writable, and so can't say.
*/
function claimKey(dataDir, session, key, words, under) {
	const start = `${SAID}${key} `;
	const holderIn = (lines) => lines.find((line) => line.startsWith(start))?.slice(start.length);
	const lines = linesOf(dataDir, session, under);
	const taken = linesIn(join(dataDir, LEDGER_DIR, `${fileOf(session, under)}${TAKING_SUFFIX}`));
	const before = holderIn([
		...taken,
		...askedOf(dataDir, session, under),
		...lines
	]);
	if (before !== void 0) return before === words ? "again" : "taken";
	if (lines.includes(key) || taken.includes(key)) return "taken";
	try {
		if (!append(dataDir, session, `${SAID}${key} ${words}`, under)) return "unknown";
	} catch {
		return "unknown";
	}
	const now = holderIn(linesOf(dataDir, session, under));
	return now === void 0 || now === words ? "mine" : "taken";
}
/**
* Beside a ledger: the prompts sent under its sign-in, those that had no turn kept too, and the
* `said` lines of those forgotten.
*/
const ASKED_SUFFIX = ".asked";
/** Notes that the prompt `key` was sent under the sign-in `under`. */
function recordAsked(dataDir, session, key, under) {
	append(dataDir, session, key, under, ASKED_SUFFIX);
}
/**
* Whether the prompt `key` was sent under the sign-in `under`. Turning capture off and signing in
* anew delete the notes, so with no setup mark they still tell one sign-in from the next. A forget
* leaves them.
*/
function wasAsked(dataDir, session, key, under) {
	return askedOf(dataDir, session, under).includes(key);
}
const askedOf = (dataDir, session, under) => linesIn(join(dataDir, LEDGER_DIR, `${fileOf(session, under)}${ASKED_SUFFIX}`));
/** Holds a session's last prompts that the sign-in kept now may not have: their keys, and nothing more. */
const EARLIER_SUFFIX = ".earlier";
/** By then the turn is long over. */
const EARLIER_MAX_AGE_MS = 864e5;
/**
* Whether the turn of the prompt `key` began under a sign-in other than `under`. A message sent into it
* since shares its key (Claude Code), and its one reply answers both. A sign-in ends the notes of the
* last one, but a hook that was running then can still write one after.
*/
function beganEarlier(dataDir, session, key, under) {
	const dir = join(dataDir, LEDGER_DIR);
	if (linesIn(join(dir, `${digest(session)}${EARLIER_SUFFIX}`)).includes(key)) return true;
	if (!(lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false)) return false;
	const own = `${fileOf(session, under)}${ASKED_SUFFIX}`;
	return readdirSync(dir).some((name) => name.startsWith(digest(session)) && name.endsWith(ASKED_SUFFIX) && name !== own && linesIn(join(dir, name)).includes(key));
}
/**
* Notes that the prompt `key` was typed where the sign-in kept now isn't for the chat: whoever signs in
* from it next, or lets it in, may send a message into the same turn.
*/
function recordEarlier(dataDir, session, key) {
	const dir = join(dataDir, LEDGER_DIR);
	mkdirSync(dir, {
		recursive: true,
		mode: DIR_MODE
	});
	if (!lstatSync(dir).isDirectory()) return;
	keepEarlier(join(dir, `${digest(session)}${EARLIER_SUFFIX}`), [key]);
}
function keepEarlier(path, keys) {
	const all = [.../* @__PURE__ */ new Set([...linesIn(path).filter(isTurnKey), ...keys])].slice(-20);
	writeAtomic(path, all.map((key) => `${key}\n`).join(""));
}
/**
* Ends every note of recordAsked, before someone signs in. Each session's last prompts are kept as an
* earlier sign-in's: only their turns may still run, so only their replies could come later.
*/
function dropAsked(dataDir) {
	const dir = join(dataDir, LEDGER_DIR);
	if (!(lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false)) return;
	const last = /* @__PURE__ */ new Map();
	const asked = readdirSync(dir).filter((name) => name.endsWith(ASKED_SUFFIX));
	for (const name of asked) {
		const keys = linesIn(join(dir, name)).filter(isTurnKey).slice(-20);
		const hash = name.slice(0, name.indexOf("."));
		if (keys.length > 0) last.set(hash, [...last.get(hash) ?? [], ...keys]);
	}
	for (const [hash, keys] of last) keepEarlier(join(dir, `${hash}${EARLIER_SUFFIX}`), keys);
	for (const name of asked) rmSync(join(dir, name), { force: true });
}
const START = /^start (\d{1,16})$/;
/** Notes that `session` was started or resumed at `at`. */
function recordStart(dataDir, session, at) {
	append(dataDir, session, `start ${at}`, signInMark(dataDir));
}
/** When `session` was last started, or undefined with no start that can be read. */
function startedAt(dataDir, session) {
	const last = linesOf(dataDir, session).flatMap((line) => START.exec(line)?.[1] ?? []).at(-1);
	return last === void 0 ? void 0 : Number(last);
}
function linesOf(dataDir, session, under = signInMark(dataDir)) {
	return linesIn(join(dataDir, LEDGER_DIR, fileOf(session, under)));
}
function linesIn(path) {
	try {
		return lstatSync(path).isFile() ? readFileSync(path, "utf8").split("\n") : [];
	} catch {
		return [];
	}
}
/** Adds `line`, and says whether there was room for it. `suffix` names a file beside the ledger. */
function append(dataDir, session, line, under, suffix = "") {
	const path = join(ledgerDir(dataDir), `${fileOf(session, under)}${suffix}`);
	const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, FILE_MODE);
	try {
		const stat = fstatSync(fd);
		if (!stat.isFile()) throw new Error("A ledger is not a file");
		if (stat.size >= 3145728) return false;
		writeSync(fd, `${line}\n`);
		return true;
	} finally {
		closeSync(fd);
	}
}
function keysIn(path) {
	return [...new Set(linesIn(path).filter(isTurnKey))];
}
/** The lines of `lines` that say which prompt has a key of `keys`. */
const saidOf = (lines, keys) => lines.filter((line) => line.startsWith(SAID) && keys.has(line.split(" ")[1] ?? ""));
/** In a file of taken keys: when the ledger they came from was begun. */
const BEGAN = /^began (\d{1,16})$/m;
/**
* Writes the keys a forget took, with when their ledger was begun, as this file is newer, and with
* the lines of `lines` that say which prompt has each. Without those, a prompt whose hook runs again
* before the forget is done would get a key the forget doesn't know, and be saved after it.
*/
function writeTaking(path, keys, lines, began) {
	const all = [
		...began === void 0 ? [] : [`began ${Math.floor(began)}`],
		...new Set(saidOf(lines, keys)),
		...keys
	];
	writeAtomic(path, all.map((line) => `${line}\n`).join(""));
}
/**
* Takes `session`'s ledger for a forget, and returns its keys, each once. The ledger is moved
* aside first, so a hook that spools meanwhile starts a new one and no key is lost. Keys taken by
* a forget that never finished are taken again. Only the holder of the sender lock calls this.
*/
function takeKeys(dataDir, session, under) {
	const dir = ledgerDir(dataDir);
	const name = fileOf(session, under);
	const taking = join(dir, `${name}${TAKING_SUFFIX}`);
	const part = join(dir, `.${randomBytes(8).toString("hex")}.part`);
	const began = ledgerBegan(dataDir, session, under);
	try {
		renameSync(join(dir, name), part);
	} catch {}
	const keys = /* @__PURE__ */ new Set([...keysIn(taking), ...keysIn(part)]);
	if (keys.size === 0) {
		rmSync(part, { force: true });
		rmSync(taking, { force: true });
		return [];
	}
	writeTaking(taking, keys, [...linesIn(taking), ...linesIn(part)], began);
	rmSync(part, { force: true });
	return [...keys];
}
/** Takes `forgotten` out of the keys taken for `session`'s forget; the file goes once empty. */
function forgotten(dataDir, session, keys, under) {
	const taking = join(ledgerDir(dataDir), `${fileOf(session, under)}${TAKING_SUFFIX}`);
	const gone = new Set(keys);
	const left = new Set(keysIn(taking).filter((key) => !gone.has(key)));
	const began = beganAt(taking);
	for (const line of saidOf(linesIn(taking), gone)) append(dataDir, session, line, under, ASKED_SUFFIX);
	if (left.size === 0) rmSync(taking, { force: true });
	else writeTaking(taking, left, linesIn(taking), began);
}
/** The keys `session` spooled under the sign-in `under`, taken by a forget or not. */
function keysOf(dataDir, session, under) {
	const path = join(dataDir, LEDGER_DIR, fileOf(session, under));
	return /* @__PURE__ */ new Set([...keysIn(path), ...keysIn(`${path}${TAKING_SUFFIX}`)]);
}
/** How many keys `session` has to forget under the sign-in kept now, taken or not. */
function countKeys(dataDir, session) {
	return keysOf(dataDir, session, signInMark(dataDir)).size;
}
/** Marks a session forgotten from outside it. Holds nothing. */
const FORGOTTEN_SUFFIX = ".forgotten";
const forgottenMark = (dataDir, session) => join(dataDir, LEDGER_DIR, `${hashOf(session)}${FORGOTTEN_SUFFIX}`);
/**
* Marks `session` forgotten while a turn of it may still run, as when the forget comes from a
* terminal: that turn's reply may repeat what was forgotten, so it isn't kept (capture.ts).
*/
function markForgotten(dataDir, session) {
	ledgerDir(dataDir);
	writeAtomic(forgottenMark(dataDir, session), "");
}
/** Whether `session` was forgotten since its last prompt. */
function wasForgotten(dataDir, session) {
	return existsSync(forgottenMark(dataDir, session));
}
/** Ends markForgotten: a prompt sent after the forget starts a turn of its own. */
function clearForgotten(dataDir, session) {
	if (wasForgotten(dataDir, session)) rmSync(forgottenMark(dataDir, session), { force: true });
}
/** When the ledger at `path` was begun, by what a forget noted or else by the file. */
function beganAt(path) {
	try {
		const stat = lstatSync(path);
		if (!stat.isFile()) return void 0;
		const noted = path.endsWith(TAKING_SUFFIX) ? BEGAN.exec(readFileSync(path, "utf8")) : null;
		if (noted?.[1] !== void 0) return Number(noted[1]);
		return stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.mtimeMs;
	} catch {
		return;
	}
}
/** When the ledger of `session` under the sign-in `under` was begun, or undefined with none. */
function ledgerBegan(dataDir, session, under) {
	const path = join(dataDir, LEDGER_DIR, fileOf(session, under));
	const began = [path, `${path}${TAKING_SUFFIX}`].flatMap((file) => beganAt(file) ?? []);
	return began.length === 0 ? void 0 : Math.min(...began);
}
/** How much of a session's hash a person types to name it. */
const CODE_LENGTH = 12;
/** Whether `word` could be a session's code, or more or less of its hash than that. */
const isSessionCode = (word) => /^[0-9a-f]{8,64}$/i.test(word);
/**
* The sessions with keys to forget under the sign-in kept now, taken or not, or with a turn in
* `held`, oldest first. Reads only, and follows no link.
*/
function sessionsToForget(dataDir, held = []) {
	const kept = keptSessions(dataDir);
	for (const { session, at } of held) {
		const hash = digest(session);
		const before = kept.get(hash);
		kept.set(hash, {
			turns: (before?.turns ?? 0) + 1,
			at: Math.max(before?.at ?? 0, at)
		});
	}
	return [...kept].map(([hash, { turns, at }]) => ({
		hash,
		code: hash.slice(0, CODE_LENGTH),
		turns,
		at
	})).sort((a, b) => a.at - b.at);
}
/** Each session with keys to forget, by its hash. */
function keptSessions(dataDir) {
	const dir = join(dataDir, LEDGER_DIR);
	const end = endOf(signInMark(dataDir));
	let names;
	try {
		if (!lstatSync(dir).isDirectory()) return /* @__PURE__ */ new Map();
		names = readdirSync(dir);
	} catch {
		return /* @__PURE__ */ new Map();
	}
	const found = /* @__PURE__ */ new Map();
	for (const name of names) {
		if (NAME.exec(name)?.[1] !== end) continue;
		const path = join(dir, name);
		const keys = keysIn(path);
		if (keys.length === 0) continue;
		let at;
		try {
			at = lstatSync(path).mtimeMs;
		} catch {
			continue;
		}
		const hash = name.slice(0, 64);
		const before = found.get(hash);
		found.set(hash, {
			keys: /* @__PURE__ */ new Set([...before?.keys ?? [], ...keys]),
			at: Math.max(before?.at ?? 0, at)
		});
	}
	return new Map([...found].map(([hash, { keys, at }]) => [hash, {
		turns: keys.size,
		at
	}]));
}
/**
* The keys of every ledger under the sign-in `under` written in the last `maxAgeMs`, taken or not,
* newest first: the ledgers by when they were last written, and each one's keys from its last line
* back. At most `limit`, each once; `more` says keys were left out past it, or that the ledgers'
* place is not a directory. Reads only, and follows no link.
* Run when capture is turned off, under the sender lock, to take back the turns still waiting.
*/
function recentKeys(dataDir, now, maxAgeMs, limit, under) {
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
		if (NAME.exec(name)?.[1] !== endOf(under)) continue;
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
			const most = name.endsWith(EARLIER_SUFFIX) ? EARLIER_MAX_AGE_MS : LEDGER_MAX_AGE_MS;
			if (now - lstatSync(path).mtimeMs > most) rmSync(path, { force: true });
		} catch {}
	}
}
/** Deletes every ledger, but for what dropAsked keeps. Run when the person turns capture off. */
function deleteLedgers(dataDir) {
	const dir = join(dataDir, LEDGER_DIR);
	try {
		dropAsked(dataDir);
	} finally {
		const names = lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() ? readdirSync(dir) : [];
		const kept = names.filter((name) => name.endsWith(EARLIER_SUFFIX));
		if (kept.length === 0) rmSync(dir, {
			recursive: true,
			force: true
		});
		for (const name of names) if (!kept.includes(name)) rmSync(join(dir, name), {
			recursive: true,
			force: true
		});
	}
}

// src/version.ts
/** The plugin's version, as .claude-plugin/plugin.json gives it. A test keeps the two equal. */
const PLUGIN_VERSION = "0.1.15";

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
	/** Whether the server may have given a sign-in that nobody here holds. */
	maybeLive;
	constructor(code, maybeLive = false) {
		super(`Metaphor capture: ${code}`);
		this.name = "CaptureError";
		this.code = code;
		this.maybeLive = maybeLive;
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
	const limit = AbortSignal.timeout(init.timeoutMs ?? 15e3);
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
			signal: init.signal === void 0 ? limit : AbortSignal.any([init.signal, limit])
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
* With `clientId`, the sign-in's, each turn kept after the person was told of them (told.ts) also
* says its conversation and pasted parts, where they are known.
*/
function bodyOf(turns, counts, clientId) {
	const sent = {};
	for (const name of SENT_COUNTS) {
		const value = counts[name];
		if (value !== void 0 && value > 0) sent[name] = Math.min(value, MAX_CAPTURE_COUNT);
	}
	if (Object.keys(sent).length > 0 && counts.anchor !== void 0 && turns.some((turn) => turn.key === counts.anchor)) sent[CAPTURE_ANCHOR] = counts.anchor;
	return {
		client: host().client,
		plugin_version: PLUGIN_VERSION,
		turns: turns.map(({ key, role, text, context, session, pasted }) => ({
			key,
			role,
			text,
			...clientId === void 0 || context !== true ? {} : {
				...session === void 0 ? {} : { conversation: conversationId(clientId, session) },
				...pasted === void 0 ? {} : { pasted }
			}
		})),
		...Object.keys(sent).length > 0 ? { counts: sent } : {}
	};
}
const bytes = (value) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
/** The oldest turns that fit one request. A turn is at most MAX_TURN_TEXT, so one always fits. */
function nextBatch(turns, clientId) {
	const batch = [];
	for (const turn of turns) {
		if (batch.length === 20) break;
		if (bytes(bodyOf([...batch, turn], {}, clientId)) > 261120) break;
		batch.push(turn);
	}
	return batch;
}
/**
* The keys of the spooled turns the person's pause and lists keep out now. A reply whose prompt
* is kept out is held with it, wherever the reply came from.
*/
function heldKeys(turns, exclusions, home, now) {
	if (exclusions === void 0) return new Set(turns.map((turn) => turn.key));
	const seen = /* @__PURE__ */ new Map();
	const out = /* @__PURE__ */ new Set();
	for (const turn of turns) {
		const where = JSON.stringify([turn.session, turn.cwd]);
		const allowed = seen.get(where) ?? stillAllowed(exclusions, turn, home, now);
		seen.set(where, allowed);
		if (!allowed) out.add(turn.key);
	}
	const turnOf = ({ session, turn }) => session === void 0 || turn === void 0 ? void 0 : `${session}\n${turn}`;
	const held = new Set(turns.filter(({ role, key }) => role === "user" && out.has(key)).map((turn) => turnOf(turn)));
	for (const turn of turns) {
		const of = turnOf(turn);
		if (turn.role === "assistant" && of !== void 0 && held.has(of)) out.add(turn.key);
	}
	return out;
}
/** Whether a spooled text still meets the server's rules. Spooled text was cleaned, so it does. */
function sendable(turn) {
	return /\S/.test(turn.text) && Array.from(turn.text).length <= 32e3;
}
/**
* Sends one batch of the spool through `sender` and applies the answer. Returns what happened,
* so the run loop can decide whether to send the next batch now. The turns `held` names, of
* those read for this batch, stay spooled and are not sent. `context-refused` keeps the batch, to
* be flushed again with no `clientId`.
*/
async function flush(dataDir, sender, held, clientId) {
	const all = spooled(dataDir);
	const bad = all.filter((turn) => !sendable(turn));
	unspoolSent(dataDir, bad);
	const good = all.filter(sendable);
	const out = held(good);
	const batch = nextBatch(good.filter((turn) => !out.has(turn.key)), clientId);
	if (batch.length === 0) return "empty";
	const counts = takeCounts(dataDir, batch.map((turn) => turn.key), all.filter(sendable).map((turn) => turn.key));
	const body = bodyOf(batch, counts, clientId);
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
		case "retry":
			count(dataDir, "retries");
			return answer.kind;
		case "capture-off":
		case "unauthorized":
		case "stop": return answer.kind;
		case "refused":
			if (answer.invalid === true && body.turns.some((turn) => turn.conversation !== void 0 || turn.pasted !== void 0)) return "context-refused";
			unspoolSent(dataDir, batch);
			for (const _ of batch) countDropped(dataDir, "refused");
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
	if (status === 413) return { kind: "refused" };
	return status === 400 && fieldOf(fieldOf(json, "error"), "code") === "invalid-request" ? {
		kind: "refused",
		invalid: true
	} : { kind: "stop" };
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
	Object.assign(env, options.set);
	env.CLAUDE_PLUGIN_DATA = dataDir;
	(options.launch ?? launchDetached)(entry, env);
}

// src/small-talk.ts
/** The most words a prompt of acknowledgements alone may have. */
const MAX_WORDS = 4;
/** A prompt shorter than this, once trimmed, holds no question. */
const MIN_CHARS = 3;
/** Words that, alone or together, only acknowledge, agree or greet. */
const ACKNOWLEDGEMENTS = /* @__PURE__ */ new Set([
	"ack",
	"agreed",
	"ahead",
	"alright",
	"awesome",
	"carry",
	"cheers",
	"continue",
	"cool",
	"correct",
	"do",
	"done",
	"fine",
	"go",
	"going",
	"good",
	"got",
	"great",
	"hello",
	"hey",
	"hi",
	"it",
	"k",
	"keep",
	"kk",
	"lgtm",
	"looks",
	"makes",
	"next",
	"nice",
	"no",
	"nope",
	"ok",
	"okay",
	"on",
	"perfect",
	"please",
	"pls",
	"proceed",
	"right",
	"sense",
	"sounds",
	"sure",
	"thank",
	"thanks",
	"thx",
	"ty",
	"y",
	"yeah",
	"yep",
	"yes",
	"you",
	"yup"
]);
/** Whether `question`, a prompt cleaned for sending, is small talk. */
function isSmallTalk(question) {
	const words = question.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 0);
	if (words.join("").length < MIN_CHARS) return true;
	return words.length <= MAX_WORDS && words.every((word) => ACKNOWLEDGEMENTS.has(word));
}

// src/told.ts
const TOLD_FILE = "capture-context-told";
const MARK = /^told (\d{1,16})\n$/;
/**
* What the person is told, once: what capture now also sends, and when that begins. With `begun`,
* for someone told before, it leaves out when.
*/
function toldLine(begun = false) {
	const { marksPastes, command } = host();
	return `Metaphor capture now also sends which conversation a message belongs to${marksPastes === void 0 ? "" : " and where in it you pasted text"}${begun ? "" : beginning()}. ${command} off turns capture off.`;
}
/**
* When it begins. Each start counts by itself: a Claude Code opened after the line sends the fields
* while one from before it is still open. Codex counts a session that is resumed too (its
* payload.ts). Nothing on Windows, where no one can say when Claude Code started.
*/
function beginning() {
	const { agentStarted, client, product } = host();
	if (agentStarted === void 0) return `, from the next session you ${client === "codex" ? "start or resume" : "start"} in ${product}`;
	return process.platform === "win32" ? "" : `, from the next time you start ${product}`;
}
/** When the person was told, or undefined with no mark that can be read, or one dated ahead. */
function toldAt(dataDir) {
	try {
		const path = join(dataDir, TOLD_FILE);
		if (!lstatSync(path).isFile()) return void 0;
		const at = MARK.exec(readFileSync(path, "utf8"))?.[1];
		return at === void 0 || Number(at) > Date.now() ? void 0 : Number(at);
	} catch {
		return;
	}
}
/** Whether the person has been told. */
function readTold(dataDir) {
	return toldAt(dataDir) !== void 0;
}
/** Whether they had been told before `started`, in milliseconds. False when it isn't known. */
function toldBefore(dataDir, started) {
	const at = toldAt(dataDir);
	return at !== void 0 && started !== void 0 && at < started && started <= Date.now();
}
/**
* Marks the person as told. A mark that can't be written leaves them untold.
* Capture is read after the write, so an off that ran before or during it leaves no mark: an off
* says so before it deletes the mark (capture.ts, turnOff).
*/
function markTold(dataDir) {
	try {
		writeAtomic(join(dataDir, TOLD_FILE), `told ${Date.now()}\n`);
	} catch {}
	if (!canTell(dataDir)) forgetTold(dataDir);
}
/** Whether capture is on and signed in, so there is something to tell. */
function canTell(dataDir) {
	return readControls(dataDir).on && signedIn(dataDir);
}
/** Deletes the mark, so turning capture on again tells the person again. */
function forgetTold(dataDir) {
	try {
		rmSync(join(dataDir, TOLD_FILE), { force: true });
	} catch {}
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
/** Whether a turn whose hook runs now may carry its conversation and pasted parts (told.ts). */
function mayCarryContext(dataDir, session, prompt, role, at) {
	if (!readTold(dataDir)) return false;
	const { agentStarted } = host();
	if (agentStarted !== void 0) return toldBefore(dataDir, agentStarted(at.env));
	if (!toldBefore(dataDir, at.started ?? at.now)) return false;
	if (role === "assistant") return wasTold(dataDir, session, prompt);
	return toldBefore(dataDir, at.sessionStarted ?? startedAt(dataDir, session)) && recordTold(dataDir, session, prompt);
}
/** Notes a prompt for its reply. A note that can't be written costs no prompt. */
function noteAsked(dataDir, session, key, mark) {
	try {
		recordAsked(dataDir, session, key, mark);
	} catch {}
}
/** Notes a prompt that no sign-in kept now may have, for its reply. */
function noteEarlier(dataDir, input, now) {
	if (input.kind !== "prompt" || input.turn === void 0) return;
	if (host().promptsShareTurn !== true) return;
	pruneLedgers(dataDir, now);
	try {
		recordEarlier(dataDir, input.session, turnKey(input.session, input.turn, "user"));
	} catch {}
}
/** Whether the prompt `key`, typed under `mark`, still waits to be sent. */
const waits = (dataDir, key, mark) => spooled(dataDir).some((turn) => turn.key === key && turn.under === mark);
/** Runs one hook. Throws only on a file error, which the entry point counts. */
function handle(input, at) {
	const { env, home, now } = at;
	const dataDir = dataDirOf(env);
	if (dataDir === void 0) return "done";
	const controls = readControls(dataDir);
	if (!controls.on || !signedIn(dataDir)) {
		if (!existsSync(dataDir)) return "done";
		if (isOff(dataDir, controls) || !signedIn(dataDir)) deleteSpool(dataDir);
		else enforceCaps(dataDir, now);
		pruneLedgers(dataDir, now);
		if (signedInBefore(dataDir)) noteEarlier(dataDir, input, now);
		return "done";
	}
	const mark = signInMark(dataDir);
	if ("session" in input && !mayUseSignIn(dataDir, input.session, env, at.sessionStarted)) {
		noteEarlier(dataDir, input, now);
		return "done";
	}
	switch (input.kind) {
		case "subagent-reply":
			count(dataDir, "skipped_subagent");
			return "done";
		case "other-agent":
			count(dataDir, "skipped_unreadable");
			return "done";
		case "session-start": {
			const started = at.started ?? now;
			if (host().attended(env) && toldBefore(dataDir, started)) recordStart(dataDir, input.session, started);
			return "done";
		}
		case "session-end":
			startSend(dataDir);
			return "done";
		case "prompt":
		case "reply": {
			if (input.kind === "reply" && wasForgotten(dataDir, input.session)) return "done";
			const verdict = decide(input, controls, env, home, now);
			if (!verdict.capture) {
				if (verdict.skip !== "off") count(dataDir, SKIP_COUNT[verdict.skip]);
				if (verdict.skip === "paused" || verdict.skip === "denied") noteEarlier(dataDir, input, now);
				return "done";
			}
			if (input.turn === void 0) {
				count(dataDir, "skipped_no_turn");
				return "done";
			}
			const role = input.kind === "prompt" ? "user" : "assistant";
			const { session, turn } = input;
			const asked = turnKey(session, turn, "user");
			const running = role === "user" && wasAsked(dataDir, session, asked, mark);
			if (input.kind === "prompt") {
				if (input.fromOthers === true) {
					noteEarlier(dataDir, input, now);
					count(dataDir, "skipped_injected");
					return "done";
				}
				noteAsked(dataDir, session, asked, mark);
			} else if (!wasAsked(dataDir, session, asked, mark) && !waits(dataDir, asked, mark)) return "done";
			else if (beganEarlier(dataDir, session, asked, mark)) return "done";
			const cleaned = clean(input.text, role);
			if (role === "user" && !running && (cleaned.kind === "keep" || cleaned.kind === "secret")) clearForgotten(dataDir, session);
			if (cleaned.kind === "secret") count(dataDir, "skipped_secret");
			if (cleaned.kind === "injected") count(dataDir, "skipped_injected");
			if (cleaned.kind === "empty") count(dataDir, "skipped_empty");
			if (cleaned.kind !== "keep") return "done";
			const context = mayCarryContext(dataDir, input.session, asked, role, at);
			if (role === "user" && isSmallTalk(cleaned.text)) {
				count(dataDir, "skipped_small_talk");
				return "small-talk";
			}
			if (cleaned.truncated) count(dataDir, "truncated");
			const kept = {
				key: turnKey(session, turn, role),
				role,
				text: cleaned.text,
				...context ? { context } : {},
				...context && role === "user" && host().marksPastes?.(env, cleaned.text, input.text) === true ? { pasted: cleaned.pasted ?? [] } : {},
				at: now,
				...mark === void 0 ? {} : { under: mark },
				session: input.session,
				turn: input.turn,
				...input.cwd === void 0 ? {} : { cwd: input.cwd }
			};
			let { key } = kept;
			if (role === "user" && host().promptsShareTurn === true) key = spoolPrompt(dataDir, kept, (nth) => turnKey(session, turn, role, nth), (free, words) => claimKey(dataDir, session, free, words, mark), keysOf(dataDir, session, mark));
			else spool(dataDir, kept);
			record(dataDir, input.session, key, mark);
			if (input.kind === "reply") startSend(dataDir);
			return "kept";
		}
	}
}
/**
* Writes whether capture is on, keeping the person's pause and lists. Writes nothing and answers
* false when the file can't be read as controls, since writing over it would drop what they
* exclude. Such a file already reads as off.
*/
function setCapture(dataDir, on) {
	const { exclusions } = readControls(dataDir);
	if (exclusions === void 0) return false;
	const { pausedUntil, pausedSession, deny, allow } = exclusions;
	const kept = {
		on,
		...pausedUntil === void 0 ? {} : { paused_until: pausedUntil },
		...pausedSession === void 0 ? {} : { paused_session: pausedSession },
		...deny.length === 0 ? {} : { deny },
		...allow.length === 0 ? {} : { allow }
	};
	mkdirSync(dataDir, {
		recursive: true,
		mode: 448
	});
	const path = join(dataDir, CONFIG_FILE);
	writeAtomic(existsSync(path) ? realpathSync(path) : path, `${JSON.stringify(kept)}\n`);
	return true;
}
/**
* Turns capture off: the controls say off and the spool and counts are gone. The off command
* calls disconnectCapture (account.ts), which also revokes the grant and deletes it and the
* session ledger.
*/
function turnOff(dataDir) {
	let failed;
	try {
		mkdirSync(dataDir, {
			recursive: true,
			mode: 448
		});
		writeAtomic(join(dataDir, OFF_FILE), "");
	} catch (error) {
		failed = { error };
	}
	try {
		setCapture(dataDir, false);
	} catch (error) {
		failed ??= { error };
	} finally {
		try {
			deleteSpool(dataDir);
		} finally {
			forgetTold(dataDir);
		}
	}
	if (failed !== void 0) throw failed.error;
}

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
* Listens for the redirect. `accept` reads a callback's query: a code ends the wait, an address
* sends the browser there and waits on, undefined refuses it and waits on, a throw ends the wait
* with that error. `done` is what the browser's page says at the end.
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
			if (typeof found !== "string") {
				response.writeHead(302, {
					location: found.next.href,
					"cache-control": "no-store",
					"referrer-policy": "no-referrer"
				});
				response.end();
				return;
			}
			page(response, 200, options.done ?? "Signed in to Metaphor capture. You can close this tab.");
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
function holds$1(granted, required) {
	return granted === void 0 || granted.split(" ").includes(required);
}
/** The resource every grant is for, on the MCP host at `origin`. */
function resourceOf(origin) {
	return new URL(RESOURCE_PATH, origin).href;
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
	if (answer.status !== 201 && answer.status !== 200) {
		const unknown = fieldOf(answer.json, "error") === "invalid_scope";
		throw new CaptureError(unknown ? "scope-not-served" : "register-refused");
	}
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
		resource: fields.resource,
		...fields.prompt === void 0 ? {} : { prompt: fields.prompt }
	}).toString();
	return url;
}
/**
* The server's answer in a callback, a code or an error's name, once its state is the one sent and
* its `iss` the server's. Returns undefined for a callback that is not the answer, which the
* listener refuses and keeps waiting past.
*/
function answerIn(query, expected) {
	if (CALLBACK_SINGLES.some((name) => query.getAll(name).length > 1)) return void 0;
	const state = query.get("state");
	if (state === null || !sameSecret(state, expected.state)) return void 0;
	const iss = query.get("iss");
	if (iss !== null ? iss !== expected.issuer : expected.issRequired) throw new CaptureError("issuer-mismatch");
	const error = query.get("error");
	if (error !== null) return { error };
	const code = query.get("code");
	if (code === null || code.length === 0 || code.length > 2048) throw new CaptureError("no-code");
	return { code };
}
/**
* Whether the server's error means the person said no: on the page, or to a request that showed none.
* Any other, such as its limit on codes, is the server's, and the person did nothing.
*/
const saidNo = (error) => error === "access_denied" || error === "consent_required";
/** The code in a callback, as answerIn reads it. Throws on an error the server sent back. */
function codeOf$1(query, expected) {
	const answer = answerIn(query, expected);
	if (answer === void 0) return void 0;
	if ("error" in answer) throw new CaptureError(saidNo(answer.error) ? "consent-refused" : "metadata-unavailable");
	return answer.code;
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
	if (answer.status !== 200) throw new CaptureError("exchange-refused", answer.status >= 500);
	const tokens = tokensOf(answer.json);
	const issuedBy = {
		origin: origin.origin,
		clientId: fields.clientId,
		revocationEndpoint: metadata.revocationEndpoint?.href
	};
	if (tokens === void 0 || tokens.refreshToken === void 0) {
		const refreshToken = fieldOf(answer.json, "refresh_token");
		const ended = typeof refreshToken === "string" && refreshToken.length > 0 && await revoke(fetchFn, {
			...issuedBy,
			refreshToken
		});
		throw new CaptureError("exchange-invalid", !ended);
	}
	const grant = {
		...issuedBy,
		tokenEndpoint: metadata.tokenEndpoint.href,
		refreshToken: tokens.refreshToken,
		accessToken: tokens.accessToken,
		accessExpiresAt: fields.now + tokens.expiresInS * 1e3,
		grantedAt: fields.now
	};
	if (!holds$1(tokens.scope, required)) {
		const ended = await revoke(fetchFn, grant);
		throw new CaptureError(`${required}-not-granted`, !ended);
	}
	return grant;
}
/**
* The errors that say a grant is gone (RFC 6749, section 5.2): its refresh token is revoked,
* expired or spent, or the client it was issued to is not one the server knows or lets refresh.
*/
const GRANT_GONE = /* @__PURE__ */ new Set([
	"invalid_grant",
	"invalid_client",
	"unauthorized_client"
]);
/**
* Whether the token endpoint's refusal says the grant is gone. Only its own error says so: a 403
* from a firewall, a 404 during a deploy or a 408 says nothing of the grant.
*/
const saysGone = (status, json) => (status === 400 || status === 401) && GRANT_GONE.has(fieldOf(json, "error"));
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
	if (answer.status !== 200) return { kind: saysGone(answer.status, answer.json) ? "signed-out" : "retry" };
	const tokens = tokensOf(answer.json);
	if (tokens === void 0) return { kind: "retry" };
	if (!holds$1(tokens.scope, required)) return { kind: "signed-out" };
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
		accept: (callback) => codeOf$1(callback.query, {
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

// src/running.ts
/** Whether process `pid` is running. EPERM means it runs as someone else. */
function running(pid) {
	if (!Number.isSafeInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error instanceof Error && Reflect.get(error, "code") === "EPERM";
	}
}

// src/keychain-entry.ts
const ENTRY_FILE = "keychain-entry";
/** Letters and digits alone, safe to put in a keychain command. */
const ID = /^[0-9a-f]{32}$/;
/** Which folder this is. Throws when the system can't say. */
function folderMark(dataDir) {
	const { ino, birthtimeNs } = statSync(dataDir, { bigint: true });
	if (ino === 0n) throw new Error("the folder has no number");
	return process.platform === "darwin" ? String(ino) : `${ino}-${birthtimeNs}`;
}
function entryIn(dataDir, name = ENTRY_FILE) {
	let raw;
	let mark;
	try {
		raw = JSON.parse(readFileSync(join(dataDir, name), "utf8"));
		mark = folderMark(dataDir);
	} catch (error) {
		if (!(error instanceof Error && Reflect.get(error, "code") === "ENOENT")) return "unclear";
		return lstatSync(join(dataDir, name), { throwIfNoEntry: false }) === void 0 ? "none" : "unclear";
	}
	if (typeof raw !== "object" || raw === null) return "unclear";
	const id = Reflect.get(raw, "id");
	const madeIn = Reflect.get(raw, "folder");
	if (typeof id !== "string" || !ID.test(id) || typeof madeIn !== "string") return "unclear";
	return madeIn === mark ? { id } : "another folder's";
}
const MOVED = /^keychain-entry\.[0-9a-f]{32}\.old$/;
/**
* What the file says. With none there, a claim may have moved this folder's own aside and not put it
* back yet, or been killed first (setAside): its entries are still that one's.
*/
function found(dataDir) {
	const said = entryIn(dataDir);
	if (said !== "none") return said;
	let names;
	try {
		names = readdirSync(dataDir);
	} catch (error) {
		return error instanceof Error && Reflect.get(error, "code") === "ENOENT" ? "none" : "unclear";
	}
	for (const name of names.filter((each) => MOVED.test(each))) {
		const moved = entryIn(dataDir, name);
		if (typeof moved === "object") return moved;
	}
	return entryIn(dataDir);
}
/** The ID of this folder's entries, or undefined where nobody has signed in. */
function entryOf(dataDir) {
	const entry = found(dataDir);
	return typeof entry === "object" ? entry.id : void 0;
}
/** Whether this folder may have entries that nobody can name, as its ID can't be read. */
const entryUnclear = (dataDir) => found(dataDir) === "unclear";
/** How often a claim looks again after another process made or moved the file. */
const CLAIM_TRIES = 10;
/**
* The ID for a new sign-in, making one where this folder has none. The folder must exist.
*
* Two uses may sign in at once, each under its own lock, and both must get one ID: the entry of an
* ID that is replaced can't be found again. So the file is linked into place whole, which only the
* first can do, and the second takes the first's.
*/
function claimEntry(dataDir) {
	const path = join(dataDir, ENTRY_FILE);
	const folder = folderMark(dataDir);
	for (let tries = 0; tries < CLAIM_TRIES; tries += 1) {
		const now = found(dataDir);
		if (typeof now === "object") return now.id;
		if (now !== "none") {
			setAside(dataDir);
			continue;
		}
		const id = randomBytes(16).toString("hex");
		const own = `${path}.${id}.tmp`;
		try {
			writeFileSync(own, `${JSON.stringify({
				id,
				folder
			})}\n`, {
				flag: "wx",
				mode: 384
			});
			linkSync(own, path);
			return id;
		} catch (error) {
			if (!(error instanceof Error && Reflect.get(error, "code") === "EEXIST")) throw error;
		} finally {
			rmSync(own, { force: true });
		}
	}
	throw new Error("the folder's entry couldn't be made");
}
/** Takes away a file that names no entry of this folder, unless another process has replaced it. */
function setAside(dataDir) {
	const name = `${ENTRY_FILE}.${randomBytes(16).toString("hex")}.old`;
	const path = join(dataDir, ENTRY_FILE);
	const aside = join(dataDir, name);
	try {
		renameSync(path, aside);
	} catch (error) {
		if (error instanceof Error && Reflect.get(error, "code") === "ENOENT") return;
		throw error;
	}
	try {
		if (typeof entryIn(dataDir, name) === "object") linkSync(aside, path);
	} finally {
		rmSync(aside, { force: true });
	}
}

// src/token-store.ts
/** Every grant ends this long after the person said yes, however often it is refreshed (D6). */
const MAX_GRANT_AGE_MS = 7776e6;
/** Present once the person has been warned that the grant is kept in a file. */
const WARNED_FILE = "grant-file-warned";
const RECALL_GRANT_FILE = "recall-grant.json";
const RECALL_SIGNED_IN_FILE = "recall-sign-in";
/** The name earlier versions use. */
const OLDER_RECALL_SIGNED_IN_FILE = "recall-signed-in";
const RECALL_WARNED_FILE = "recall-grant-file-warned";
const TOOLS_GRANT_FILE = "tools-grant.json";
const TOOLS_SIGNED_IN_FILE = "tools-signed-in";
/** Whether setup signed the memory tools in here, by its note. */
const toolsSignedIn = (dataDir) => existsSync(join(dataDir, TOOLS_SIGNED_IN_FILE));
const TOOLS_WARNED_FILE = "tools-grant-file-warned";
const CAPTURE_LOST_FILE = "capture-lost";
const RECALL_LOST_FILE = "recall-lost";
const SLOTS = {
	capture: {
		grantFile: GRANT_FILE,
		signedInFile: SIGNED_IN_FILE,
		olderSignedInFile: OLDER_SIGNED_IN_FILE,
		offFile: OFF_FILE,
		endedFile: "capture-ended",
		lostFile: CAPTURE_LOST_FILE,
		warnedFile: WARNED_FILE,
		account: () => host().keychainAccount,
		label: "Metaphor capture",
		warning: () => fileWarningOf(host().command)
	},
	recall: {
		grantFile: RECALL_GRANT_FILE,
		signedInFile: RECALL_SIGNED_IN_FILE,
		olderSignedInFile: OLDER_RECALL_SIGNED_IN_FILE,
		endedFile: "recall-ended",
		lostFile: RECALL_LOST_FILE,
		warnedFile: RECALL_WARNED_FILE,
		account: () => `${host().keychainAccount}-recall`,
		label: "Metaphor recall",
		warning: () => fileWarningOf(host().command, "recall")
	},
	tools: {
		grantFile: TOOLS_GRANT_FILE,
		signedInFile: TOOLS_SIGNED_IN_FILE,
		endedFile: "tools-ended",
		lostFile: "tools-lost",
		warnedFile: TOOLS_WARNED_FILE,
		account: () => `${host().keychainAccount}-tools`,
		label: "Metaphor memory tools",
		warning: () => "This machine has no system keychain, so the Metaphor sign-in is kept in files only your user can read, in the plugin's data directory."
	}
};
/** Whether a recall grant is kept, without opening the keychain. */
const recallSignedIn = (dataDir) => noted(dataDir, RECALL_SIGNED_IN_FILE, OLDER_RECALL_SIGNED_IN_FILE, RECALL_GRANT_FILE);
/** The lock the memory tools' grant is renewed and replaced under. A page's sign-in holds it too. */
const TOOLS_LOCK = "tools.lock";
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
				return codeOf(error) === "ENOENT" ? MISSING : UNREADABLE;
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
/** Stands for the entry of a folder that has none yet: nothing is kept there. */
const noEntry = (kind) => ({
	kind,
	read: async () => MISSING,
	write: async () => false,
	remove: async () => {}
});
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
/** Someone has signed in since, so a grant of another sign-in isn't kept. */
var GrantReplacedError = class extends GrantNotKeptError {
	/** Whether the write went over the other sign-in, so nobody is signed in here now. */
	overwrote;
	constructor(overwrote = false) {
		super();
		this.overwrote = overwrote;
		this.message = "Another sign-in has replaced this one.";
		this.name = "GrantReplacedError";
	}
};
/** Whether a write that failed with `error` may work later: the keychain or the disk refused it. */
const mayKeepLater = (error) => !(error instanceof GrantReplacedError) && (error instanceof GrantNotKeptError || typeof codeOf(error) === "string");
const codeOf = (error) => error instanceof Error ? Reflect.get(error, "code") : void 0;
const isSpent = (grant, now) => now - grant.grantedAt > MAX_GRANT_AGE_MS;
/**
* Keeps the grant in the OS keychain when the machine has one, and in the file only when it
* has none. With a keychain the file is never read: anyone who can write the data directory
* could plant a grant there, and the grant decides whose account the turns go to.
*/
var GrantStore = class {
	dataDir;
	slot;
	#dataDir;
	/** The keychain entry an earlier version keeps a grant in, for any folder. */
	#older;
	/** The entry this folder names, made at `claim`. Undefined where there is no keychain. */
	#own;
	/** An entry of its own for a sign-in that isn't kept yet. Undefined where there is no keychain. */
	#apart;
	#file;
	#warn;
	#slot;
	constructor(dataDir, options = {}) {
		this.dataDir = dataDir;
		this.slot = options.slot ?? "capture";
		this.#dataDir = dataDir;
		this.#slot = SLOTS[this.slot];
		const entry = (account) => systemBackend(process.platform, process.env, runFile, account, this.#slot.label);
		if ("system" in options) {
			this.#own = () => options.system;
			this.#apart = () => void 0;
		} else {
			const account = this.#slot.account();
			const older = entry(account);
			if (this.#slot.olderSignedInFile !== void 0) this.#older = older;
			this.#apart = (id) => older === void 0 ? void 0 : entry(`${account}-${id}`);
			this.#own = (claim) => {
				if (older === void 0) return void 0;
				const id = claim ? claimEntry(dataDir) : entryOf(dataDir);
				return id === void 0 ? noEntry(older.kind) : entry(`${account}-${id}`);
			};
		}
		this.#file = grantFile(dataDir, this.#slot.grantFile);
		this.#warn = options.warn ?? (() => {});
	}
	/** Whether the keychain may hold a grant of this folder's that can't be named, so none is found. */
	unclear() {
		return this.#own(false) !== void 0 && entryUnclear(this.#dataDir);
	}
	/** Where a sign-in that isn't kept yet waits, under a random `id` (aside.ts). */
	entryFor(id) {
		return this.#apart(id) ?? grantFile(this.#dataDir, `aside-${this.slot}-${id}.grant`);
	}
	/** The one place this folder's grant is kept. */
	get #place() {
		return this.#own(false) ?? this.#file;
	}
	/** Whether an earlier version's note stands here. */
	#olderNote() {
		const name = this.#slot.olderSignedInFile;
		if (name === void 0) return false;
		try {
			lstatSync(join(this.#dataDir, name));
			return true;
		} catch (error) {
			return codeOf(error) !== "ENOENT";
		}
	}
	/** Whether an earlier version was signed in to here, and no off has ended that yet. */
	#olderHere() {
		return this.#olderNote() || existsSync(this.#olderLeft);
	}
	/** What stands for an earlier version's note once that is taken away, until an off is done. */
	get #olderLeft() {
		return join(this.#dataDir, `${this.#slot.olderSignedInFile}-left`);
	}
	/** Whether this version has signed in here. */
	#signedInSince() {
		return signInMark(this.#dataDir) !== void 0 || existsSync(join(this.#dataDir, this.#slot.signedInFile));
	}
	/** Every place a grant of this folder's could be, an earlier version's too if asked. */
	#places(older) {
		const all = [
			this.#own(false),
			older !== void 0 && this.#olderHere() ? this.#older : void 0,
			this.#file
		];
		return [...new Set(all.filter((place) => place !== void 0))];
	}
	/**
	* Whether both versions' notes stand here. A folder has one sign-in for each use, so the use ends.
	*/
	#olderSignedIn() {
		return this.#olderNote() && this.#signedInSince();
	}
	/** Where a grant is kept on this machine. */
	get kind() {
		return this.#place.kind;
	}
	/**
	* The grant kept, or undefined when there surely is none or it is past its 90 days. Throws
	* GrantUnreadableError when it can't be read just now, such as from a locked keychain: the
	* person may well be signed in, so nothing is deleted.
	*
	* A grant of another client than setup's is none, or where setup never ran, than the note's. Once
	* setup has run, so is one with no note.
	*
	* With `past`, one past its 90 days by this computer's clock is given too, for a caller that asks the
	* server before it ends anything: the clock may be wrong.
	*/
	async read(now, past) {
		const kept = await this.#place.read();
		switch (kept.status) {
			case "unreadable": throw new GrantUnreadableError();
			case "missing": return;
		}
		const grant = grantOf(kept.record);
		if (grant === void 0 || past === void 0 && isSpent(grant, now)) return void 0;
		const may = this.#mayUse(grant.clientId);
		if (may === "unreadable") throw new GrantUnreadableError();
		if (!may) return void 0;
		if (this.#olderSignedIn()) return void 0;
		if (signInMark(this.#dataDir) === void 0) return grant;
		return this.noted() ? grant : void 0;
	}
	/** Whether a grant of `client` is this folder's sign-in. An empty note names no client. */
	#mayUse(client) {
		const may = mayUseClient(this.#dataDir, client);
		if (may !== true || signInMark(this.#dataDir) !== void 0) return may;
		const noted = this.notedFor();
		return noted === void 0 || noted === "" || noted === client;
	}
	/** Whether what is kept can never be used again: past its 90 days, or no grant at all. */
	async spent(now) {
		const kept = await this.#place.read();
		if (kept.status !== "kept") return false;
		const grant = grantOf(kept.record);
		return grant === void 0 || isSpent(grant, now);
	}
	/** Deletes what `spent` says can never be used again. `held` is as `remove` takes it. */
	async removeSpent(now, held) {
		if (await this.spent(now)) await this.remove(held);
	}
	/**
	* Whether what is kept is a grant of another sign-in than this folder's, which `read` gives as
	* none. A new one is kept just before it is noted, so only a holder of the slot's lock may act on it.
	*/
	async refused(now) {
		if (this.#olderSignedIn()) return (await this.readAll(now)).grants.length > 0;
		const { grants } = await this.#grantsIn([this.#place, this.#file], now);
		return grants.length > 0 && grants.every(({ clientId }) => this.#mayUse(clientId) === false);
	}
	/**
	* Every grant in the keychain and the file, even one the keychain makes the file ignore, so
	* turning off can revoke them all. Expired or malformed ones are skipped.
	*/
	async readAll(now, older) {
		return this.#grantsIn(this.#places(older), now);
	}
	async #grantsIn(places, now) {
		const grants = [];
		const past = [];
		let unreadable = false;
		for (const place of new Set(places)) {
			const kept = await place.read();
			if (kept.status === "unreadable") unreadable = true;
			if (kept.status !== "kept") continue;
			const grant = grantOf(kept.record);
			if (grant === void 0) continue;
			if (isSpent(grant, now)) past.push(grant.clientId);
			else grants.push(grant);
		}
		return {
			grants,
			past,
			unreadable
		};
	}
	/**
	* Keeps `grant`, replacing any earlier one, and returns where it went. Throws
	* GrantNotKeptError when the keychain didn't keep it: it is never put in the file instead.
	* Throws GrantReplacedError, and leaves what is kept alone, when setup has signed in since. The
	* caller holds the slot's lock, and `held` says whether it still does.
	*
	* A keychain command can stall past the lock, and then this may land over a sign-in someone made
	* meanwhile. So each sign-in is noted by its client, and with the lock lost the note is read again.
	* If it names another client than it did before, `grant` is taken out, the use is off until the
	* next sign-in, and this throws GrantReplacedError. The caller ends `grant`. A lost lock says
	* nothing by itself: a computer that slept through the write loses it to the same person's next
	* send.
	*
	* A renewal passes `before`: the note as it read it before it looked at what is kept, which can
	* stall too. Its `noted` is undefined when there was none, and then none is written: only a new
	* sign-in notes one that nothing noted.
	*/
	async write(grant, held = () => true, before) {
		const noted = before === void 0 ? this.notedFor() : before.noted;
		const record = JSON.stringify(grant);
		mkdirSync(this.#dataDir, {
			recursive: true,
			mode: 448
		});
		if (mayUseClient(this.#dataDir, grant.clientId) !== true) throw new GrantReplacedError();
		const replaced = (since) => since !== noted && since !== "" && since !== grant.clientId && !held();
		if (replaced(this.notedFor())) throw new GrantReplacedError();
		const place = this.#own(before === void 0) ?? this.#file;
		const kept = await place.write(record);
		const since = this.notedFor();
		if (replaced(since)) throw new GrantReplacedError(await this.#takeOut(grant, since, place));
		if (!kept) throw new GrantNotKeptError();
		if (place !== this.#file) await this.#file.remove();
		else this.#warnOnce();
		if (before !== void 0 && !before.ended && this.ended()) throw new GrantReplacedError(await this.#takeOut(grant, since, place));
		if (before === void 0) this.note(grant);
		return place.kind;
	}
	/**
	* Takes `grant` out again, and says whether it was there. Another sign-in found in its place is
	* left. Where that can't be read, nothing is deleted, but the use goes off too: `grant` may be there.
	*/
	async #takeOut(grant, since, place) {
		const found = await place.read();
		if (found.status === "missing") return false;
		const mine = found.status === "kept" && grantOf(found.record)?.refreshToken === grant.refreshToken;
		if (found.status === "kept" && !mine) return false;
		if (mine) await place.remove();
		if (this.notedFor() !== since) return false;
		if (this.#slot.offFile !== void 0) writeAtomic(join(this.#dataDir, this.#slot.offFile), "");
		this.#unnote();
		this.markLost();
		return true;
	}
	/**
	* Deletes `grant`, which the caller has ended, if it is still what is kept, and says whether it was.
	* For a caller that has lost the lock: left there, the next `allow` would take it for a sign-in. A
	* locked keychain may still keep it, and the server may not have been reached to end it. So the
	* note that names it goes then too, and nothing uses it.
	*/
	async removeEnded(grant) {
		let found = false;
		let unreadable = false;
		for (const place of this.#places()) {
			const kept = await place.read();
			if (kept.status === "unreadable") unreadable = true;
			if (kept.status !== "kept") continue;
			if (grantOf(kept.record)?.refreshToken !== grant.refreshToken) continue;
			await place.remove();
			found = true;
		}
		if ((found || unreadable) && this.notedFor() === grant.clientId) this.#unnote();
		return found;
	}
	/**
	* Deletes the grant from every place it could be. `held` says whether the caller still holds the
	* slot's lock. It is asked in the same turn as each change: once it says no, what is kept may be a
	* newer sign-in, so the rest is left alone and this answers false.
	*/
	async remove(held = () => true) {
		if (!await this.#removeKept(held) || !held()) return false;
		this.#unnote();
		return true;
	}
	/**
	* Deletes the grant, and says whether it is known to be gone. A locked keychain keeps it and says
	* nothing, so it would work again once unlocked, and is still noted as signed in. `held` is as
	* `remove` takes it.
	*/
	async removeSurely(now, held = () => true, older) {
		if (!await this.#removeKept(held, older)) return false;
		const { grants, unreadable } = await this.readAll(now, older);
		if (unreadable || grants.length > 0 || !held()) return false;
		this.#unnote();
		if (older !== void 0) rmSync(this.#olderLeft, { force: true });
		return true;
	}
	async #removeKept(held, older) {
		if (!held()) return false;
		for (const place of this.#places(older)) {
			if (!held()) return false;
			await place.remove();
		}
		return true;
	}
	/** Whether this machine is noted as signed in, which the hooks go by: they open no keychain. */
	noted() {
		return this.notedFor() !== void 0;
	}
	/**
	* Records that the person turned this use off. Written before the grant is deleted: a delete can
	* fail, and `allow` must not take what stays for the person typing it then.
	*/
	markEnded() {
		mkdirSync(this.#dataDir, {
			recursive: true,
			mode: 448
		});
		writeAtomic(join(this.#dataDir, this.#slot.endedFile), "");
		this.#unmarkLost();
	}
	/** Records that the sign-in ended without the person turning it off (setup-line.ts says so). */
	markLost() {
		if (this.ended()) return;
		mkdirSync(this.#dataDir, {
			recursive: true,
			mode: 448
		});
		writeAtomic(join(this.#dataDir, this.#slot.lostFile), "");
	}
	#unmarkLost() {
		rmSync(join(this.#dataDir, this.#slot.lostFile), { force: true });
	}
	/** Whether an off came after the last new sign-in. */
	ended() {
		return existsSync(join(this.#dataDir, this.#slot.endedFile));
	}
	/** Forgets the off: only for a new sign-in that is kept, never for a renewal. */
	unmarkEnded() {
		rmSync(join(this.#dataDir, this.#slot.endedFile), { force: true });
	}
	/** Notes that `grant` is kept, by its client. The caller holds the slot's lock. */
	note(grant) {
		this.#unnoteOlder();
		writeAtomic(join(this.#dataDir, this.#slot.signedInFile), grant.clientId);
		this.#unmarkLost();
	}
	/**
	* The client the note names, undefined with no note. Empty for one that names none, as an earlier
	* version's, or that can't be read.
	*/
	notedFor() {
		if (this.#own(false) === void 0 && this.#olderNote()) return "";
		try {
			return readFileSync(join(this.#dataDir, this.#slot.signedInFile), "utf8");
		} catch (error) {
			return codeOf(error) === "ENOENT" ? void 0 : "";
		}
	}
	/**
	* Removes the note an off began with, so no hook uses what may stay kept. A note that names another
	* client by now is a newer sign-in's, and stays. An empty one names none, and goes.
	*/
	unnote(began) {
		if (began === void 0) return;
		const now = this.notedFor();
		if (now === began || now === "") this.#unnote();
	}
	#unnote() {
		rmSync(join(this.#dataDir, this.#slot.signedInFile), { force: true });
		this.#unnoteOlder();
	}
	#unnoteOlder() {
		const older = this.#slot.olderSignedInFile;
		if (older === void 0 || !this.#olderNote()) return;
		const note = join(this.#dataDir, older);
		if (this.#older === void 0) rmSync(note, { force: true });
		else renameSync(note, this.#olderLeft);
	}
	#warnOnce() {
		const marker = join(this.#dataDir, this.#slot.warnedFile);
		if (existsSync(marker)) return;
		writeAtomic(marker, "");
		this.#warn(this.#slot.warning());
	}
};
/** The waits before each new try at keeping a renewed grant, while a person waits on the command. */
const SHORT_KEEP_WAITS_MS = [
	1e3,
	2e3,
	4e3,
	8e3,
	15e3
];
/**
* The same in a process nobody waits on: about five minutes. A Mac that slept in the middle of a
* renewal wakes with its keychain locked until someone types the password. Sleep stops this clock.
*/
const KEEP_WAITS_MS = [...SHORT_KEEP_WAITS_MS, ...Array.from({ length: 18 }, () => 15e3)];
/**
* Keeps `next`, the grant a renewal gave, as GrantStore.write does. The token it was renewed from is
* spent, and the server would take a second use for theft. So while the keychain won't take the new
* one, this holds it and tries again after each of `waits`, then throws GrantNotKeptError.
*/
async function keepRenewal(store, next, held, before, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), waits = KEEP_WAITS_MS) {
	for (const wait of [...waits, void 0]) try {
		await store.write(next, held, before);
		return;
	} catch (error) {
		if (!mayKeepLater(error) || wait === void 0) throw error;
		await sleep(wait);
	}
}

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
/** Whether the process that wrote `file` has exited. Text it did not write never says so. */
function died(file) {
	let pid;
	try {
		const raw = JSON.parse(file.text);
		pid = typeof raw === "object" && raw !== null ? Reflect.get(raw, "pid") : void 0;
	} catch {
		return false;
	}
	return typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0 && !running(pid);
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
		if (file === void 0 || Math.abs(now - file.touched) <= CLAIM_KEPT_MS) continue;
		if (outOfDate(file, now)) drop(path);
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
* The same for a claim whose maker runs and holds the new grant until the keychain takes it. It may
* have slept with the Mac over a weekend, and the token spent again would end that grant.
*/
const HOLDER_STALE_MS = 2592e5;
/** Whether `file` was left by a maker that still holds the grant it renewed (SpendClaim.hold). */
function holds(file) {
	try {
		const raw = JSON.parse(file.text);
		return typeof raw === "object" && raw !== null && Reflect.get(raw, "holds") === true;
	} catch {
		return false;
	}
}
/** Whether a spend claim is too old to count. Either way: one stamped far ahead had a wrong clock. */
const outOfDate = (file, now) => Math.abs(now - file.touched) > (holds(file) && !died(file) ? HOLDER_STALE_MS : SPEND_STALE_MS);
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
	const aged = (file) => outOfDate(file, now);
	const orphans = /* @__PURE__ */ new Set();
	for (const { name } of claimsTo(namesIn(dataDir), base)) {
		const file = readLock(join(dataDir, name));
		if (file === void 0 || aged(file)) continue;
		if (!died(file)) return void 0;
		orphans.add(name);
	}
	if (orphans.size > 0 && !await kept()) return void 0;
	const id = randomBytes(16).toString("hex");
	let record = JSON.stringify({
		id,
		pid: process.pid
	});
	const path = claim(dataDir, base, record, id, () => now + Date.now() - entered, (file, name) => aged(file) || orphans.has(name) && died(file));
	if (path === void 0) return void 0;
	return {
		hold() {
			const mine = readLock(path);
			if (mine?.text !== record) return;
			const holding = JSON.stringify({
				id,
				pid: process.pid,
				holds: true
			});
			writeAtomic(path, holding);
			record = holding;
			utimesSync(path, new Date(mine.touched), new Date(mine.touched));
		},
		release: () => removeOwn(path, record)
	};
}
/** A lock's name: one plain file name in the data directory, never a path. */
const LOCK_NAME = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,64}$/;
/**
* Takes the sender lock, or returns undefined when a live sender holds it. The lock is a file
* holding a random id, this process's pid and when it was taken. One not touched for LOCK_STALE_MS,
* or whose process has exited, is taken over through removeStale, by the one taker that claims it:
* the claim is to that lock file alone, named by its inode and text, which holds a random id. `name`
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
		pid: process.pid,
		at: now
	});
	const lock = {
		held: () => readLock(path)?.text === record,
		touch(at) {
			if (!lock.held()) return;
			try {
				utimesSync(path, new Date(at), new Date(at));
			} catch (error) {
				if (!(error instanceof Error) || Reflect.get(error, "code") !== "ENOENT") throw error;
			}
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
/** When the lock `name` was taken, undefined where it is left over (stale), or doesn't say. */
function lockTakenAt(dataDir, name) {
	const lock = readLock(join(dataDir, name));
	if (lock === void 0 || stale(lock, Date.now())) return void 0;
	try {
		const raw = JSON.parse(lock.text);
		const at = typeof raw === "object" && raw !== null ? Reflect.get(raw, "at") : void 0;
		return typeof at === "number" ? at : void 0;
	} catch {
		return;
	}
}
function paused(exclusions, now) {
	return exclusions.pausedUntil !== void 0 && exclusions.pausedUntil > now;
}
/**
* Signed out: the controls say off, and the spool, backoff and grant are deleted. A grant nothing
* here may use is ended first, or it would stay live with no one holding it: another sign-in than
* this folder's, or one a setup kept just before it was killed. False, with nothing more changed,
* once `lock` is lost: what is kept may then be a newer sign-in.
*/
async function captureOff(dataDir, store, lock, now, fetchFn) {
	const usable = await readGrant(store, now());
	const strays = usable === "unreadable" ? [] : (await store.readAll(now())).grants.filter(({ refreshToken }) => refreshToken !== usable?.refreshToken);
	if (!lock.held()) return false;
	for (const stray of strays) await revoke(fetchFn, stray);
	if (!lock.held()) return false;
	turnOff(dataDir);
	rmSync(join(dataDir, STATE_FILE), { force: true });
	store.markLost();
	return store.remove(lock.held);
}
/** The server said off: the controls say off and the spool and backoff go. The grant stays. */
function serverOff(dataDir) {
	turnOff(dataDir);
	rmSync(join(dataDir, STATE_FILE), { force: true });
	writeAtomic(join(dataDir, SERVER_OFF_FILE), "");
}
/** Marks `spend` as held. The renewed grant is kept even where the mark can't be written. */
function holdSpend(spend) {
	try {
		spend.hold();
	} catch {}
}
/** The kept grant, or `unreadable` when where it is kept can't be read just now. */
async function readGrant(store, now, past) {
	try {
		return await store.read(now, past);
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
*
* `held` says whether the caller still holds its lock. It is asked just before the token is spent:
* with the lock lost, setup may have read already what it is to end, and would leave the new grant
* live. A caller that takes `onRenewed` ends the new grant itself, so it isn't asked then.
*
* What is kept is read once more before the new grant takes its place: this may have stalled past its
* lock while the request was out, and someone else signed in. The new grant is kept over the one it was
* renewed from. Over none, or one that can't be read, it is kept only while the lock is held.
* Otherwise it is ended, and this answers "retry".
*/
async function renew(fetchFn, store, grant, now, origin, dataDir, { held, onRenewed }) {
	const noted = store.notedFor();
	const ended = store.ended();
	const kept = await readGrant(store, now, "past too");
	if (kept === "unreadable") return "retry";
	if (kept === void 0 || kept.origin !== origin) return "signed-out";
	if (kept.clientId !== grant.clientId && signInMark(dataDir) !== void 0) return "retry";
	if (kept.refreshToken !== grant.refreshToken && kept.accessExpiresAt > now + EXPIRY_MARGIN_MS) return {
		grant: kept,
		fresh: false
	};
	const spend = await claimSpend(dataDir, kept.refreshToken, now, async () => {
		const again = await readGrant(store, now, "past too");
		return again !== "unreadable" && again?.refreshToken === kept.refreshToken;
	});
	if (spend === void 0) return "retry";
	if (onRenewed === void 0 && !held()) {
		spend.release();
		return "retry";
	}
	const result = await refresh(fetchFn, kept, now);
	if (result.kind === "retry" || result.kind === "refreshed" && result.grant.refreshToken === kept.refreshToken) spend.release();
	switch (result.kind) {
		case "refreshed": {
			onRenewed?.(result.grant);
			holdSpend(spend);
			const current = await readGrant(store, now, "past too");
			if (!(current === "unreadable" || (current === void 0 ? held() : [kept.refreshToken, result.grant.refreshToken].includes(current.refreshToken)))) {
				await revoke(fetchFn, result.grant);
				return "retry";
			}
			try {
				await store.write(result.grant, held, {
					noted,
					ended
				});
			} catch (error) {
				if (error instanceof GrantReplacedError) {
					await revoke(fetchFn, result.grant);
					return "retry";
				}
				if (!mayKeepLater(error)) throw error;
				return {
					grant: result.grant,
					fresh: true,
					unkept: {
						noted,
						ended
					}
				};
			}
			return {
				grant: result.grant,
				fresh: true
			};
		}
		case "signed-out": return "signed-out";
		case "retry": return "retry";
	}
}
/**
* As `renew`, for a run that began with capture on and holds `lock`. An off gives up waiting for the
* lock, so it may have ended what was kept while the new grant was on its way. The new grant is then
* ended too, and this answers "off". Only an off ends it: a controls file that can't be read stops the
* run, and leaves the person signed in.
*/
async function renewWhileOn(fetchFn, store, grant, now, origin, dataDir, lock) {
	const renewed = await renew(fetchFn, store, grant, now, origin, dataDir, { held: lock.held });
	if (typeof renewed === "string" || !renewed.fresh || !turnedOff(dataDir)) return renewed;
	await revoke(fetchFn, renewed.grant);
	if (!await store.remove(lock.held)) await store.removeEnded(renewed.grant);
	return "off";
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
	const first = readControls(dataDir);
	if (!first.on) {
		if (isOff(dataDir, first)) deleteSpool(dataDir);
		return "off";
	}
	const lock = takeLock(dataDir, now());
	if (lock === void 0) return "locked";
	const started = now();
	const limitMs = options.limitMs ?? 12e4;
	/** A grant this run renewed that the keychain hasn't taken yet. */
	let unkept;
	try {
		const kept = await readGrant(store, now(), "past too");
		if (kept === "unreadable") {
			const failures = readState(dataDir).failures + 1;
			writeState(dataDir, {
				failures,
				notBefore: now() + backoffMs(failures, random)
			});
			log("sender.grant_unreadable", { failures });
			return "unreadable";
		}
		const signedIn = signInOf(dataDir);
		if (signedIn === "unreadable") return "unreadable";
		const mark = signedIn === "none" ? void 0 : signedIn.id;
		let grant = kept;
		if (grant !== void 0 && signedIn !== "none" && grant.clientId !== signedIn.client) return "locked";
		if (grant === void 0 || grant.origin !== origin) return await captureOff(dataDir, store, lock, now, fetchFn) ? "signed-out" : "locked";
		let fresh = false;
		let refreshedFor401 = false;
		const backOff = (failures, event) => {
			writeState(dataDir, {
				failures,
				notBefore: now() + backoffMs(failures, random)
			});
			log(event, { failures });
		};
		const settled = async () => {
			if (unkept === void 0) return true;
			if (await keepLate(options, lock, unkept.grant, unkept.before, []) === "unkept") return false;
			unkept = void 0;
			return true;
		};
		if (options.passWait === true && readState(dataDir).notBefore > 0) writeState(dataDir, FRESH);
		let sent = 0;
		let requests = 0;
		let withContext = true;
		for (;;) {
			const ran = now() - started;
			if (ran < 0 || ran > limitMs) return "out-of-time";
			if (!lock.held()) return "locked";
			lock.touch(now());
			const controls = readControls(dataDir);
			if (!controls.on) {
				if (isOff(dataDir, controls)) deleteSpool(dataDir);
				return "off";
			}
			if (paused(controls.exclusions, now())) return "paused";
			const state = readState(dataDir);
			const wait = state.notBefore - now();
			if (wait > 0 && wait <= 2 * 36e5) {
				if (now() - started + wait > limitMs) return "waiting";
				await sleep(wait);
				continue;
			}
			enforceCaps(dataDir, now());
			dropOthers(dataDir, () => signInMark(dataDir));
			if (spooled(dataDir).length === 0) return "sent";
			if (requests >= 60) {
				log("sender.capped", {
					sent,
					requests
				});
				return "capped";
			}
			if (!fresh && grant.accessExpiresAt - EXPIRY_MARGIN_MS <= now()) {
				if (!await settled()) {
					backOff(state.failures + 1, "sender.grant_unkept");
					return "unreadable";
				}
				const renewed = await renewWhileOn(fetchFn, store, grant, now(), origin, dataDir, lock);
				if (renewed === "off") {
					if (!lock.held()) return "locked";
					deleteSpool(dataDir);
					return "off";
				}
				if (renewed === "signed-out") {
					if (!await captureOff(dataDir, store, lock, now, fetchFn)) return "locked";
					log("sender.signed_out", { sent });
					return "signed-out";
				}
				if (renewed === "retry") {
					if (!lock.held()) return "locked";
					backOff(state.failures + 1, "sender.refresh_retry");
					continue;
				}
				grant = renewed.grant;
				unkept = renewed.unkept && {
					grant,
					before: renewed.unkept
				};
				fresh = renewed.fresh;
				continue;
			}
			const http = httpSender({
				origin,
				accessToken: grant.accessToken,
				fetch: fetchFn,
				now
			});
			const { exclusions } = readControls(dataDir);
			let last;
			switch (await flush(dataDir, { async send(body) {
				requests += 1;
				last = await http.send(body);
				return last;
			} }, (turns) => {
				const held = new Set(heldKeys(turns, exclusions, options.home ?? homedir(), now()));
				for (const turn of turns) if (turn.under !== mark) held.add(turn.key);
				return held;
			}, withContext ? grant.clientId : void 0)) {
				case "empty": return "sent";
				case "context-refused":
					withContext = false;
					refreshedFor401 = false;
					fresh = false;
					continue;
				case "answered":
				case "refused":
					sent += 1;
					if (state.failures > 0 || state.notBefore > 0) writeState(dataDir, FRESH);
					refreshedFor401 = false;
					fresh = false;
					continue;
				case "capture-off":
					if (!lock.held()) return "locked";
					serverOff(dataDir);
					log("sender.capture_off", { sent });
					return "capture-off";
				case "unauthorized": {
					if (!lock.held()) return "locked";
					if (fresh || refreshedFor401) {
						backOff(state.failures + 1, "sender.unauthorized");
						return "unauthorized";
					}
					refreshedFor401 = true;
					if (!await settled()) {
						backOff(state.failures + 1, "sender.grant_unkept");
						return "unreadable";
					}
					const renewed = await renewWhileOn(fetchFn, store, grant, now(), origin, dataDir, lock);
					if (renewed === "off") {
						if (!lock.held()) return "locked";
						deleteSpool(dataDir);
						return "off";
					}
					if (renewed === "signed-out") {
						if (!await captureOff(dataDir, store, lock, now, fetchFn)) return "locked";
						log("sender.signed_out", { sent });
						return "signed-out";
					}
					if (renewed === "retry") {
						if (!lock.held()) return "locked";
						backOff(state.failures + 1, "sender.unauthorized");
						return "unauthorized";
					}
					grant = renewed.grant;
					unkept = renewed.unkept && {
						grant,
						before: renewed.unkept
					};
					fresh = renewed.fresh;
					continue;
				}
				case "stop":
					backOff(state.failures + 1, "sender.stopped");
					return "stopped";
				case "retry": {
					fresh = false;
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
		try {
			if (unkept !== void 0) {
				if (await keepLate(options, lock, unkept.grant, unkept.before) === "unkept") await revoke(fetchFn, unkept.grant);
			}
		} finally {
			lock.release();
		}
	}
}
/**
* How long a new sign-in goes on sending the turns of the last one. A request under way then still has
* its own time (REQUEST_TIMEOUT_MS): cut off, a turn the server kept would be said to be deleted.
*/
const SEND_FIRST_MS = 1e4;
const SEND_FIRST_POLL_MS = 250;
/**
* Sends what waits under the sign-in kept now, just before another replaces it. Returns whether turns
* were deleted unsent: the server had ended the sign-in, or turned capture off. What else couldn't go
* still waits. An earlier wait to try again is passed over: there is no later run to send these.
*/
async function sendBeforeReplaced(options) {
	const { dataDir } = options;
	const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
	if (!waitingHere(dataDir)) return false;
	for (let waited = 0;; waited += SEND_FIRST_POLL_MS) {
		const outcome = await runSender({
			...options,
			limitMs: SEND_FIRST_MS,
			passWait: true
		});
		if (outcome === "signed-out" || outcome === "capture-off") return true;
		if (outcome !== "locked" || waited >= 1e4) return false;
		await sleep(SEND_FIRST_POLL_MS);
	}
}
/**
* Keeps `grant`, which a run renewed and couldn't keep at once. Left out, the next run would spend the
* old refresh token again, and the server would end the sign-in. One turned off or replaced since is
* ended. "unkept" leaves it to the caller, to use for a while and then end.
*/
async function keepLate({ dataDir, store, fetch: fetchFn = fetch, sleep }, lock, grant, before, waits) {
	if (store.ended() || turnedOff(dataDir) && !existsSync(join(dataDir, "server-off"))) {
		await revoke(fetchFn, grant);
		return "ended";
	}
	try {
		await keepRenewal(store, grant, lock.held, before, sleep, waits);
		return "kept";
	} catch (error) {
		if (error instanceof GrantReplacedError) {
			await revoke(fetchFn, grant);
			return "ended";
		}
		if (!mayKeepLater(error)) throw error;
		return "unkept";
	}
}

export { handle as $, agentSetup as $t, running as A, mayUseClient as At, exchange as B, CONFIG_FILE as Bt, SHORT_KEEP_WAITS_MS as C, sessionsToForget as Ct, keepRenewal as D, markSignIn as Dt, grantOf as E, joinChat as Et, REQUESTED_SCOPE as F, processStart as Ft, register as G, captureEnvOff as Gt, originOf as H, OLDER_SIGNED_IN_FILE as Ht, SIGN_IN_TIMEOUT_MS as I, signInMark as It, saidNo as J, readRemotes as Jt, resourceOf as K, excluded as Kt, answerIn as L, tiesFolder as Lt, PRODUCTION_ORIGIN as M, mayUseTools as Mt, RECALL_REQUESTED_SCOPE as N, noteBegun as Nt, recallSignedIn as O, markedAt as Ot, RECALL_SCOPE as P, noteNotKept as Pt, dataDirOf as Q, turnedOff as Qt, authorizeUrl as R, toolsServeAll as Rt, RECALL_LOST_FILE as S, sameSession as St, TOOLS_SIGNED_IN_FILE as T, CHATS_DIR as Tt, pkcePair as U, RECALL_CONFIG_FILE as Ut, newState as V, OFF_FILE as Vt, refresh as W, anyFile as Wt, listenLoopback as X, remotesRootOf as Xt, signIn as Y, remotesNeeded as Yt, openBrowser as Z, signedIn as Zt, GrantReplacedError as _, forgotten as _t, holdSpend as a, stripImagePlaceholders as an, readTold as at, MAX_GRANT_AGE_MS as b, markForgotten as bt, readGrant as c, heldKeys as ct, renewWhileOn as d, CaptureError as dt, host as en, setCapture as et, runSender as f, request as ft, GrantNotKeptError as g, dropAsked as gt, CAPTURE_LOST_FILE as h, deleteLedgers as ht, claimSpend as i, clean as in, markTold as it, CAPTURE_SCOPE as j, mayUseSignIn as jt, toolsSignedIn as k, markedBy as kt, readState as l, retryAfterOf as lt, takeLock as m, countKeys as mt, SERVER_OFF_FILE as n, mayBeRead as nn, canTell as nt, keepLate as o, toldLine as ot, sendBeforeReplaced as p, PLUGIN_VERSION as pt, revoke as q, readControls as qt, STATE_FILE as r, callerPid as rn, forgetTold as rt, lockTakenAt as s, isSmallTalk as st, LOCK_FILE as t, useHost as tn, turnOff as tt, renew as u, startSend as ut, GrantStore as v, isSessionCode as vt, TOOLS_LOCK as w, takeKeys as wt, OLDER_RECALL_SIGNED_IN_FILE as x, recentKeys as xt, GrantUnreadableError as y, ledgerBegan as yt, discover as z, CAPTURE_ENV as zt };
//# sourceMappingURL=sender.mjs.map