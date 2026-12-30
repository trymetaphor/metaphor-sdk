// When the Claude Code process a hook runs under started (src/agent-process.ts), asked of real
// processes.

import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentStartedAt, callerPid } from "../src/agent-process.ts";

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

  it("is known through more shells, and not through another program", () => {
    const [at] = JSON.parse(execFileSync(process.execPath, [CHILD, own], { encoding: "utf8" }));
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
    expect(JSON.parse(shells.stdout)).toEqual([at]);
    // This process, then a program that runs a shell of its own, as another agent does.
    const run = `process.stdout.write(require("node:child_process").spawnSync("/bin/sh", ["-c", '"$0" "$1" "$2" caller; true', process.execPath, ...process.argv.slice(1)]).stdout + " " + process.pid)`;
    const other = execFileSync(process.execPath, ["-e", run, CHILD, own], { encoding: "utf8" });
    const [said = "", between] = other.split(" ");
    expect(JSON.parse(said)).toEqual([null, between]);
  });

  it("isn't another process altogether", () => {
    const { pid: gone } = spawnSync("/bin/sh", ["-c", "true"]);
    const others = execFileSync(process.execPath, [CHILD, "1", String(gone)], { encoding: "utf8" });
    expect(JSON.parse(others)).toEqual([null, null]);
  });

  it("is found by a program it doesn't name itself to, past one shell that stayed", () => {
    const direct = execFileSync(process.execPath, [CHILD, "caller"], { encoding: "utf8" });
    expect(JSON.parse(direct)).toEqual([own]);
    const shell = spawnSync("/bin/sh", ["-c", '"$0" "$1" caller; true', process.execPath, CHILD], {
      encoding: "utf8",
    });
    expect(JSON.parse(shell.stdout)).toEqual([own]);
  });

  it("is found past two shells, where the outer one would pass for it", () => {
    const shells = spawnSync(
      "/bin/sh",
      ["-c", '/bin/sh -c \'"$0" "$1" caller; true\' "$0" "$1"; true', process.execPath, CHILD],
      { encoding: "utf8" },
    );
    expect(JSON.parse(shells.stdout)).toEqual([own]);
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
  let path: string;
  // One file for every test, run once with no limit first: macOS takes 100 ms or more over the first
  // run of a new program, and the plugin gives up on `ps` after 500.
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "agent-process-"));
    path = join(dir, "ps");
    writeFileSync(path, `#!/bin/sh\n. "${dir}/answers"\n`);
    chmodSync(path, 0o755);
    ps("exit 0");
    execFileSync(path);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  /** A `ps` that runs `script`. */
  const ps = (script: string) => {
    writeFileSync(join(dir, "answers"), `${script}\n`);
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

  it.each([
    ["sh", "77"],
    ["-zsh", "77"],
    ["/usr/bin/dash", "77"],
    ["claude", "55"],
    ["/opt/fish/node", "55"],
    ["", undefined],
  ])("names the caller with a parent called %j", (comm, caller) => {
    const standIn = ps(`case "$*" in
"-o comm= -p 55") echo "${comm}" ;;
"-o ppid= -p 55") echo "  77" ;;
"-o comm= -p 77") echo "claude" ;;
*) exit 1 ;;
esac`);
    expect(callerPid(standIn, "55")).toBe(caller);
  });

  it.each([
    ["the shell's own parent can't be read", '"-o ppid= -p 55") exit 1 ;;'],
    ["the shell has no parent", '"-o ppid= -p 55") echo 0 ;;'],
    ["the process above has gone", '"-o ppid= -p 55") echo 77 ;;\n"-o comm= -p 77") echo ;;'],
    ["the shells don't end", '"-o ppid= -p 55") echo 55 ;;'],
  ])("says the caller is unclear when %s", (_, answers) => {
    const standIn = ps(`case "$*" in
"-o comm= -p 55") echo zsh ;;
${answers}
*) exit 1 ;;
esac`);
    expect(callerPid(standIn, "55")).toBe("unclear");
  });

  it("names no caller when it can't be asked", () => {
    expect(callerPid(join(dir, "none"), "55")).toBeUndefined();
  });

  it("means the start is unknown when it fails, hangs or isn't there", () => {
    expect(says("77", START, "exit 1")).toBeUndefined();
    expect(says("77", START, "exec sleep 30")).toBeUndefined();
    expect(agentStartedAt("77", join(dir, "none"))).toBeUndefined();
  });
});
