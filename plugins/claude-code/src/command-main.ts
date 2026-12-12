// The program skills/capture/SKILL.md runs: `node dist/command-main.mjs`, built from this file.
// `/metaphor:capture recall …` reaches recall's controls, as `recall …` does in Cursor's.
//
// It prints what the controls say and always exits 0: a command that fails aborts the whole
// skill, with nothing said. An unexpected error prints a fixed line, never its message, which
// could hold a path.

import { argsOf } from "./command.ts";
import { runControls } from "./controls.ts";
import { GrantStore } from "./token-store.ts";

async function main(): Promise<string> {
  const { dataDir, session, words } = argsOf(process.argv.slice(2), process.env);
  if (dataDir === undefined) return "Metaphor couldn't find its data folder.";
  try {
    return await runControls(words, {
      dataDir,
      session,
      store: new GrantStore(dataDir),
      recallStore: new GrantStore(dataDir, { slot: "recall" }),
    });
  } catch {
    return "Metaphor failed. Run /metaphor:capture status to see where capture and recall stand.";
  }
}

void main()
  .then((text) => process.stdout.write(`${text}\n`))
  .finally(() => {
    process.exitCode = 0;
  });
