// Every Metaphor plugin shares one version (stage-6-launch D139). It lives in each plugin's
// package.json and manifests (.claude-plugin/plugin.json, .cursor-plugin/plugin.json,
// .grok-plugin/plugin.json, or a plugin.json at the plugin's root, as ChatGPT's is), and in this
// plugin's src/version.ts, which capture sends and the Cursor, Codex and OpenCode plugins bundle.
// Claude Code keeps users on their cached copy until plugin.json's version changes, so a release
// that raises one file and not the others ships code nobody receives, or names the wrong version
// in what it sends. scripts/set-version.ts raises every file together.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readVersions, setVersion, versionFiles } from "../scripts/set-version.ts";

// tooling/checks/plugin-version.test.ts holds the real open/plugins to one version. These tests
// work on a made-up plugins folder, so they read no other plugin's files.
const PLUGIN_VERSION = "0.1.0";

const json = (fields: Record<string, string>): string =>
  `{\n${Object.entries(fields)
    .map(([key, value]) => `  "${key}": "${value}",`)
    .join("\n")}\n  "private": true\n}\n`;

/** A plugins folder laid out as open/plugins is, every file at PLUGIN_VERSION. */
const TREE: Record<string, string> = {
  "chatgpt/plugin.json": json({ name: "metaphor", version: PLUGIN_VERSION }),
  "chatgpt/mcp.json": `{\n  "version": "9.9.9",\n}\n`,
  "claude-code/.claude-plugin/plugin.json": json({ name: "metaphor", version: PLUGIN_VERSION }),
  "claude-code/package.json": json({ name: "cc", version: PLUGIN_VERSION }),
  "claude-code/src/version.ts": `// The version.\nexport const PLUGIN_VERSION = "${PLUGIN_VERSION}";\n`,
  "claude-code/hooks/hooks.json": `{\n  "version": 1\n}\n`,
  "codex/package.json": json({ name: "codex", version: PLUGIN_VERSION }),
  "cursor/.cursor-plugin/plugin.json": json({ name: "metaphor", version: PLUGIN_VERSION }),
  "cursor/package.json": json({ name: "cursor", version: PLUGIN_VERSION }),
  "grok/.cursor-plugin/plugin.json": json({ name: "metaphor", version: PLUGIN_VERSION }),
  "grok/.grok-plugin/plugin.json": json({ name: "metaphor", version: PLUGIN_VERSION }),
  "grok/mcp.json": `{\n  "version": "9.9.9",\n}\n`,
  "opencode/package.json": json({ name: "opencode", version: PLUGIN_VERSION }),
};

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fresh made-up plugins folder, and the files in it that hold the version. */
function copy(): { dir: string; files: string[] } {
  const dir = mkdtempSync(join(tmpdir(), "metaphor-version-"));
  made.push(dir);
  for (const [file, text] of Object.entries(TREE)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return { dir, files: versionFiles(dir) };
}

const read = (dir: string, file: string): string => readFileSync(join(dir, file), "utf8");

describe("versionFiles", () => {
  it("finds every plugin's package.json and manifests, and src/version.ts, and nothing else", () => {
    expect(copy().files).toEqual([
      "chatgpt/plugin.json",
      "claude-code/.claude-plugin/plugin.json",
      "claude-code/package.json",
      "claude-code/src/version.ts",
      "codex/package.json",
      "cursor/.cursor-plugin/plugin.json",
      "cursor/package.json",
      "grok/.cursor-plugin/plugin.json",
      "grok/.grok-plugin/plugin.json",
      "opencode/package.json",
    ]);
  });

  it("finds a plugin added later, without listing it anywhere", () => {
    const { dir } = copy();
    mkdirSync(join(dir, "zed/.zed-plugin"), { recursive: true });
    writeFileSync(join(dir, "zed/package.json"), json({ name: "z", version: PLUGIN_VERSION }));
    writeFileSync(join(dir, "zed/.zed-plugin/plugin.json"), json({ version: PLUGIN_VERSION }));
    expect(versionFiles(dir)).toContain("zed/package.json");
    expect(versionFiles(dir)).toContain("zed/.zed-plugin/plugin.json");
  });
});

describe("setVersion", () => {
  it("raises every plugin's files together", () => {
    const { dir, files } = copy();
    setVersion(dir, "0.4.0");
    const versions = readVersions(dir);
    expect(Object.keys(versions)).toEqual(files);
    expect(new Set(Object.values(versions))).toEqual(new Set(["0.4.0"]));
  });

  it("changes nothing in the files but the version", () => {
    const { dir, files } = copy();
    const before = files.map((file) => read(dir, file));
    setVersion(dir, "1.2.3");
    expect(files.map((file) => read(dir, file))).toEqual(
      before.map((text) => text.replace(`"${PLUGIN_VERSION}"`, '"1.2.3"')),
    );
  });

  it("takes a pre-release", () => {
    const { dir } = copy();
    setVersion(dir, "0.2.0-rc.1");
    expect(readVersions(dir)["grok/.grok-plugin/plugin.json"]).toBe("0.2.0-rc.1");
  });

  it.each([
    "",
    "1",
    "1.2",
    "v1.2.3",
    "01.2.3",
    "1.2.3 ",
    "1.2.3\n",
    '1.2.3"',
    "1.2.3-",
    "1.2.3+build",
  ])("refuses %j and writes nothing", (bad) => {
    const { dir, files } = copy();
    const before = files.map((file) => read(dir, file));
    expect(() => setVersion(dir, bad)).toThrow(/version/);
    expect(files.map((file) => read(dir, file))).toEqual(before);
  });

  it("refuses a version it already has", () => {
    const { dir } = copy();
    expect(() => setVersion(dir, PLUGIN_VERSION)).toThrow(/already/);
  });

  it("refuses files whose versions disagree, names the odd one, and writes nothing", () => {
    const { dir, files } = copy();
    setVersion(dir, "0.3.0");
    const odd = "grok/.grok-plugin/plugin.json";
    writeFileSync(join(dir, odd), read(dir, odd).replace('"0.3.0"', '"0.4.0"'));
    const before = files.map((file) => read(dir, file));
    expect(() => setVersion(dir, "0.5.0")).toThrow(/disagree.*grok\/\.grok-plugin\/plugin\.json/s);
    expect(files.map((file) => read(dir, file))).toEqual(before);
  });

  it("refuses a plugin-root manifest whose version drifted, names it, and writes nothing", () => {
    const { dir, files } = copy();
    const odd = "chatgpt/plugin.json";
    writeFileSync(join(dir, odd), read(dir, odd).replace(`"${PLUGIN_VERSION}"`, '"0.0.9"'));
    const before = files.map((file) => read(dir, file));
    expect(() => setVersion(dir, "0.5.0")).toThrow(/disagree.*chatgpt\/plugin\.json: 0\.0\.9/s);
    expect(files.map((file) => read(dir, file))).toEqual(before);
  });

  it("refuses a manifest that holds no version line, and writes nothing", () => {
    const { dir, files } = copy();
    writeFileSync(join(dir, "grok/.grok-plugin/plugin.json"), `{\n  "name": "metaphor"\n}\n`);
    const before = files.map((file) => read(dir, file));
    expect(() => setVersion(dir, "0.5.0")).toThrow(/exactly one line/);
    expect(files.map((file) => read(dir, file))).toEqual(before);
  });
});
