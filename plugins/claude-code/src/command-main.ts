// The program skills/capture/SKILL.md runs: `node dist/command-main.mjs`, built from this file.
// `/metaphor:capture recall …` reaches recall's controls, as `recall …` does in Cursor's. The skill
// passes `--typed`: the person's words come from the UserPromptExpansion hook (typed.ts), never
// from the command line, which a shell reads.
//
// It prints what the controls say, and exits 1 for words it doesn't know, an unexpected error or
// a text that couldn't be printed. Claude Code then shows the person the text as a failed command.

import { commandOutput } from "./controls.ts";
import { printAnswer } from "./print.ts";

void printAnswer((onNotice) =>
  commandOutput(process.argv.slice(2), process.env, undefined, undefined, onNotice),
).then((code) => {
  process.exitCode = code;
});
