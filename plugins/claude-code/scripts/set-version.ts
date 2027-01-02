// Raises the version every Metaphor plugin shares, then rebuilds every plugin's dist/.
//
//   node open/plugins/claude-code/scripts/set-version.ts 0.2.0
//
// All plugins carry one version number (stage-6-launch D139). It lives in each plugin's
// package.json and manifests (.claude-plugin/plugin.json, .cursor-plugin/plugin.json and the
// like, or a plugin.json at the plugin's root, as ChatGPT's is), and in this plugin's
// src/version.ts, which capture sends. The files are found, not listed, so a plugin added later
// joins the shared version without a change here.
//
// Claude Code keeps users on their cached copy until plugin.json's version changes, so every
// release that changes what a plugin runs raises it. The plugins for Cursor, Codex and OpenCode
// bundle src/version.ts, so their dist/ is rebuilt too, and CI fails if a committed dist/ differs
// from its build.
//
// The plugins are private and released from git, not npm, so changesets never version them.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** MAJOR.MINOR.PATCH with an optional pre-release, as semver writes them. No build metadata. */
const VERSION =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?$/;

/** The one line that holds the version in a JSON file, and in src/version.ts. */
const JSON_LINE = /^ {2}"version": "([^"\n]*)",$/m;
const SOURCE_LINE = /^export const PLUGIN_VERSION = "([^"\n]*)";$/m;

/** The source file capture sends the version from, relative to open/plugins. */
const SOURCE = "claude-code/src/version.ts";

export type Versions = Record<string, string>;

const lineOf = (file: string): RegExp => (file === SOURCE ? SOURCE_LINE : JSON_LINE);

/**
 * Every file under `plugins` (open/plugins) that holds the shared version, sorted: each plugin's
 * package.json, its plugin.json at its root, each manifest in a `.<host>-plugin/` folder, and
 * src/version.ts.
 */
export function versionFiles(plugins: string): string[] {
  const files = [SOURCE];
  const dirs = readdirSync(plugins, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  for (const { name: dir } of dirs) {
    if (existsSync(join(plugins, dir, "package.json"))) files.push(`${dir}/package.json`);
    if (existsSync(join(plugins, dir, "plugin.json"))) files.push(`${dir}/plugin.json`);
    for (const entry of readdirSync(join(plugins, dir), { withFileTypes: true })) {
      const manifest = `${dir}/${entry.name}/plugin.json`;
      if (entry.isDirectory() && /^\.[a-z0-9-]+-plugin$/.test(entry.name)) {
        if (existsSync(join(plugins, manifest))) files.push(manifest);
      }
    }
  }
  return files.sort();
}

function versionIn(text: string, file: string): string {
  const found = [...text.matchAll(new RegExp(lineOf(file).source, "gm"))];
  if (found.length !== 1) {
    throw new Error(`${file} must hold its version on exactly one line; found ${found.length}.`);
  }
  return found[0]?.[1] ?? "";
}

/** The version each file holds, keyed by its path under `plugins`. */
export function readVersions(plugins: string): Versions {
  return Object.fromEntries(
    versionFiles(plugins).map((file) => [
      file,
      versionIn(readFileSync(join(plugins, file), "utf8"), file),
    ]),
  );
}

/**
 * Writes `version` into every plugin's version files under `plugins`. Refuses, writing nothing, a
 * version that isn't semver, the version the plugins already have, or files that already disagree.
 */
export function setVersion(plugins: string, version: string): void {
  if (!VERSION.test(version)) {
    throw new Error(`"${version}" is not a version: write it as 1.2.3 or 1.2.3-rc.1.`);
  }
  const versions = readVersions(plugins);
  const held = new Set(Object.values(versions));
  if (held.size !== 1) {
    const list = Object.entries(versions).map(([file, found]) => `  ${file}: ${found}`);
    throw new Error(`The version files disagree. Make them match first:\n${list.join("\n")}`);
  }
  if (held.has(version)) throw new Error(`The plugins are already at version ${version}.`);
  const next = Object.keys(versions).map((file) => {
    const text = readFileSync(join(plugins, file), "utf8").replace(
      lineOf(file),
      (whole, old: string) => whole.replace(`"${old}"`, `"${version}"`),
    );
    return { file, text };
  });
  for (const { file, text } of next) writeFileSync(join(plugins, file), text);
}

if (import.meta.main) {
  const [version, ...rest] = process.argv.slice(2);
  if (version === undefined || rest.length > 0) {
    console.error("Usage: node open/plugins/claude-code/scripts/set-version.ts <version>");
    process.exit(2);
  }
  const plugins = join(import.meta.dirname, "../..");
  try {
    setVersion(plugins, version);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
  execFileSync(
    "pnpm",
    ["--filter", "./open/plugins/*", "--if-present", "run", "/^(build|bundle)$/"],
    {
      cwd: join(plugins, "../.."),
      stdio: "inherit",
    },
  );
  console.log(
    `Set every plugin to ${version} and rebuilt each plugin's dist/. Commit them together.`,
  );
}
