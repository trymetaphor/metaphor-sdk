import { describe, expect, it } from "vitest";
import { cursorDataDir, pluginDataDir, withCursorData } from "../src/data-dir.ts";

describe("the Cursor plugin's data folder", () => {
  it("sits in each system's per-user data folder", () => {
    expect(cursorDataDir({}, "darwin", "/Users/someone")).toBe(
      "/Users/someone/Library/Application Support/Metaphor/cursor",
    );
    expect(cursorDataDir({}, "linux", "/home/someone")).toBe(
      "/home/someone/.local/share/metaphor/cursor",
    );
    expect(cursorDataDir({ XDG_DATA_HOME: "/data/someone" }, "linux", "/home/someone")).toBe(
      "/data/someone/metaphor/cursor",
    );
    expect(
      cursorDataDir({ LOCALAPPDATA: "C:\\Users\\someone\\AppData\\Local" }, "win32", ""),
    ).toMatch(/Metaphor.cursor$/);
  });

  it("is nowhere when the system names no absolute folder", () => {
    expect(cursorDataDir({}, "linux", "")).toBeUndefined();
    expect(cursorDataDir({}, "darwin", "relative")).toBeUndefined();
    expect(cursorDataDir({}, "win32", "C:\\Users\\someone")).toBeUndefined();
    expect(cursorDataDir({ XDG_DATA_HOME: "relative" }, "linux", "/home/someone")).toBe(
      "/home/someone/.local/share/metaphor/cursor",
    );
  });

  it("replaces a CLAUDE_PLUGIN_DATA Claude Code's hooks left, or removes it", () => {
    const env = { CLAUDE_PLUGIN_DATA: "/claude/data", PATH: "/bin" };
    expect(withCursorData(env, "/cursor/data")).toEqual({
      CLAUDE_PLUGIN_DATA: "/cursor/data",
      PATH: "/bin",
    });
    expect(withCursorData(env, undefined)).toEqual({ PATH: "/bin" });
    expect(env.CLAUDE_PLUGIN_DATA).toBe("/claude/data");
  });

  it("names another host's folder the same way, and only a plain lowercase name", () => {
    expect(pluginDataDir("opencode", {}, "darwin", "/Users/someone")).toBe(
      "/Users/someone/Library/Application Support/Metaphor/opencode",
    );
    expect(pluginDataDir("opencode", {}, "linux", "/home/someone")).toBe(
      "/home/someone/.local/share/metaphor/opencode",
    );
    expect(
      pluginDataDir(
        "opencode",
        { LOCALAPPDATA: "C:\\Users\\someone\\AppData\\Local" },
        "win32",
        "",
      ),
    ).toMatch(/Metaphor.opencode$/);
    expect(pluginDataDir("cursor", {}, "darwin", "/Users/someone")).toBe(
      cursorDataDir({}, "darwin", "/Users/someone"),
    );
    for (const name of ["", ".", "..", "../cursor", "a/b", "a\\b", "Cursor", "x y"]) {
      expect(() => pluginDataDir(name, {}, "darwin", "/Users/someone")).toThrow("folder name");
    }
  });
});
