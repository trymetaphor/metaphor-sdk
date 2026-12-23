// The command's own process counts the person as told what capture now also sends only when its
// answer had a reader (claude-code/src/print.ts).

import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { TOLD_FILE } from "../../claude-code/src/told.ts";
import { captureOnIn, runProgram } from "../../claude-code/test/told-process.ts";

let root: string;
let dataDir: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "codex-told-")));
  dataDir = join(root, "data");
  captureOnIn(dataDir);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

it("marks the line as said once it is out, and not when no one was there to read it", async () => {
  const program = new URL("../src/command.ts", import.meta.url);
  const status = (readerGone: boolean) =>
    runProgram(program, ["--data", dataDir, "status"], { HOME: root }, { readerGone });
  expect(await status(true)).toEqual({ code: 1, out: "", err: "" });
  expect(existsSync(join(dataDir, TOLD_FILE))).toBe(false);
  const read = await status(false);
  expect(read.code).toBe(0);
  expect(read.out).toContain(
    "now also sends which conversation a message belongs to, from the next session you start or resume in Codex.",
  );
  expect(existsSync(join(dataDir, TOLD_FILE))).toBe(true);
});
