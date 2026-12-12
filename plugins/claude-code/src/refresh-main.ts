// The detached refresher recall starts (recall.ts, startRefresh): `node dist/refresh-main.mjs`,
// with CLAUDE_PLUGIN_DATA naming the plugin's data folder. It prints nothing and always exits 0.

import { dataDirOf, GrantStore } from "./core.ts";
import { refreshRecall } from "./refresh.ts";

async function main(): Promise<void> {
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
