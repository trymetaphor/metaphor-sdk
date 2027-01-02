// When the Claude Code process a hook runs under started (src/agent-process.ts), asked of real
// processes.

import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  agentStartedAt,
  callerPid,
  computerStarted,
  startedAbove,
  startedAhead,
} from "../src/agent-process.ts";

const CHILD = fileURLToPath(new URL("./agent-process-child.ts", import.meta.url));
const own = String(process.pid);
const parent = String(process.ppid);

/** When this process started, to the second, as Node says. */
const nodeSays = Math.floor((Date.now() - process.uptime() * 1000) / 1000) * 1000;

/**
 * Holds `said` to be the start that another reading gave, give or take one second. Linux counts a
 * start from when it booted, which it works out from the clock at each read. A small correction of the
 * clock can so move every start by a second. macOS keeps the start as it was.
 */
function expectSameStart(said: unknown, other: number): void {
  if (typeof said !== "number") throw new Error(`no start was said: ${JSON.stringify(said)}`);
  expect(said % 1000).toBe(0);
  expect(Math.abs(said - other)).toBeLessThanOrEqual(1000);
}

describe.skipIf(process.platform === "win32")("the process that ran the hook", () => {
  it("is known when it started the hook itself, or through one shell that stayed", () => {
    const direct = execFileSync(process.execPath, [CHILD, own, "parent"], { encoding: "utf8" });
    const [at, same] = JSON.parse(direct);
    expectSameStart(at, nodeSays);
    expectSameStart(same, at);
    // `; true` keeps the shell, where a lone command would take its place.
    const shell = spawnSync(
      "/bin/sh",
      ["-c", '"$0" "$1" "$2" grandparent; true', process.execPath, CHILD, own],
      {
        encoding: "utf8",
      },
    );
    const through: unknown[] = JSON.parse(shell.stdout);
    expect(through).toHaveLength(2);
    for (const each of through) expectSameStart(each, at);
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
    const through: unknown[] = JSON.parse(shells.stdout);
    expect(through).toHaveLength(1);
    expectSameStart(through[0], at);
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

describe.skipIf(process.platform === "win32")(
  "the processes that seem to start later than now",
  () => {
    let dir: string;
    let path: string;
    const STARTS = [1, 2, 3].map((second) => Date.UTC(2026, 11, 1, 7, 8, second));
    beforeAll(() => {
      dir = mkdtempSync(join(tmpdir(), "started-ahead-"));
      path = join(dir, "ps");
      writeFileSync(
        path,
        `#!/bin/sh
[ "$*" = "-axo lstart=" ] || exit 1
echo "Tue Dec  1 07:08:03 2026"
echo "Tue Dec  1 07:08:01 2026    "
echo "Tue Dec  1 07:08:02 2026"
echo "Tue Dec  1 07:08:03 2026"
`,
      );
      chmodSync(path, 0o755);
      // Once with no limit: macOS takes longer over the first run of a new program.
      execFileSync(path, ["-axo", "lstart="]);
    });
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    // One fixed answer, since two real ones may be a second apart (expectSameStart).
    it("are those that started before the clock was set back", () => {
      const [first = 0, second = 0, third = 0] = STARTS;
      expect(startedAhead(first - 1, path).toSorted()).toEqual(STARTS);
      expect(startedAhead(first, path).toSorted()).toEqual([second, third]);
      expect(startedAhead(second, path)).toEqual([third]);
      expect(startedAhead(third, path)).toEqual([]);
    });

    it("include this one when the real ps is asked", () => {
      const ahead = startedAhead(nodeSays - 2001);
      expect(ahead.some((at) => Math.abs(at - nodeSays) <= 1000)).toBe(true);
      expect(startedAhead(Date.now() + 60_000)).toEqual([]);
    });

    it("aren't known where ps can't be asked, or says nothing it can read", () => {
      expect(startedAhead(0, "/no/such/ps")).toEqual([]);
      expect(startedAhead(0, "/usr/bin/true")).toEqual([]);
    });
  },
);

describe.skipIf(process.platform === "win32")("the app or terminal program above this one", () => {
  let dir: string;
  let path: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "started-above-"));
    path = join(dir, "ps");
    writeFileSync(path, `#!/bin/sh\n. "${dir}/answers"\n`);
    chmodSync(path, 0o755);
    writeFileSync(join(dir, "answers"), "exit 0\n");
    execFileSync(path);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const CLI = /(?:^|\/)(?:cursor-agent|agent)$|\/cursor-agent\/versions\/[^/]+\/node$/;
  const APP = "/Applications/Cursor.app/Contents/MacOS/Cursor";
  const HELPER =
    "/Applications/Cursor.app/Contents/Frameworks/Cursor Helper (Plugin).app/Contents/MacOS/Cursor Helper (Plugin)";
  const AGENT = { app: (bundle: string) => /\/Cursor(?: [^/]*)?\.app$/.test(bundle), cli: CLI };
  const PYTHON =
    "/opt/homebrew/Cellar/python@3.14/3.14.2/Frameworks/Python.framework/Versions/3.14/Resources/Python.app/Contents/MacOS/Python";
  /** How Cursor 3.36.17 names its helpers: by its code, `<program>: <title>` in place of the path. */
  const TITLED = "Cursor Helper (Plugin): extension-host (user) repo [1-2]";
  const TOOLS_HOST = "Cursor Helper (Plugin): mcp-process";
  const TERMINAL = "/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal";
  const DAYS = ["01", "02", "03", "04", "05", "06", "07", "08", "09"];
  const NONE = "none";

  /**
   * What it says where these programs run one another, the nearest first. Process 101 runs this one,
   * 102 runs that, and the last is run by `last`. Each started on the day of its place in the list.
   */
  function above(names: readonly string[], last = "1"): number | string {
    const lines = names.flatMap((name, at) => {
      const pid = 101 + at;
      const by = at === names.length - 1 ? last : String(pid + 1);
      return [
        `"-o comm= -p ${pid}") echo "${name}" ;;`,
        `"-o ppid= -p ${pid}") echo "${by}" ;;`,
        `"-o lstart= -p ${pid}") echo "Tue Dec ${DAYS[at]} 07:08:09 2026" ;;`,
      ];
    });
    writeFileSync(
      join(dir, "answers"),
      ['case "$*" in', ...lines, "*) exit 1 ;;", "esac", ""].join("\n"),
    );
    const at = startedAbove(AGENT, path, "101");
    return at === undefined ? NONE : new Date(at).getUTCDate();
  }

  it.each([
    ["the app itself", [APP], 1],
    ["its helper", [HELPER, APP], 2],
    ["a shell its helper runs", ["/bin/zsh", HELPER, APP], 3],
    ["two shells", ["/bin/sh", "-zsh", HELPER, HELPER, APP], 5],
    ["an app opened from a terminal", [HELPER, APP, "-zsh", TERMINAL], 2],
    ["an app the terminal program opened", [TITLED, APP, "cursor-agent", "-zsh", TERMINAL], 2],
    ["the terminal program, by its name", ["/bin/sh", "cursor-agent", "-zsh", TERMINAL], 2],
    ["the same by its link", ["/Users/ada/.local/bin/agent", "-zsh", TERMINAL], 1],
    [
      "a worker it runs",
      ["/Users/ada/.local/share/cursor-agent/versions/1/node", "cursor-agent", "-zsh"],
      2,
    ],
    ["the terminal program in the app's own terminal", ["cursor-agent", "-zsh", HELPER, APP], 1],
    ["one the app runs itself, which is as old as the app", ["agent", HELPER, APP], 3],
    ["a helper named by what it does", [TITLED, APP], 2],
    ["a shell such a helper runs", ["/bin/zsh", TITLED, APP], 3],
    ["the helper that runs the tools", [TOOLS_HOST, APP], 2],
    ["a helper with a name nobody has seen", ["anything at all", "", APP], 3],
    ["another program, as the app is older than it", ["node", HELPER, APP], 3],
    ["the app's program run again by a helper", [APP, TITLED, APP], 3],
    ["one the app runs through such a helper", ["agent", TITLED, APP], 3],
    ["a program that looks like an app", [PYTHON, HELPER, APP], 3],
    ["such a program under a helper named by what it does", [PYTHON, TITLED, APP], 3],
    ["such a program a shell runs", [PYTHON, "/bin/sh", TITLED, APP], 4],
    [
      "such a program, in Cursor opened from a terminal",
      [PYTHON, TITLED, APP, "-zsh", TERMINAL],
      3,
    ],
    ["such a program the terminal program runs", [PYTHON, "cursor-agent", "-zsh", TERMINAL], 2],
    [
      "a second copy of the app",
      [
        TITLED,
        "/Users/ada/Applications/Cursor Nightly.app/Contents/MacOS/Cursor Nightly",
        "-zsh",
        TERMINAL,
      ],
      2,
    ],
    ["the terminal program run by another", ["node", "cursor-agent", "-zsh", TERMINAL], 2],
    [
      "a version manager's program for node",
      ["node", "/Users/ada/.volta/bin/volta-shim", TITLED, APP],
      4,
    ],
    [
      "the same under the terminal program",
      ["/Users/ada/.volta/bin/node", "/bin/sh", "/Users/ada/.local/bin/cursor-agent", "-zsh"],
      3,
    ],
  ])("is found through %s", (_, names, day) => {
    expect(above(names)).toBe(day);
  });

  it.each([
    ["a helper that outlived its app", [HELPER], "1"],
    ["a shell alone", ["/bin/sh", "-zsh"], "1"],
    ["a helper named by what it does that outlived its app", ["/bin/zsh", TITLED], "1"],
    [
      "an app that isn't the agent's, however old",
      [PYTHON, TITLED, "/Applications/Build.app/Contents/MacOS/Build"],
      "1",
    ],
    [
      "a program that looks like an app, under a helper that outlived its own",
      [PYTHON, TITLED],
      "1",
    ],
    ["the terminal program run with no shell", ["cursor-agent", TERMINAL], "1"],
    ["a program that runs apart from any app", ["/bin/zsh", "tmux"], "1"],
    ["a terminal program that something unknown runs", ["cursor-agent", "tmux"], "1"],
    ["the same, though a shell runs that", ["cursor-agent", "tmux", "-zsh", TERMINAL], "1"],
    ["a terminal program that nothing runs", ["cursor-agent"], "1"],
    ["a chain with no end", [HELPER, APP], "101"],
    ["a parent that isn't a process", [HELPER, APP], "x"],
  ])("isn't known through %s", (_, names, last) => {
    expect(above(names, last)).toBe(NONE);
  });

  it("isn't known where ps can't be asked", () => {
    expect(startedAbove(AGENT, join(dir, "no-such-ps"), "101")).toBeUndefined();
    expect(computerStarted(join(dir, "no-such-ps"))).toBeUndefined();
  });

  it("started after the computer's first process", () => {
    writeFileSync(
      join(dir, "answers"),
      `case "$*" in
"-o lstart= -p 1") echo "Tue Dec 01 07:08:09 2026" ;;
*) exit 1 ;;
esac
`,
    );
    expect(computerStarted(path)).toBe(Date.UTC(2026, 11, 1, 7, 8, 9));
    expect(computerStarted()).toBeLessThanOrEqual(nodeSays);
  });
});
