// The detached renewer the headers helper starts (headers-main.ts): `node dist/tools-refresh-main.mjs`,
// with CLAUDE_PLUGIN_DATA naming the plugin's data folder. It prints nothing and always exits 0.

import { dataDirOf, GrantStore } from "./core.ts";
import { renewTools } from "./tools.ts";

async function main(): Promise<void> {
  const dataDir = dataDirOf(process.env);
  if (dataDir === undefined) return;
  try {
    await renewTools({ dataDir, store: new GrantStore(dataDir, { slot: "tools" }) });
  } catch {
    // Nothing to tell: the next connection near the token's end starts another.
  }
}

void main().finally(() => {
  process.exitCode = 0;
});
