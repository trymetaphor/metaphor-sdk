// The importer's record of what it sent: kept in the folder, never committed, never holding
// content or a path, and one run at a time.

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { emptyTarget, lockState, readState, writeState } from "../src/state.ts";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "brain-state-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const FILE = {
  content: "c".repeat(64),
  ids: ["p-0123456789abcdef0123456789abcdef"],
  memories: ["4f1c9a7e2b8d06c3a5e9f17b20d4c8e6"],
  written: true,
  replaces: [],
};

describe("state", () => {
  it("starts empty where there is none", async () => {
    const state = await readState(root);
    expect(state).toEqual({ version: 1, targets: {} });
  });

  it("keeps what it is given, by target", async () => {
    const state = await readState(root);
    const target = emptyTarget();
    target.files["p-0123456789abcdef0123456789abcdef"] = FILE;
    target.forget.push("p-x");
    state.targets["https://api.example.test personal brain"] = target;
    await writeState(root, state);

    expect(await readState(root)).toEqual(state);
  });

  it("is kept where only its owner reads it, and tells git to leave it out", async () => {
    await writeState(root, await readState(root));
    const file = join(root, ".metaphor", "brain.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(root, ".metaphor", ".gitignore"), "utf8")).toBe("*\n");
  });

  it("refuses a record it can't read, rather than send everything again", async () => {
    mkdirSync(join(root, ".metaphor"));
    writeFileSync(join(root, ".metaphor", "brain.json"), "{not json");
    await expect(readState(root)).rejects.toThrow(/brain\.json/);

    writeFileSync(
      join(root, ".metaphor", "brain.json"),
      JSON.stringify({ version: 1, targets: { t: { files: { x: { content: 1 } }, forget: [] } } }),
    );
    await expect(readState(root)).rejects.toThrow(/brain\.json/);

    writeFileSync(join(root, ".metaphor", "brain.json"), JSON.stringify({ version: 9 }));
    await expect(readState(root)).rejects.toThrow(/brain\.json/);
  });

  it("never writes through a link at .metaphor or in it", async () => {
    const elsewhere = mkdtempSync(join(tmpdir(), "brain-elsewhere-"));
    try {
      writeFileSync(join(elsewhere, "precious"), "keep me");
      mkdirSync(join(root, ".metaphor"));
      symlinkSync(join(elsewhere, "precious"), join(root, ".metaphor", ".gitignore"));
      await writeState(root, { version: 1, targets: {} });
      expect(readFileSync(join(elsewhere, "precious"), "utf8")).toBe("keep me");

      rmSync(join(root, ".metaphor"), { recursive: true });
      symlinkSync(elsewhere, join(root, ".metaphor"));
      await expect(readState(root)).rejects.toThrow(/not a folder/);
      await expect(writeState(root, { version: 1, targets: {} })).rejects.toThrow(/not a folder/);
      expect(existsSync(join(elsewhere, "brain.json"))).toBe(false);
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it("lets one run at a time hold the folder", async () => {
    const unlock = await lockState(root);
    await expect(lockState(root)).rejects.toThrow(/another import/i);
    await unlock();
    const again = await lockState(root);
    await again();
  });
});
