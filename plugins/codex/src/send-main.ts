// The detached sender the core's startSend runs: `node dist/send-main.mjs`, built from this file
// and started from beside dist/hook.mjs. It names Codex as its host before it reads or sends
// anything, so the turns go out as Codex's, with Codex's grant.
//
// It prints nothing and always exits 0, as a hook does. What happened is in the counts the next
// send carries.

import {
  count,
  dataDirOf,
  GrantStore,
  runSender,
  useHost,
} from "@metaphoriclabs/claude-code-plugin/core";
import { CODEX } from "./host.ts";

async function main(): Promise<void> {
  useHost(CODEX);
  const dataDir = dataDirOf(process.env);
  if (dataDir === undefined) return;
  try {
    await runSender({ dataDir, store: new GrantStore(dataDir) });
  } catch {
    try {
      count(dataDir, "hook_errors");
    } catch {
      // Nothing more can be done without printing.
    }
  }
}

void main().finally(() => {
  process.exitCode = 0;
});
