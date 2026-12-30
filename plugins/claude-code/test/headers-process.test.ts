// The built headers helper (dist/headers-main.mjs), run as Claude Code runs it: which process asks
// decides whether it is given the token. This test's own process stands for Claude Code. The
// helper is told which system it runs on, and a stand-in answers for `security`, so no keychain is
// opened.

import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SIGNED_OUT_TOKEN } from "../src/headers.ts";
import { claimEntry } from "../src/keychain-entry.ts";
import { SINCE_FILE } from "../src/signed-in-since.ts";
import { TOOLS_SIGNED_IN_FILE } from "../src/token-store.ts";
import { OWNER_FILE, ownTools } from "../src/tools-owner.ts";
import { exampleGrant } from "./recall-fixtures.ts";

const HELPER = fileURLToPath(new URL("../dist/headers-main.mjs", import.meta.url));
/** Loaded before the helper: names the system, and answers `security` from one kept item. */
const STAND_IN = `
import childProcess from "node:child_process";
import { readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
Object.defineProperty(process, "platform", { value: process.env.TEST_PLATFORM });
const { account, hex } = JSON.parse(readFileSync(process.env.TEST_KEYCHAIN, "utf8"));
childProcess.execFile = (file, args, options, done) => {
  if (file !== "/usr/bin/security" || args[0] !== "find-generic-password") {
    throw new Error("nothing else may run");
  }
  const found = args[args.indexOf("-a") + 1] === account;
  setImmediate(() => done(found ? null : { code: 44 }, found ? hex : "", ""));
  return { stdin: { on() {}, end() {} } };
};
syncBuiltinESMExports();
`;
const HOUR = 60 * 60 * 1000;

let root: string;
let dataDir: string;
let token: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-headers-")));
  dataDir = join(root, "data");
  mkdirSync(dataDir, { mode: 0o700 });
  ownTools(dataDir);
  const now = Date.now();
  const grant = exampleGrant({ accessExpiresAt: now + HOUR, grantedAt: now - 1000 });
  token = grant.accessToken;
  writeFileSync(join(dataDir, TOOLS_SIGNED_IN_FILE), grant.clientId);
  // The ID is tied to its folder in the way of the system the helper is told it runs on.
  const system = vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
  const account = `claude-code-tools-${claimEntry(dataDir)}`;
  system.mockRestore();
  const hex = Buffer.from(JSON.stringify(grant), "utf8").toString("hex");
  writeFileSync(join(root, "keychain.json"), JSON.stringify({ account, hex }));
  writeFileSync(join(root, "stand-in.mjs"), STAND_IN);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** What the helper prints, run by this process or through a shell that stays. */
function printed(
  through: "directly" | "a shell" | "two shells",
  platform: NodeJS.Platform = "darwin",
  helper = HELPER,
): unknown {
  const standIn = pathToFileURL(join(root, "stand-in.mjs")).href;
  const args = ["--import", standIn, helper, "--data", dataDir];
  const env = {
    HOME: root,
    PATH: root,
    TEST_PLATFORM: platform,
    TEST_KEYCHAIN: join(root, "keychain.json"),
  };
  const options = { encoding: "utf8", env, timeout: 30_000 } as const;
  const { stdout, stderr } =
    through === "directly"
      ? spawnSync(process.execPath, args, options)
      : spawnSync(
          "/bin/sh",
          [
            "-c",
            through === "a shell"
              ? '"$0" "$@"; true'
              : '/bin/sh -c \'"$0" "$@"; true\' "$0" "$@"; true',
            process.execPath,
            ...args,
          ],
          options,
        );
  expect(stderr).toBe("");
  return JSON.parse(stdout);
}

/** A mark setup left at `at`, from another Claude Code. */
const mark = (at: number): void =>
  writeFileSync(
    join(dataDir, SINCE_FILE),
    JSON.stringify({ id: "a", at, client: "client-1", pid: "1", started: 1, sessions: [] }),
  );

describe.skipIf(process.platform === "win32")("dist/headers-main.mjs", () => {
  // Claude Code names the plugin's folder to a helper in the command alone.
  it("leaves the tools to a sign-in made through /mcp before an update", () => {
    const installed = join(root, "cache", "0.1.12");
    cpSync(dirname(HELPER), join(installed, "dist"), { recursive: true });
    rmSync(join(dataDir, OWNER_FILE));
    rmSync(join(dataDir, TOOLS_SIGNED_IN_FILE));
    const helper = join(installed, "dist", "headers-main.mjs");
    mkdirSync(join(root, "cache", "0.1.10"));
    expect(printed("directly", "darwin", helper)).toEqual({});
    // With no version before it, setup is what signs the tools in.
    rmSync(join(dataDir, OWNER_FILE));
    rmSync(join(root, "cache", "0.1.10"), { recursive: true });
    expect(printed("directly", "darwin", helper)).not.toEqual({});
  });

  it.each(["directly", "a shell", "two shells"] as const)(
    "gives the token to a Claude Code started since setup, and none to an older one: %s",
    (through) => {
      const started = Math.floor(Date.now() - process.uptime() * 1000);
      mark(started - 5_000);
      expect(printed(through)).toEqual({ Authorization: `Bearer ${token}` });
      // Later than this process, and earlier than the shell.
      mark(started + 2);
      expect(printed(through)).toEqual({ Authorization: `Bearer ${SIGNED_OUT_TOKEN}` });
    },
  );

  // Setup isn't offered there, so Claude Code's own sign-in must go on working.
  it.each(["linux", "win32"] as const)("prints no header on %s", (platform) => {
    mark(Math.floor(Date.now() - process.uptime() * 1000) - 5_000);
    expect(printed("directly", platform)).toEqual({});
  });
});
