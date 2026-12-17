// The command the person runs in a terminal: `node <plugin>/dist/command.mjs …` (controls.ts).
import { exitCodeOf } from "@metaphorlabs/claude-code-plugin/core";
import { commandOutput } from "./controls.ts";

void commandOutput(process.argv.slice(2), process.env).then((text) => {
  process.stdout.write(`${text}\n`);
  process.exitCode = exitCodeOf(text);
});
