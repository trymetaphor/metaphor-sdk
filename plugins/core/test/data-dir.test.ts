import { describe, expect, it } from "vitest";
import { pluginDataDir } from "../src/data-dir.ts";

describe("a plugin's data folder", () => {
  it("sits in each system's per-user data folder, under a plain lowercase name", () => {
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
    for (const name of ["", ".", "..", "../cursor", "a/b", "a\\b", "Cursor", "x y"]) {
      expect(() => pluginDataDir(name, {}, "darwin", "/Users/someone")).toThrow("folder name");
    }
  });

  it("is nowhere when the system names no absolute folder", () => {
    expect(pluginDataDir("opencode", {}, "linux", "")).toBeUndefined();
    expect(pluginDataDir("opencode", {}, "darwin", "relative")).toBeUndefined();
    expect(pluginDataDir("opencode", { XDG_DATA_HOME: "relative" }, "linux", "/home/someone")).toBe(
      "/home/someone/.local/share/metaphor/opencode",
    );
  });
});
