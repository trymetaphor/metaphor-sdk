// The memory tools' headers helper: `node dist/headers-main.mjs --data <folder>`, built from this
// file. Claude Code runs it each time it connects and reads the headers from its stdout. It fills
// in `${CLAUDE_PLUGIN_DATA}` in the command, and doesn't set it in the environment (seen on 2.1.358).

import { fileURLToPath } from "node:url";
import { callerPid } from "./agent-process.ts";
import { argsOf } from "./command.ts";
import { GrantStore } from "./core.ts";
import { toolsHeaders } from "./headers.ts";
import { startSend } from "./send.ts";
import { setupOffered } from "./setup-line.ts";

/** The renewer, built beside this file. */
const RENEWER_ENTRY = "tools-refresh-main.mjs";

async function main(): Promise<void> {
  const { dataDir } = argsOf(process.argv.slice(2), process.env);
  // Where setup isn't offered, Claude Code's own sign-in serves, as if there were no helper.
  const offered = setupOffered();
  // Claude Code runs the helper itself and doesn't name its process (seen on 2.1.358).
  const caller = offered ? callerPid() : undefined;
  const entry = fileURLToPath(new URL(`./${RENEWER_ENTRY}`, import.meta.url));
  const headers =
    dataDir === undefined || !offered
      ? {}
      : await toolsHeaders({
          dataDir,
          // From where this file is: Claude Code may not name the plugin's folder to a helper either.
          pluginRoot: fileURLToPath(new URL("..", import.meta.url)),
          unclear: caller === "unclear",
          env: { ...process.env, CLAUDE_PID: caller },
          store: new GrantStore(dataDir, { slot: "tools" }),
          startRenewal: () => startSend(dataDir, { entry }),
        });
  process.stdout.write(`${JSON.stringify(headers)}\n`, () => process.exit(0));
}

void main();
