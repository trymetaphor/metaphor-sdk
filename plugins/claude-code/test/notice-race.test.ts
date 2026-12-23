// Two hooks that both find no mark: the second gets the lock once the first has told the person.

import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { claimNotice } from "../src/notice.ts";
import { SIGNED_IN_FILE } from "../src/policy.ts";
import { markTold } from "../src/told.ts";

vi.mock("../src/sender.ts", async (original) => {
  const sender = await original<typeof import("../src/sender.ts")>();
  return {
    ...sender,
    takeLock(dataDir: string, now: number, name?: string) {
      markTold(dataDir);
      return sender.takeLock(dataDir, now, name);
    },
  };
});

it("a hook that waited while another told the person says nothing", () => {
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "notice-race-")));
  try {
    writeFileSync(join(dataDir, "capture.json"), JSON.stringify({ on: true }));
    writeFileSync(join(dataDir, SIGNED_IN_FILE), "");
    expect(claimNotice(dataDir)).toBeUndefined();
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
