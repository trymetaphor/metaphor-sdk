// The command the person runs in a terminal: `node <plugin>/dist/command.mjs …` (controls.ts).
import { printAnswer } from "@metaphorlabs/claude-code-plugin/core";
import { commandOutput } from "./controls.ts";

void printAnswer((onNotice) =>
  commandOutput(process.argv.slice(2), process.env, { onNotice }),
).then((code) => {
  process.exitCode = code;
});
