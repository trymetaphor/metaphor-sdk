// The UserPromptExpansion hook: `node dist/typed-main.mjs`, built from this file. When the person
// runs `/metaphor:capture`, it keeps the words they typed after it for the skill's program
// (typed.ts), so the words never pass through a shell.
//
// It prints nothing and always exits 0: what this hook prints could reach the model's context,
// and an exit of 2 would block the command. A failure keeps no words, and the program then says
// it couldn't read them and changes nothing.

import { readStdin } from "./stdin.ts";
import { keepFromStdin } from "./typed.ts";

async function main(): Promise<void> {
  let stdin: string | undefined;
  try {
    stdin = await readStdin();
  } catch {
    stdin = undefined;
  }
  keepFromStdin(stdin, process.env, Date.now());
}

void main();
