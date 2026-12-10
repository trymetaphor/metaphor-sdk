import { defineConfig } from "tsdown";

// The command, and the two modules the console reads: the addresses setup points at, and how
// each agent adds a server. jsonc-parser stays a dependency, installed beside the command.
export default defineConfig({
  entry: ["src/bin.ts", "src/addresses.ts", "src/agents.ts"],
  format: "esm",
  platform: "node",
  target: "node20",
  outDir: "dist",
  dts: true,
});
