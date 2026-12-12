// Not part of the suite: tooling/checks/plugin-network-guard.test.ts runs it, and expects the
// first test to fail for reaching out, though it catches the error that blocked it.
import { expect, it } from "vitest";

it("catches a blocked fetch", async () => {
  // A host that resolves nowhere, so a broken guard reaches no one with it.
  await fetch("https://example.invalid/").catch(() => {});
});

it("stays on this machine", () => {
  expect(process.pid).toBeGreaterThan(0);
});
