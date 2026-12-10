// Reading and writing a settings file so that it is never half written, keeps its mode and
// links, and loses no change made since the person saw the diff.

import { lstat, mkdir, readdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readSettings, writeSettings } from "../src/settings-file.ts";
import { type Machine, machine } from "./fixtures.ts";

let m: Machine;
beforeEach(async () => {
  m = await machine();
});
afterEach(() => m.cleanup());

describe("readSettings", () => {
  it("says a missing file is missing", async () => {
    const path = join(m.home, ".cursor", "mcp.json");
    expect(await readSettings(path)).toEqual({ kind: "missing", path });
  });

  it("reads a file and its mode", async () => {
    const path = await m.file(".cursor/mcp.json", "{}\n");
    expect(await readSettings(path)).toMatchObject({ kind: "file", path, text: "{}\n" });
  });

  it("follows a link to the file it points to", async () => {
    const real = await m.file("dotfiles/mcp.json", "{}\n");
    await mkdir(join(m.home, ".cursor"));
    const link = join(m.home, ".cursor", "mcp.json");
    await symlink(real, link);
    expect(await readSettings(link)).toMatchObject({ kind: "file", path: real });
  });

  it("won't read a link to nothing, a folder or a large file", async () => {
    await mkdir(join(m.home, ".cursor"));
    const dangling = join(m.home, ".cursor", "mcp.json");
    await symlink(join(m.home, "gone.json"), dangling);
    expect(await readSettings(dangling)).toMatchObject({ kind: "unreadable" });
    expect(await readSettings(m.home)).toMatchObject({ kind: "unreadable" });
    const big = await m.file("big.json", `{"a":"${"x".repeat(1024 * 1024)}"}`);
    expect(await readSettings(big)).toMatchObject({ kind: "unreadable" });
  });
});

describe("writeSettings", () => {
  it("replaces the file and keeps its mode", async () => {
    const path = await m.file(".cursor/mcp.json", "{}\n");
    await (await import("node:fs/promises")).chmod(path, 0o640);
    await writeSettings(path, "{}\n", '{"a":1}\n');
    expect(await readFile(path, "utf8")).toBe('{"a":1}\n');
    expect((await stat(path)).mode & 0o777).toBe(0o640);
    expect(await readdir(join(m.home, ".cursor"))).toEqual(["mcp.json"]);
  });

  it("makes a new file, and its folder, readable by its owner alone", async () => {
    const path = join(m.home, ".config", "opencode", "opencode.json");
    await writeSettings(path, undefined, "{}\n");
    expect(await readFile(path, "utf8")).toBe("{}\n");
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await stat(join(m.home, ".config", "opencode"))).mode & 0o777).toBe(0o700);
  });

  it("writes through a link and keeps the link", async () => {
    const real = await m.file("dotfiles/mcp.json", "{}\n");
    await mkdir(join(m.home, ".cursor"));
    const link = join(m.home, ".cursor", "mcp.json");
    await symlink(real, link);
    const read = await readSettings(link);
    if (read.kind !== "file") throw new Error(read.kind);
    await writeSettings(read.path, read.text, '{"a":1}\n');
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect(await readFile(real, "utf8")).toBe('{"a":1}\n');
  });

  it("leaves a file that changed since it was read", async () => {
    const path = await m.file(".cursor/mcp.json", "{}\n");
    await writeFile(path, '{"mine":1}\n');
    await expect(writeSettings(path, "{}\n", '{"a":1}\n')).rejects.toThrow(/changed/);
    expect(await readFile(path, "utf8")).toBe('{"mine":1}\n');
    expect(await readdir(join(m.home, ".cursor"))).toEqual(["mcp.json"]);
  });

  it("leaves a file that appeared since it was found missing", async () => {
    const path = await m.file(".cursor/mcp.json", '{"mine":1}\n');
    await expect(writeSettings(path, undefined, '{"a":1}\n')).rejects.toThrow(/changed/);
    expect(await readFile(path, "utf8")).toBe('{"mine":1}\n');
  });
});
