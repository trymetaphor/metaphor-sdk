#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { main } from "./cli.ts";
import { nodeHost } from "./host.ts";

const terminal = process.stdin.isTTY && process.stdout.isTTY;

process.exitCode = await main(
  process.argv.slice(2),
  {
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
    ask: terminal
      ? async (question) => {
          const prompt = createInterface({ input: process.stdin, output: process.stdout });
          try {
            return await prompt.question(question);
          } finally {
            prompt.close();
          }
        }
      : undefined,
  },
  nodeHost(),
);
