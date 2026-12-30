import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { defineConfig } from "tsdown";

// dist/ is committed, because the hooks run it and a plugin installed from a marketplace
// is a git checkout with no build step. So the build is readable and reproducible: not
// minified, with source maps, file names without content hashes, and a header on each file
// naming the sources it was built from. CI rebuilds dist/ and fails if a byte differs.

const root = import.meta.dirname;

/** The id git gives a file's contents, so `git hash-object <file>` checks a source. */
function blobId(path: string): string {
  const contents = readFileSync(path);
  return createHash("sha1").update(`blob ${contents.byteLength}\0`).update(contents).digest("hex");
}

function header(moduleIds: readonly string[]): string {
  const sources = moduleIds
    .filter((id) => !id.startsWith("\0"))
    .map((id) => relative(root, id).split("\\").join("/"))
    .sort();
  return [
    "// Built from the source files below by tsdown. Don't edit it: change the sources and run",
    "// `pnpm build`. CI rebuilds dist/ and fails if a byte differs.",
    "// Each source with its git blob id, which `git hash-object <file>` prints:",
    ...sources.map((source) => `//   ${source} ${blobId(`${root}/${source}`)}`),
  ].join("\n");
}

export default defineConfig({
  entry: [
    "src/hook.ts",
    "src/send-main.ts",
    "src/command-main.ts",
    "src/typed-main.ts",
    "src/refresh-main.ts",
    "src/background-main.ts",
    "src/setup-main.ts",
    "src/headers-main.ts",
    "src/tools-refresh-main.ts",
  ],
  format: "esm",
  platform: "node",
  outDir: "dist",
  sourcemap: true,
  minify: false,
  dts: false,
  outputOptions: {
    chunkFileNames: "[name].mjs",
    banner: (chunk) => header(chunk.moduleIds),
  },
});
