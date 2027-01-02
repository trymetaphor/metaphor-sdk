// The bundle OpenCode installs (package.json's bundle). OpenCode loads the plugin inside its own
// server, which runs under Bun, so the bundle must stand alone: it carries recall, refresh and
// capture inside it, imports only Node's own modules, and ships no entry the core would spawn.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = new URL("../", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("package.json", ROOT), "utf8")) as {
  scripts: Record<string, string>;
  exports: Record<string, string>;
  files: string[];
};

let out: string;

beforeAll(() => {
  out = realpathSync(mkdtempSync(join(tmpdir(), "opencode-dist-")));
  const words = (manifest.scripts.bundle ?? "").split(" ");
  const at = words.indexOf("--out-dir");
  expect(at).toBeGreaterThan(0);
  words[at + 1] = out;
  const [command, ...args] = words;
  const built = spawnSync("pnpm", ["exec", command as string, ...args], {
    cwd: new URL(".", ROOT),
    encoding: "utf8",
    timeout: 120_000,
  });
  expect(built.status, built.stderr).toBe(0);
}, 150_000);

afterAll(() => {
  rmSync(out, { recursive: true, force: true });
});

const bundles = () => readdirSync(out).filter((name) => name.endsWith(".mjs"));

/** Every module a bundle imports, statically or by `import()`. */
function importsOf(source: string): string[] {
  const found = new Set<string>();
  for (const match of source.matchAll(/\bfrom\s+"([^"]+)"|\bimport\s*\(\s*"([^"]+)"\s*\)/g)) {
    const name = match[1] ?? match[2];
    if (name !== undefined) found.add(name);
  }
  for (const match of source.matchAll(/^import\s+"([^"]+)"/gm)) {
    if (match[1] !== undefined) found.add(match[1]);
  }
  return [...found];
}

describe("package.json", () => {
  // OpenCode installs a plugin from GitHub with npm's own code, as in `github:owner/repo#main::path:folder`.
  // For a Git package with any of these, npm first installs its dev dependencies, whether or not
  // scripts are off (pacote 21.5's lib/git.js). It can't read `workspace:` or `catalog:`, so the
  // install would stop there.
  it("has no script that makes npm prepare a Git package", () => {
    for (const name of ["postinstall", "build", "preinstall", "install", "prepack", "prepare"]) {
      expect(manifest.scripts).not.toHaveProperty(name);
    }
    expect(manifest).not.toHaveProperty("workspaces");
  });
});

describe("the bundle", () => {
  it("imports nothing but Node's modules and its own chunks", () => {
    const outside = bundles().flatMap((name) =>
      importsOf(readFileSync(join(out, name), "utf8")).filter(
        (spec) => !spec.startsWith("node:") && !spec.startsWith("./"),
      ),
    );
    expect(outside).toEqual([]);
  });

  it("carries recall and refresh inside it, with no import of the Cursor plugin", () => {
    const text = bundles()
      .map((name) => readFileSync(join(out, name), "utf8"))
      .join("\n");
    expect(text).not.toContain("@metaphorlabs/cursor-plugin");
    expect(text).not.toContain("@metaphorlabs/claude-code-plugin");
    expect(text).toContain("metaphor-recalled-memory");
  });

  it("ships no sender or refresher for the core to spawn, so nothing runs outside OpenCode", () => {
    expect(existsSync(join(out, "send-main.mjs"))).toBe(false);
    expect(existsSync(join(out, "refresh-main.mjs"))).toBe(false);
  });

  it("answers OpenCode's plugin from each export", async () => {
    for (const target of new Set(Object.values(manifest.exports))) {
      const file = join(out, target.replace(/^\.\/dist\//, ""));
      const loaded = (await import(pathToFileURL(file).href)) as {
        default: { id: string; setup: unknown };
      };
      expect(loaded.default.id).toBe("metaphor");
      expect(typeof loaded.default.setup).toBe("function");
    }
  });

  it("is what the package ships", () => {
    expect(manifest.files).toEqual(["dist", "README.md", "LICENSE"]);
  });
});
