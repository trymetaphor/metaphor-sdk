// The detached refresher recall starts (the plugin core's recall.ts, startRefresh): `node dist/refresh-main.mjs`,
// with CLAUDE_PLUGIN_DATA naming Cursor's data folder. It prints nothing and always exits 0.

import { dataDirOf, GrantStore, useHost } from "@metaphorlabs/claude-code-plugin/core";
import { refreshRecall } from "@metaphorlabs/plugin-core/refresh";
import { CURSOR } from "./host.ts";

async function main(): Promise<void> {
  useHost(CURSOR);
  const dataDir = dataDirOf(process.env);
  if (dataDir === undefined) return;
  try {
    await refreshRecall({ dataDir, store: new GrantStore(dataDir, { slot: "recall" }) });
  } catch {
    // Nothing to tell: the next prompt near the token's end starts another.
  }
}

void main().finally(() => {
  process.exitCode = 0;
});
