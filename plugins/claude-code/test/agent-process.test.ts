// When the Claude Code process a hook runs under started (src/agent-process.ts), asked of real
// processes.

import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentStartedAt } from "../src/agent-process.ts";

const CHILD = fileURLToPath(new URL("./agent-process-child.ts", import.meta.url));
const own = String(process.pid);
const parent = String(process.ppid);

/** When this process started, to the second, as Node says. */
const nodeSays = Math.floor((Date.now() - process.uptime() * 1000) / 1000) * 1000;

describe.skipIf(process.platform === "win32")("the process that ran the hook", () => {
  it("is known when it started the hook itself, or through one shell that stayed", () => {
    const direct = execFileSync(process.execPath, [CHILD, own, "parent"], { encoding: "utf8" });
    const [at, same] = JSON.parse(direct);
    expect(same).toBe(at);
    // Each is cut to a second, so they may fall on either side of one.
    expect(Math.abs(at - nodeSays)).toBeLessThanOrEqual(1000);
    expect(at % 1000).toBe(0);
    // `; true` keeps the shell, where a lone command would take its place.
    const shell = spawnSync(
      "/bin/sh",
      ["-c", '"$0" "$1" "$2" grandparent; true', process.execPath, CHILD, own],
      {
        encoding: "utf8",
      },
    );
    expect(JSON.parse(shell.stdout)).toEqual([at, at]);
  });

  it("isn't one that only started its parent's parent, or another process altogether", () => {
    const shells = spawnSync(
      "/bin/sh",
      [
        "-c",
        '/bin/sh -c \'"$0" "$1" "$2"; true\' "$0" "$1" "$2"; true',
        process.execPath,
        CHILD,
        own,
      ],
      { encoding: "utf8" },
    );
    expect(JSON.parse(shells.stdout)).toEqual([null]);
    const { pid: gone } = spawnSync("/bin/sh", ["-c", "true"]);
    const others = execFileSync(process.execPath, [CHILD, "1", String(gone)], { encoding: "utf8" });
    expect(JSON.parse(others)).toEqual([null, null]);
  });

  it.each([undefined, "", "0", "-1", "12a", ` ${parent}`, `${parent},1`, "9".repeat(11)])(
    "isn't named by %j",
    (pid) => {
      expect(agentStartedAt(pid)).toBeUndefined();
    },
  );
});

describe.skipIf(process.platform === "win32")("what ps says", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "agent-process-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  /** A `ps` that runs `script`. */
  const ps = (script: string) => {
    const path = join(dir, "ps");
    writeFileSync(path, `#!/bin/sh\n${script}\n`);
    chmodSync(path, 0o755);
    return path;
  };
  const START = "Tue Dec  1 07:08:09 2026";
  /** Answers `ppid` for the hook's parent and `lstart` for process 77, and nothing else. */
  const says = (ppid: string, lstart: string, then = "") =>
    agentStartedAt(
      "77",
      ps(`case "$*" in
"-o ppid= -p ${parent}") echo "${ppid}" ;;
"-o lstart= -p 77") echo "${lstart}" ;;
*) exit 1 ;;
esac
${then}`),
    );

  it("is read in UTC and in English, whatever the person's settings", () => {
    const at = Date.UTC(2026, 11, 1, 7, 8, 9);
    expect(says("   77", `${START}    `)).toBe(at);
    expect(says("77", `$([ "$TZ $LC_ALL" = "UTC C" ] && echo "${START}")`)).toBe(at);
  });

  it.each([
    ["another process between", "78", START],
    ["nothing of the hook's parent", "", START],
    ["nothing of the start", "77", ""],
    ["a start in another shape", "77", "2026-12-01 07:08:09"],
    ["a start that doesn't exist", "77", "Tue Foo  1 07:08:09 2026"],
    ["two starts", "77", `${START}\n${START}`],
  ])("means the start is unknown with %s", (_, ppid, lstart) => {
    expect(says(ppid, lstart)).toBeUndefined();
  });

  it("means the start is unknown when it fails, hangs or isn't there", () => {
    expect(says("77", START, "exit 1")).toBeUndefined();
    expect(says("77", START, "exec sleep 30")).toBeUndefined();
    expect(agentStartedAt("77", join(dir, "none"))).toBeUndefined();
  });
});
