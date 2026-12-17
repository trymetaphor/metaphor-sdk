// The program skills/capture/SKILL.md runs: `node dist/command-main.mjs`, built from this file.
// `/metaphor:capture recall …` reaches recall's controls, as `recall …` does in Cursor's. The skill
// passes `--typed`: the person's words come from the UserPromptExpansion hook (typed.ts), never
// from the command line, which a shell reads.
//
// It prints what the controls say, and exits 1 for words it doesn't know or an
// unexpected error. Claude Code then shows the person the text as a failed command.

import { exitCodeOf } from "./command.ts";
import { commandOutput } from "./controls.ts";

void commandOutput(process.argv.slice(2), process.env).then((text) => {
  process.stdout.write(`${text}\n`);
  process.exitCode = exitCodeOf(text);
});
