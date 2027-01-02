// The detached renewer the local tools server starts (bridge-main.ts): `node
// dist/tools-refresh-main.mjs`, with CLAUDE_PLUGIN_DATA naming Cursor's data folder. It prints nothing
// and always exits 0.

import { dataDirOf, GrantStore, useHost } from "@metaphorlabs/claude-code-plugin/core";
import { refusedIn, renewTools } from "@metaphorlabs/claude-code-plugin/setup";
import { CURSOR } from "./host.ts";

async function main(): Promise<void> {
  useHost(CURSOR);
  const dataDir = dataDirOf(process.env);
  if (dataDir === undefined) return;
  try {
    const refused = refusedIn(process.env);
    await renewTools({
      dataDir,
      store: new GrantStore(dataDir, { slot: "tools" }),
      ...(refused === undefined ? {} : { refused }),
    });
  } catch {
    // Nothing to tell: the next message near the token's end starts another.
  }
}

void main().finally(() => {
  process.exitCode = 0;
});
