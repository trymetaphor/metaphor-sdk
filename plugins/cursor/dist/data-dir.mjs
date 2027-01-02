// Built from the source files below by tsdown. Don't edit it: change the sources and run
// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.
// Each source with its git blob id, which `git hash-object <file>` prints:
//   ../claude-code/src/data-dir.ts d50def15cc04b8892020d2dfbad0ed2860316dd3
//   ../core/src/recall.ts 886bd8e92fa24ae8366a299f96732211531e109d
//   src/data-dir.ts faee98fbdfecfe220b203b4131f63de76c3afdfc

import "./host.mjs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";

// ../claude-code/src/data-dir.ts
/** `path` when it is absolute under `paths`' rules, else undefined. */
function absolute(paths, path) {
	return path !== void 0 && path.length > 0 && paths.isAbsolute(path) ? path : void 0;
}
/** A host's folder name: plain lowercase letters, digits and dashes, never a path. */
const FOLDER_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;
/**
* The data folder for the plugin of the host `name`, such as "cursor" or "opencode", or undefined
* when there is no safe place for it.
*/
function pluginDataDir(name, env, platform = process.platform, home = homedir()) {
	if (!FOLDER_NAME.test(name)) throw new Error(`Not a plugin folder name: ${JSON.stringify(name)}`);
	if (platform === "win32") {
		const local = absolute(win32, env.LOCALAPPDATA);
		return local === void 0 ? void 0 : win32.join(local, "Metaphor", name);
	}
	const root = absolute(posix, home);
	if (root === void 0) return void 0;
	if (platform === "darwin") return posix.join(root, "Library", "Application Support", "Metaphor", name);
	const data = absolute(posix, env.XDG_DATA_HOME) ?? posix.join(root, ".local", "share");
	return posix.join(data, "metaphor", name);
}

// src/data-dir.ts
/** The Cursor plugin's data folder on this machine, or undefined when there is no safe place for it. */
function cursorDataDir(env, platform = process.platform, home = homedir()) {
	return pluginDataDir("cursor", env, platform, home);
}
/** `env` with CLAUDE_PLUGIN_DATA set to Cursor's folder, whatever it held before. */
function withCursorData(env, dataDir) {
	const next = { ...env };
	if (dataDir === void 0) delete next.CLAUDE_PLUGIN_DATA;
	else next.CLAUDE_PLUGIN_DATA = dataDir;
	return next;
}

export { withCursorData as n, cursorDataDir as t };
//# sourceMappingURL=data-dir.mjs.map