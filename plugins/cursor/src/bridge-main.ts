// The program behind the local tools server (bridge.ts): `node <plugin>/local-tools/start.mjs`, which
// Cursor starts from local-tools/mcp.json. It writes answers on stdout and nothing anywhere else.
//
// It ends with the Cursor that started it: when the pipe closes, and when its parent is no longer the
// one it was started by, in case the pipe outlives it.

import { fileURLToPath } from "node:url";
import { GrantStore, useHost } from "@metaphorlabs/claude-code-plugin/core";
import { REFUSED_ENV, startSend } from "@metaphorlabs/claude-code-plugin/setup";
import { Bridge, Lines } from "./bridge.ts";
import { cursorDataDir } from "./data-dir.ts";
import { CURSOR } from "./host.ts";
import { cursorSetup, cursorStart } from "./setup.ts";

/** The renewer, built beside this file. */
const RENEWER_ENTRY = "tools-refresh-main.mjs";
const PARENT_CHECK_MS = 2_000;

function main(): void {
  const parent = process.ppid;
  const dataDir = cursorDataDir(process.env);
  if (!cursorSetup.offered() || dataDir === undefined) return;
  // What started it has gone already, and the system has taken it over.
  if (parent === 1) return;
  // Asked once: it holds for as long as the parent does.
  const started = cursorStart();
  useHost({ ...CURSOR, onlyStartedSince: () => started?.at });
  const entry = fileURLToPath(new URL(`./${RENEWER_ENTRY}`, import.meta.url));
  const bridge = new Bridge({
    dataDir,
    startedFrom: started?.from,
    store: new GrantStore(dataDir, { slot: "tools" }),
    startRenewal: (refused) =>
      startSend(dataDir, {
        entry,
        ...(refused === undefined ? {} : { set: { [REFUSED_ENV]: String(refused) } }),
      }),
    write: (line) => {
      process.stdout.write(`${line}\n`);
    },
  });
  const lines = new Lines((line) => {
    if (process.ppid !== parent) process.exit(0);
    void bridge.take(line);
  });
  const end = (): void => process.exit(0);
  setInterval(() => {
    if (process.ppid !== parent) end();
  }, PARENT_CHECK_MS);
  process.stdout.on("error", end);
  process.stdin.on("error", end);
  process.stdin.on("end", end);
  process.stdin.on("close", end);
  process.stdin.on("data", (chunk) => {
    lines.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  });
}

main();
