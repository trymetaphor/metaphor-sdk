// The program `/metaphor:setup` runs: `node dist/setup-main.mjs`, built from this file.

import { printAnswer } from "./print.ts";
import { setupOutput } from "./setup-controls.ts";

void printAnswer((onNotice) => setupOutput(process.argv.slice(2), process.env, onNotice)).then(
  (code) => {
    process.exitCode = code;
  },
);
