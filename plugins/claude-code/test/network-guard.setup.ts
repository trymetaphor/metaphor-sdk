// The vitest setup every plugin's tests load: the test that tried to leave this machine fails,
// naming the host (network-guard.ts).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, expect } from "vitest";
import { forgetOwnAddresses, guardNetwork, takeBlocked } from "./network-guard.ts";

const dir = mkdtempSync(join(tmpdir(), "network-guard-"));
guardNetwork(join(dir, "blocked.log"));

function check(): void {
  const blocked = takeBlocked();
  if (blocked.length === 0) return;
  const test = expect.getState().currentTestName ?? "a hook outside any test";
  throw new Error(`${test} tried to leave this machine: ${blocked.join("; ")}`);
}

afterEach(() => {
  forgetOwnAddresses();
  check();
});
afterAll(() => {
  check();
  rmSync(dir, { recursive: true, force: true });
});
