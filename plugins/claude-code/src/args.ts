// The core reads the person's words only after `--`, as Claude Code's skill passes them. A person
// in a terminal types `on --data <folder>`, so the flags are read wherever they sit and every
// other argument is a word.
export function wordsLast(argv: readonly string[]): string[] {
  const flags: string[] = [];
  const words: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined || arg === "--") continue;
    const value = argv[i + 1];
    if ((arg === "--data" || arg === "--session") && value !== undefined) {
      flags.push(arg, value);
      i += 1;
    } else words.push(arg);
  }
  return [...flags, "--", ...words];
}
