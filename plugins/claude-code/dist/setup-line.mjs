// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/setup-line.ts 91b0b48e411f8e19f96e3a4964dd0bcf2b9ced1c
//   src/tools-owner.ts 45d1afedb692631118fe322dda691796856e1fde

import { Bt as RECALL_CONFIG_FILE, E as recallSignedIn, Jt as signedIn, Lt as CONFIG_FILE, Vt as anyFile, Yt as turnedOff, b as OLDER_RECALL_SIGNED_IN_FILE, h as CAPTURE_LOST_FILE, w as TOOLS_SIGNED_IN_FILE, x as RECALL_LOST_FILE, zt as OLDER_SIGNED_IN_FILE } from "./sender.mjs";
import { C as writeAtomic } from "./spool.mjs";
import "./recall.mjs";
import { basename, dirname, join } from "node:path";
import { lstatSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";

// src/tools-owner.ts
const OWNER_FILE = "tools-owner";
/** What a release from before setup leaves in the data folder once the person used it. */
const USED_BEFORE = [
	CONFIG_FILE,
	OLDER_SIGNED_IN_FILE,
	RECALL_CONFIG_FILE,
	OLDER_RECALL_SIGNED_IN_FILE
];
const VERSION = /^\d+\.\d+\.\d+/;
const present$1 = (path) => {
	try {
		lstatSync(path);
		return true;
	} catch {
		return false;
	}
};
/**
* Whether another version of the plugin is installed beside `pluginRoot`. Claude Code keeps each
* in a folder named by its version, and the last one for some days after an update.
*/
function updated(pluginRoot) {
	const own = basename(pluginRoot);
	if (!VERSION.test(own)) return false;
	try {
		return readdirSync(dirname(pluginRoot)).some((name) => VERSION.test(name) && name !== own);
	} catch {
		return true;
	}
}
function kept(dataDir) {
	try {
		const text = readFileSync(join(dataDir, OWNER_FILE), "utf8").trim();
		return text === "plugin" || text === "claude" ? text : void 0;
	} catch {
		return;
	}
}
/** Notes that the tools' sign-in is the plugin's, as setup does before it keeps one. */
function ownTools(dataDir) {
	mkdirSync(dataDir, {
		recursive: true,
		mode: 448
	});
	writeAtomic(join(dataDir, OWNER_FILE), "plugin\n");
}
/** Whose sign-in the tools use, deciding and noting it the first time. Never throws. */
function toolsOwner(dataDir, pluginRoot) {
	const noted = kept(dataDir);
	if (noted !== void 0) return noted;
	if (present$1(join(dataDir, "tools-signed-in"))) return "plugin";
	const owner = USED_BEFORE.some((name) => present$1(join(dataDir, name))) || updated(pluginRoot) ? "claude" : "plugin";
	try {
		mkdirSync(dataDir, {
			recursive: true,
			mode: 448
		});
		writeAtomic(join(dataDir, OWNER_FILE), `${owner}\n`);
	} catch {}
	return owner;
}

// src/setup-line.ts
/**
* Whether the plugin offers setup here: on macOS only, for now. Elsewhere the plugin can't always
* tell which windows started after setup, and Claude Code hasn't been seen to run the tools' helper.
*/
const setupOffered = (platform = process.platform) => platform === "darwin";
/** What `/metaphor:setup` answers where it isn't offered, whatever was typed after it. */
const NOT_OFFERED = "/metaphor:setup works only on macOS for now, so nothing has changed. To sign in here, run /mcp.";
/** Present once someone who had the plugin before setup was told of it. */
const OFFERED_FILE = "setup-offered";
/** Present once the person was told they are signed out, or signed out themselves. */
const SIGNED_OUT_TOLD_FILE = "signed-out-told";
/** Present once setup has signed the tools in on this machine. */
const SET_UP_FILE = "set-up";
const NOT_SET_UP = "Metaphor isn't set up yet. Run /metaphor:setup to sign in.";
const NEW_SETUP = "Metaphor can now recall and save by itself. Run /metaphor:setup to see what it sends and turn it on.";
const SIGNED_OUT = "Metaphor is signed out, so it isn't recalling or saving. Run /metaphor:setup to sign in again.";
/** Said once when auto recall or auto capture is signed out and the memory tools are not. */
const lostText = (uses) => `Metaphor is signed out of ${uses}. Run /metaphor:setup to sign in again.`;
const present = (dataDir, name) => {
	try {
		return lstatSync(join(dataDir, name)).isFile();
	} catch {
		return false;
	}
};
/** Notes that setup signed this machine in, so a later sign-out is told of, once. */
function noteSetUp(dataDir) {
	writeAtomic(join(dataDir, SET_UP_FILE), "");
	noteSignedIn(dataDir);
}
/** Drops what was noted of a sign-in that ended: it is not the one kept now. */
function noteSignedIn(dataDir) {
	for (const file of [
		SIGNED_OUT_TOLD_FILE,
		RECALL_LOST_FILE,
		CAPTURE_LOST_FILE
	]) rmSync(join(dataDir, file), { force: true });
}
/** Notes that the person signed out themselves, so no session tells them they are. */
function noteSignedOut(dataDir) {
	mkdirSync(dataDir, {
		recursive: true,
		mode: 448
	});
	writeAtomic(join(dataDir, SIGNED_OUT_TOLD_FILE), "");
}
/** The line about a use whose sign-in ended by itself, or undefined with none. */
function lostLine(dataDir) {
	const uses = [...present(dataDir, "recall-lost") && !recallSignedIn(dataDir) ? ["auto recall"] : [], ...present(dataDir, "capture-lost") && (!signedIn(dataDir) || turnedOff(dataDir)) ? ["auto capture"] : []];
	if (uses.length === 0) return void 0;
	return {
		line: lostText(uses.join(" and ")),
		done(shown) {
			if (!shown) return;
			for (const file of [RECALL_LOST_FILE, CAPTURE_LOST_FILE]) rmSync(join(dataDir, file), { force: true });
		}
	};
}
/** The line for a session starting now, or undefined when there is nothing to say. */
function setupLine(dataDir, pluginRoot) {
	const once = (line, file) => present(dataDir, file) ? void 0 : {
		line,
		done(shown) {
			if (shown) writeAtomic(join(dataDir, file), "");
		}
	};
	const tools = present(dataDir, TOOLS_SIGNED_IN_FILE);
	const lost = lostLine(dataDir);
	if (!tools && present(dataDir, SET_UP_FILE)) {
		const all = once(SIGNED_OUT, SIGNED_OUT_TOLD_FILE);
		if (all === void 0) return lost;
		return {
			line: all.line,
			done(shown) {
				all.done(shown);
				lost?.done(shown);
			}
		};
	}
	if (lost !== void 0 || tools) return lost;
	if (anyFile(dataDir, ["signed-in", "recall-signed-in"]) && !signedIn(dataDir) && !recallSignedIn(dataDir)) return once(SIGNED_OUT, SIGNED_OUT_TOLD_FILE);
	if (toolsOwner(dataDir, pluginRoot) === "claude" || signedIn(dataDir) || recallSignedIn(dataDir)) return once(NEW_SETUP, OFFERED_FILE);
	if (present(dataDir, SIGNED_OUT_TOLD_FILE)) return void 0;
	return {
		line: NOT_SET_UP,
		done: () => {}
	};
}

export { setupLine as a, toolsOwner as c, noteSignedOut as i, noteSetUp as n, setupOffered as o, noteSignedIn as r, ownTools as s, NOT_OFFERED as t };
//# sourceMappingURL=setup-line.mjs.map