// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   src/setup-line.ts cb66c5fcb0e9f5d69946fbc0c58a798cb111de3e
//   src/tools-owner.ts a83b0be3c2b541daebd885086409e596d492c592

import { $t as agentSetup, Bt as CONFIG_FILE, Ht as OLDER_SIGNED_IN_FILE, O as recallSignedIn, Qt as turnedOff, S as RECALL_LOST_FILE, T as TOOLS_SIGNED_IN_FILE, Ut as RECALL_CONFIG_FILE, Wt as anyFile, Zt as signedIn, en as host, h as CAPTURE_LOST_FILE, x as OLDER_RECALL_SIGNED_IN_FILE } from "./sender.mjs";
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
	if (host().setup?.oldAlways) return "claude";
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
/** What `/metaphor:setup` answers where it isn't offered, whatever was typed after it. */
const NOT_OFFERED = "/metaphor:setup works only on macOS for now, so nothing has changed. To sign in here, run /mcp.";
/** Present once someone who had the plugin before setup was told of it. */
const OFFERED_FILE = "setup-offered";
/** Present once the person was told they are signed out, or signed out themselves. */
const SIGNED_OUT_TOLD_FILE = "signed-out-told";
/** Present once setup has signed the tools in on this machine. */
const SET_UP_FILE = "set-up";
const notSetUpText = () => `Metaphor isn't set up yet. Run ${agentSetup().command} to sign in.`;
const newSetupText = () => `Metaphor can now recall and save by itself. Run ${agentSetup().command} to see what it sends and turn it on.`;
const signedOutText = () => `Metaphor is signed out, so it isn't recalling or saving. Run ${agentSetup().command} to sign in again.`;
/** Said once when auto recall or auto capture is signed out and the memory tools are not. */
const lostText = (uses) => `Metaphor is signed out of ${uses}. Run ${agentSetup().command} to sign in again.`;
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
const once = (dataDir, line, file) => present(dataDir, file) ? void 0 : {
	line,
	done(shown) {
		if (shown) writeAtomic(join(dataDir, file), "");
	}
};
/** Whether someone was signed in here and nobody is now. */
function signedOutHere(dataDir) {
	if (present(dataDir, "tools-signed-in")) return false;
	if (present(dataDir, SET_UP_FILE)) return true;
	return anyFile(dataDir, ["signed-in", "recall-signed-in"]) && !signedIn(dataDir) && !recallSignedIn(dataDir);
}
/**
* The line that says so, until it has been said once or the person signed out themselves. It says
* that recall and capture are off too, so with one of theirs lost as well there is one line, not two.
*/
function signedOutLine(dataDir) {
	const lost = lostLine(dataDir);
	const all = signedOutHere(dataDir) ? once(dataDir, signedOutText(), SIGNED_OUT_TOLD_FILE) : void 0;
	if (all === void 0) return lost;
	return {
		line: all.line,
		done(shown) {
			all.done(shown);
			lost?.done(shown);
		}
	};
}
/** The line for a session starting now, or undefined when there is nothing to say. */
function setupLine(dataDir, pluginRoot) {
	const line = signedOutLine(dataDir);
	if (line !== void 0 || present(dataDir, "tools-signed-in") || signedOutHere(dataDir)) return line;
	if (toolsOwner(dataDir, pluginRoot) === "claude" || signedIn(dataDir) || recallSignedIn(dataDir)) return once(dataDir, newSetupText(), OFFERED_FILE);
	if (present(dataDir, SIGNED_OUT_TOLD_FILE)) return void 0;
	return {
		line: notSetUpText(),
		done: () => {}
	};
}

export { setupLine as a, noteSignedOut as i, noteSetUp as n, ownTools as o, noteSignedIn as r, toolsOwner as s, NOT_OFFERED as t };
//# sourceMappingURL=setup-line.mjs.map