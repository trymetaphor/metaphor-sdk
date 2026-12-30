// An off turns the use off, and only then reads whose sign-in is kept. In the other order, a setup that
// ran whole between the two would be turned off, with its sign-in left kept and live.

import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const between = vi.hoisted(() => ({ run: (): void => {} }));
vi.mock(import("../src/capture.ts"), async (original) => {
  const real = await original();
  return {
    ...real,
    turnOff: (dataDir) => {
      between.run();
      real.turnOff(dataDir);
    },
  };
});
vi.mock(import("../src/recall.ts"), async (original) => {
  const real = await original();
  return {
    ...real,
    setRecall: (dataDir, on) => {
      between.run();
      real.setRecall(dataDir, on);
    },
  };
});

const { disconnectCapture } = await import("../src/account.ts");
const { endRecall } = await import("../src/recall-command.ts");
const { markSignIn } = await import("../src/signed-in-since.ts");
const { GrantStore } = await import("../src/token-store.ts");
const { exampleGrant } = await import("./recall-fixtures.ts");

let dataDir: string;
beforeEach(() => {
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), "off-order-")));
});
afterEach(() => {
  between.run = () => {};
  rmSync(dataDir, { recursive: true, force: true });
});

it.each(["capture", "recall"] as const)(
  "a setup marked before %s was off is ended too",
  async (slot) => {
    const store = new GrantStore(dataDir, { system: undefined, slot });
    const grant = exampleGrant({});
    await store.write(grant);
    let marked = false;
    between.run = () => {
      if (marked) return;
      marked = true;
      markSignIn(dataDir, Date.now(), grant.clientId, {});
    };
    const part = { store, fetch: async () => new Response("") };
    const { left } =
      slot === "capture"
        ? await disconnectCapture(dataDir, part)
        : await endRecall({ dataDir, ...part });
    expect([marked, left, await store.read(Date.now())]).toEqual([true, undefined, undefined]);
  },
);
