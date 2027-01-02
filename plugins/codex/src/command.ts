// Capture's controls for Codex: `node <plugin>/dist/command.mjs [status | on | allow | off |
// forget-session]`, run by the person in a terminal. Codex has no command that only the person can
// run, so the model can never turn capture on. It prints what the core's runCommand says,
// and exits 1 for words it doesn't know or an unexpected error. That error prints a fixed line,
// never its message, which could hold a path.

import {
  argsOf,
  failedText,
  GrantStore,
  type Notice,
  noDataText,
  printAnswer,
  runCommand,
  useHost,
} from "@metaphorlabs/claude-code-plugin/core";
import { wordsLast } from "@metaphorlabs/plugin-core/args";
import { CODEX } from "./host.ts";

async function main(onNotice: (notice: Notice) => void): Promise<string> {
  useHost(CODEX);
  const { dataDir, session, words } = argsOf(wordsLast(process.argv.slice(2)), process.env);
  if (dataDir === undefined) return noDataText();
  try {
    return await runCommand(words, {
      dataDir,
      session,
      store: new GrantStore(dataDir),
      env: process.env,
      onNotice,
    });
  } catch (error) {
    return failedText(dataDir, undefined, error);
  }
}

void printAnswer(main).then((code) => {
  process.exitCode = code;
});
