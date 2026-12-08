// The detached sender the core's startSend runs: `node dist/send-main.mjs`, started from beside
// dist/hook.mjs with CLAUDE_PLUGIN_DATA naming Cursor's data folder. It names Cursor as its host
// before it reads or sends anything, so the turns go out as Cursor's, with Cursor's grant.
//
// It prints nothing and always exits 0. What happened is in the counts the next send carries.

import {
  count,
  dataDirOf,
  GrantStore,
  runSender,
  useHost,
} from "@metaphoriclabs/claude-code-plugin/core";
import { CURSOR } from "./host.ts";

async function main(): Promise<void> {
  useHost(CURSOR);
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
