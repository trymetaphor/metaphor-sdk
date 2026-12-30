// `/metaphor:capture` as Claude Code runs it: the UserPromptExpansion hook keeps what the person
// typed (typed.ts), then SKILL.md's own command line, filled in as Claude Code fills it, is read
// by a shell and given to the program. The person's words never enter that line: Claude Code
// pastes a skill's arguments into it unescaped, so on 2.1.348 to 2.1.351 a typed apostrophe
// stopped an off, and under bypassPermissions typed text ran a command of its own.

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exitCodeOf } from "../src/command.ts";
import { commandOutput } from "../src/controls.ts";
import { SIGNED_IN_FILE } from "../src/policy.ts";
import { RECALL_CACHE_DIR, recallOn, setRecall } from "../src/recall.ts";
import { CARRY_DIR } from "../src/recall-cache.ts";
import { runHook } from "../src/run.ts";
import { GrantStore, type Slot } from "../src/token-store.ts";
import { keepFromHook, TYPED_DIR, TYPED_FRESH_MS } from "../src/typed.ts";

const SESSION = "11111111-1111-4111-8111-111111111111";
const PROGRAM = "$" + "{CLAUDE_PLUGIN_ROOT}/dist/command-main.mjs";

const skill = readFileSync(new URL("../skills/capture/SKILL.md", import.meta.url), "utf8");
const hooks = readFileSync(new URL("../hooks/hooks.json", import.meta.url), "utf8");

let root: string;
let dataDir: string;
let printer: string;
// Nothing here may reach a server. With none, `allow` stops before it opens a browser.
const noNetwork = vi.fn(async () => {
  throw new Error("a test reached for the network");
});

beforeEach(() => {
  noNetwork.mockClear();
  vi.stubGlobal("fetch", noNetwork);
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-skill-")));
  dataDir = join(root, "data");
  mkdirSync(dataDir, { mode: 0o700 });
  // Stands in for the program, and prints the arguments the shell gave it.
  printer = join(root, "argv.mjs");
  writeFileSync(printer, "console.log(JSON.stringify(process.argv.slice(2)));\n");
});
afterEach(() => {
  vi.unstubAllGlobals();
  chmodSync(root, 0o700);
  rmSync(root, { recursive: true, force: true });
});

/** SKILL.md's command line, with what Claude Code fills in, and `program` for the program. */
function line(program: string): string {
  const command = /^!`(.+)`$/m.exec(skill)?.[1];
  if (command === undefined) throw new Error("SKILL.md runs no command");
  expect(command).toContain(PROGRAM);
  return command
    .replace(PROGRAM, program)
    .replace(/\$\{CLAUDE_PLUGIN_DATA\}/g, dataDir)
    .replace(/\$\{CLAUDE_SESSION_ID\}/g, SESSION);
}

/** The arguments the program gets from SKILL.md's line, read by a shell. */
function passed(): string[] {
  const ran = spawnSync("/bin/sh", ["-c", line(printer)], { encoding: "utf8" });
  expect(ran.status).toBe(0);
  return JSON.parse(ran.stdout) as string[];
}

/** What the UserPromptExpansion hook gets when the person types `typed` after the command. */
const expansion = (typed: string, extra: Record<string, unknown> = {}) => ({
  session_id: SESSION,
  hook_event_name: "UserPromptExpansion",
  expansion_type: "slash_command",
  command_name: "metaphor:capture",
  command_args: typed,
  command_source: "plugin",
  prompt: `/metaphor:capture ${typed}`,
  ...extra,
});

// Never the keychain: a working off deletes the sign-in it finds.
const fileStore = (dir: string, slot: Slot) => new GrantStore(dir, { system: undefined, slot });

/** Runs the command as Claude Code does when the person typed `typed` after it. */
async function run(typed: string): Promise<string> {
  expect(keepFromHook(expansion(typed), { CLAUDE_PLUGIN_DATA: dataDir }, Date.now())).toBe(true);
  return commandOutput(passed(), {}, fileStore);
}

const captureOn = () => writeFileSync(join(dataDir, "capture.json"), '{"on":true}');
const captureIs = (): unknown => JSON.parse(readFileSync(join(dataDir, "capture.json"), "utf8")).on;

describe("SKILL.md's command line", () => {
  it("is the same for setup, but for the program", () => {
    const setup = readFileSync(new URL("../skills/setup/SKILL.md", import.meta.url), "utf8");
    const commandsIn = (text: string) => text.match(/!`.+`/g);
    expect(commandsIn(setup)).toEqual([
      commandsIn(skill)?.[0]?.replace("command-main.mjs", "setup-main.mjs"),
    ]);
    expect(setup).not.toMatch(/\$\d|\$ARGUMENTS/);
  });

  it("holds none of the person's words, so no shell ever reads them", () => {
    const command = /^!`(.+)`$/m.exec(skill)?.[1] ?? "";
    // No placeholder Claude Code fills with what was typed: $0 to $9, $ARGUMENTS, $ARGUMENTS[n].
    expect(command).not.toMatch(/\$\d|\$ARGUMENTS/);
    expect(passed()).toEqual(["--data", dataDir, "--session", SESSION, "--typed"]);
  });

  it("is the one command line in SKILL.md", () => {
    expect(skill.match(/!`/g)).toHaveLength(1);
    expect(skill).not.toMatch(/\$\d|\$ARGUMENTS/);
  });

  it("gets its words from a hook Claude Code runs for the plugin's commands only", () => {
    const expansionHooks: unknown = JSON.parse(hooks).hooks.UserPromptExpansion;
    expect(expansionHooks).toEqual([
      {
        matcher: "metaphor:capture|metaphor:setup",
        hooks: [
          {
            type: "command",
            command: 'node "$' + '{CLAUDE_PLUGIN_ROOT}/dist/typed-main.mjs"',
            timeout: 5,
          },
        ],
      },
    ]);
  });
});

describe("words that could break a shell line", () => {
  const canary = () => join(root, "canary");
  // Each would run `touch <canary>` if it reached a shell inside the old line's quotes.
  const hostile = (file: string) => [
    `x'; touch ${file}; '`,
    `"x'; touch ${file}; '"`,
    `$(touch ${file})`,
    `\`touch ${file}\``,
    `!\`touch ${file}\``,
    `; touch ${file}`,
    `| touch ${file}`,
    `&& touch ${file}`,
    `x\ntouch ${file}`,
    `'$(touch ${file})'`,
    `\\'; touch ${file}; #`,
    `$ARGUMENTS $0 $1 \${CLAUDE_PLUGIN_ROOT}`,
  ];

  it.each(hostile("CANARY"))("never runs %j, and changes nothing", async (template) => {
    captureOn();
    const text = await run(template.replaceAll("CANARY", canary()));
    expect(existsSync(canary())).toBe(false);
    expect(captureIs()).toBe(true);
    expect(exitCodeOf(text)).toBe(1);
    expect(text).toContain("so nothing changed.");
    expect(noNetwork).not.toHaveBeenCalled();
  });

  it.each(hostile("CANARY"))("still turns capture off for an off with %j", async (template) => {
    captureOn();
    const text = await run(`off ${template.replaceAll("CANARY", canary())}`);
    expect(existsSync(canary())).toBe(false);
    expect(captureIs()).toBe(false);
    expect(text).toContain("Automatic capture is off.");
    expect(exitCodeOf(text)).toBe(0);
  });

  // Two dozen Node starts: slower than one test's default time on a loaded machine.
  it("runs nothing through the built programs, whatever was typed", { timeout: 60_000 }, () => {
    const typedMain = fileURLToPath(new URL("../dist/typed-main.mjs", import.meta.url));
    const commandMain = fileURLToPath(new URL("../dist/command-main.mjs", import.meta.url));
    // Words that are no command, so neither program reads the keychain or reaches a server.
    for (const template of hostile("CANARY")) {
      const typed = `status ${template.replaceAll("CANARY", canary())}`;
      const hook = spawnSync(process.execPath, [typedMain], {
        input: JSON.stringify(expansion(typed)),
        env: { ...process.env, CLAUDE_PLUGIN_DATA: dataDir },
        encoding: "utf8",
      });
      expect(hook.status).toBe(0);
      expect(hook.stdout).toBe("");
      const ran = spawnSync("/bin/sh", ["-c", line(`"${commandMain}"`)], { encoding: "utf8" });
      expect(ran.stdout).toContain("Metaphor doesn't know that command, so nothing changed.");
      expect(ran.status).toBe(1);
      expect(existsSync(canary())).toBe(false);
    }
  });
});

describe("what the person typed", () => {
  it.each([
    ["", "Automatic capture is on"],
    ["status", "Automatic capture is on"],
    ["STATUS", "Automatic capture is on"],
    ["on", "What is sent"],
    ["forget-session", "no captured turns to forget"],
    [`forget-session ${SESSION}`, "no captured turns to forget"],
    ["recall", "Recall before each prompt is off"],
    ["recall status", "Recall before each prompt is off"],
    ["recall on", "What is added"],
  ])("runs %j as typed", async (typed, said) => {
    captureOn();
    const text = await run(typed);
    expect(text).toContain(said);
    expect(text).not.toContain("Usage:");
    expect(exitCodeOf(text)).toBe(0);
    expect(captureIs()).toBe(true);
    expect(recallOn(dataDir)).toBe(false);
    expect(noNetwork).not.toHaveBeenCalled();
  });

  it("runs a bare command whose hook input has no arguments field", async () => {
    captureOn();
    const input = expansion("");
    Reflect.deleteProperty(input, "command_args");
    expect(keepFromHook(input, { CLAUDE_PLUGIN_DATA: dataDir }, Date.now())).toBe(true);
    expect(await commandOutput(passed(), {}, fileStore)).toContain("Automatic capture is on.");
  });

  it.each([["allow"], ["recall allow"]])("starts the sign-in for %j", async (typed) => {
    expect(await run(typed)).toContain("Metaphor couldn't be reached");
    expect(noNetwork).toHaveBeenCalled();
  });

  it.each([
    ["$1 on"],
    ["on $1"],
    ["$0 on"],
    ["$1 allow"],
    ["allow $1"],
    ["$ARGUMENTS allow"],
    ["allow now"],
    ["please allow"],
    ["turn on"],
    ["start"],
    ["start capturing"],
    ["enable"],
    ["enable capture"],
    ["recall start"],
    ["recall enable"],
    ["recall allow please"],
  ])("never turns anything on for %j", async (typed) => {
    const text = await run(typed);
    expect(text).toContain("so nothing changed.");
    expect(exitCodeOf(text)).toBe(1);
    expect(existsSync(join(dataDir, "capture.json"))).toBe(false);
    expect(recallOn(dataDir)).toBe(false);
    expect(noNetwork).not.toHaveBeenCalled();
  });

  it("answers an unexpected error with a fixed line, never the error's own words", async () => {
    captureOn();
    keepFromHook(expansion("status"), { CLAUDE_PLUGIN_DATA: dataDir }, Date.now());
    const text = await commandOutput(passed(), {}, () => {
      throw new Error("/Users/someone/secret-path");
    });
    expect(text).toContain("Metaphor failed before it finished. Automatic capture is on. Recall");
    expect(exitCodeOf(text)).toBe(1);
    expect(text).not.toContain("secret-path");
  });

  it.each([["nonsense"], ["status now"], ["recall nonsense"], ['"on"']])(
    "fails on %j, says nothing changed and gives the usage",
    async (typed) => {
      captureOn();
      const text = await run(typed);
      expect(text).toContain("so nothing changed.");
      expect(text).toContain(
        typed.startsWith("recall") ? "Recall before" : "Automatic capture is on.",
      );
      expect(text).toContain("Usage:");
      expect(exitCodeOf(text)).toBe(1);
      expect(captureIs()).toBe(true);
    },
  );

  it("counts characters, not UTF-16 units, so 990 emoji and an off still turn capture off", async () => {
    captureOn();
    keepFromHook(expansion(`off ${"😀".repeat(990)}`), { CLAUDE_PLUGIN_DATA: dataDir }, Date.now());
    const text = await commandOutput(passed(), {}, fileStore);
    expect(text).toContain("Automatic capture is off.");
    expect(captureIs()).toBe(false);
  });

  it("refuses words longer than it reads, keeping none of them, and changes nothing", async () => {
    captureOn();
    const typed = `off ${"x".repeat(1_000)}`;
    keepFromHook(expansion(typed), { CLAUDE_PLUGIN_DATA: dataDir }, Date.now());
    const kept = readdirSync(join(dataDir, TYPED_DIR)).map((name) =>
      readFileSync(join(dataDir, TYPED_DIR, name), "utf8"),
    );
    expect(kept.join("")).not.toContain("xxx");
    const text = await commandOutput(passed(), {}, fileStore);
    expect(text).toContain("Metaphor reads at most 1000 characters, so nothing changed.");
    expect(exitCodeOf(text)).toBe(1);
    expect(captureIs()).toBe(true);
  });
});

describe("words the hook didn't keep", () => {
  const unread = "Metaphor couldn't read what you typed, so nothing changed.";

  it("change nothing, and say so, when no hook ran", async () => {
    captureOn();
    setRecall(dataDir, true);
    const text = await commandOutput(passed(), {}, fileStore);
    expect(text).toBe(
      `${unread} Automatic capture is on. Recall before each prompt is on. Type the command again. To turn capture off now, use Agents & MCP in the Metaphor console.`,
    );
    expect(exitCodeOf(text)).toBe(1);
    expect(captureIs()).toBe(true);
    expect(recallOn(dataDir)).toBe(true);
  });

  it("are read once, then gone", async () => {
    captureOn();
    expect(await run("off")).toContain("Automatic capture is off.");
    captureOn();
    expect(await commandOutput(passed(), {}, fileStore)).toContain(unread);
    expect(readdirSync(join(dataDir, TYPED_DIR))).toEqual([]);
    expect(captureIs()).toBe(true);
  });

  it("are never read once stale, and stale words are deleted", async () => {
    captureOn();
    const then = Date.now() - TYPED_FRESH_MS - 1;
    keepFromHook(expansion("off"), { CLAUDE_PLUGIN_DATA: dataDir }, then);
    expect(await commandOutput(passed(), {}, fileStore)).toContain(unread);
    expect(captureIs()).toBe(true);
    expect(readdirSync(join(dataDir, TYPED_DIR))).toEqual([]);
  });

  it("are never another session's", async () => {
    captureOn();
    const other = "22222222-2222-4222-8222-222222222222";
    keepFromHook(
      expansion("off", { session_id: other }),
      { CLAUDE_PLUGIN_DATA: dataDir },
      Date.now(),
    );
    expect(await commandOutput(passed(), {}, fileStore)).toContain(unread);
    expect(captureIs()).toBe(true);
  });

  it.each([
    [{ command_name: "metaphor:capture-x" }],
    [{ command_name: "other:capture" }],
    [{ hook_event_name: "UserPromptSubmit" }],
    // Joined, so the package-edges check doesn't read it as a path to another package.
    [{ session_id: ["..", "..", "escape"].join("/") }],
    [{ command_args: ["off"] }],
  ])("are not kept from %j", (extra) => {
    expect(keepFromHook(expansion("off", extra), { CLAUDE_PLUGIN_DATA: dataDir }, Date.now())).toBe(
      false,
    );
    expect(existsSync(join(dataDir, TYPED_DIR))).toBe(false);
  });

  it("are not kept with no data folder, or a relative one", () => {
    expect(keepFromHook(expansion("off"), {}, Date.now())).toBe(false);
    expect(keepFromHook(expansion("off"), { CLAUDE_PLUGIN_DATA: "data" }, Date.now())).toBe(false);
  });

  it("are kept for the person alone", () => {
    keepFromHook(expansion("off"), { CLAUDE_PLUGIN_DATA: dataDir }, Date.now());
    const dir = join(dataDir, TYPED_DIR);
    expect(readdirSync(dir)).toEqual([`${SESSION}.json`]);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, `${SESSION}.json`)).mode & 0o777).toBe(0o600);
  });
});

describe("words kept for an earlier run", () => {
  // The words of a run whose program never ran, as when the person declined its prompt.
  const keptEarlier = (typed: string) =>
    expect(keepFromHook(expansion(typed), { CLAUDE_PLUGIN_DATA: dataDir }, Date.now())).toBe(true);
  const unread = "Metaphor couldn't read what you typed, so nothing changed.";

  it("never start allow's sign-in when this run's hook got words that aren't text", async () => {
    keptEarlier("allow");
    expect(
      keepFromHook(
        expansion("off", { command_args: 42 }),
        { CLAUDE_PLUGIN_DATA: dataDir },
        Date.now(),
      ),
    ).toBe(false);
    const text = await commandOutput(passed(), {}, fileStore);
    expect(text).toContain(unread);
    expect(exitCodeOf(text)).toBe(1);
    expect(noNetwork).not.toHaveBeenCalled();
    expect(existsSync(join(dataDir, "capture.json"))).toBe(false);
  });

  it("are never read when this run's hook got more than it reads", async () => {
    captureOn();
    writeFileSync(join(dataDir, SIGNED_IN_FILE), "");
    keptEarlier("on");
    // `/metaphor:capture off` with a 9 MiB paste after it, through the built hook.
    const hook = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("../dist/typed-main.mjs", import.meta.url))],
      {
        input: JSON.stringify(expansion(`off ${"x".repeat(9 * 1024 * 1024)}`)),
        env: { PATH: process.env.PATH ?? "", CLAUDE_PLUGIN_DATA: dataDir },
        encoding: "utf8",
      },
    );
    expect(hook.status).toBe(0);
    expect(hook.stdout).toBe("");
    const text = await commandOutput(passed(), {}, fileStore);
    expect(text).toContain(unread);
    expect(text).not.toContain("on already");
    expect(exitCodeOf(text)).toBe(1);
  });

  it("are deleted by the prompt's own hook, which runs before the command's", async () => {
    keptEarlier("allow");
    const prompt = {
      session_id: SESSION,
      prompt_id: "0a1b2c3d-4e5f-4a6b-8c7d-000000000001",
      cwd: root,
      hook_event_name: "UserPromptSubmit",
      prompt: "/metaphor:capture off",
    };
    expect(
      await runHook(JSON.stringify(prompt), { CLAUDE_PLUGIN_DATA: dataDir }, { home: root }),
    ).toBe(undefined);
    expect(readdirSync(join(dataDir, TYPED_DIR))).toEqual([]);
    const text = await commandOutput(passed(), {}, fileStore);
    expect(text).toContain(unread);
    expect(noNetwork).not.toHaveBeenCalled();
  });
});

describe("the capture hooks, as Claude Code runs them", () => {
  const hook = (event: Record<string, unknown>) =>
    runHook(
      JSON.stringify({ cwd: root, ...event }),
      { CLAUDE_PLUGIN_DATA: dataDir },
      { home: root },
    );
  const kept = () => readdirSync(join(dataDir, TYPED_DIR));

  it("delete a session's words when it ends", async () => {
    keepFromHook(expansion("allow"), { CLAUDE_PLUGIN_DATA: dataDir }, Date.now());
    await hook({ session_id: SESSION, hook_event_name: "SessionEnd", reason: "logout" });
    expect(kept()).toEqual([]);
  });

  it("delete any session's stale words", async () => {
    const other = "22222222-2222-4222-8222-222222222222";
    const then = Date.now() - TYPED_FRESH_MS - 1_000;
    keepFromHook(expansion("allow", { session_id: other }), { CLAUDE_PLUGIN_DATA: dataDir }, then);
    const stale = join(dataDir, TYPED_DIR, `${other}.json`);
    utimesSync(stale, new Date(then), new Date(then));
    await hook({ session_id: SESSION, hook_event_name: "Stop", last_assistant_message: "hi" });
    expect(kept()).toEqual([]);
  });
});

describe("the built program", () => {
  // Neither word reads the keychain or reaches the network.
  it.each([
    ["status", 0, "Automatic capture is off."],
    ["nonsense", 1, "so nothing changed."],
  ])("prints its answer and exits for %s", (word, code, said) => {
    const program = fileURLToPath(new URL("../dist/command-main.mjs", import.meta.url));
    const ran = spawnSync(process.execPath, [program, "--data", dataDir, "--", word], {
      encoding: "utf8",
    });
    expect(ran.stdout).toContain(said);
    expect(ran.status).toBe(code);
  });
});

describe("off always turns off", () => {
  it.each([
    ["off"],
    ["OFF"],
    ["off now"],
    ["off."],
    ['"off now"'],
    ["off $1"],
    ["turn it off"],
    ["please turn capture off"],
    ["can you please turn automatic capture for me off"],
    ["status off"],
    ["forget-session off"],
    ["help off"],
    ["off-"],
    ["_off"],
    // An apostrophe never stops an off.
    ["turn it off, I don't want this recorded"],
    ["off don't"],
    ["I’m done, off"],
    // A question that holds an off is an off.
    ["is capture off?"],
    // Other words for an off.
    ["stop"],
    ["stop capturing"],
    ["disable"],
    ["disable capture"],
    ["opt out"],
    ["opt-out"],
    ["pause"],
    ["turn-off"],
    ["please stop recording this"],
  ])("capture, for %j", async (typed) => {
    captureOn();
    const text = await run(typed);
    expect(text).toContain("Automatic capture is off.");
    expect(text).not.toContain("Usage:");
    expect(exitCodeOf(text)).toBe(0);
    expect(captureIs()).toBe(false);
  });

  it("capture and recall for an opt out beside recall, and says both are off", async () => {
    captureOn();
    setRecall(dataDir, true);
    const text = await run("stop recall, opt out");
    expect(text).toContain(
      "Metaphor read an off in what you typed, so it turned off capture and recall.",
    );
    expect(text).not.toContain("still on");
    expect(captureIs()).toBe(false);
    expect(recallOn(dataDir)).toBe(false);
  });

  it("capture alone, says recall is still on, and how to turn capture back on", async () => {
    captureOn();
    setRecall(dataDir, true);
    const text = await run("is capture off?");
    expect(text).toContain("Metaphor read an off in what you typed, so it turned off capture.");
    expect(text).toContain(
      "Recall before each prompt is still on: /metaphor:capture recall off turns it off.",
    );
    expect(text).toContain("To turn capture back on, run /metaphor:capture allow.");
    expect(captureIs()).toBe(false);
    expect(recallOn(dataDir)).toBe(true);
  });

  it("says each line of a plain off once, and nothing of a host without recall", async () => {
    captureOn();
    setRecall(dataDir, true);
    const text = await run("off");
    expect(text.split("To turn capture back on, run /metaphor:capture allow.")).toHaveLength(2);
    expect(text.split("Recall before each prompt is still on")).toHaveLength(2);
    expect(text).not.toContain("has no recall");
  });

  it("says a pause is an off: capture is off, not paused, and what waited is deleted", async () => {
    captureOn();
    const text = await run("pause");
    expect(text).toContain(
      "Capture is off, not paused: there is no timed pause yet, so what was waiting here is deleted.",
    );
    expect(text).toContain("To turn capture back on, run /metaphor:capture allow.");
    expect(captureIs()).toBe(false);
    expect(await run("off")).not.toContain("not paused");
  });

  it.each([
    ["recall off"],
    ["recall off."],
    ['recall "off now"'],
    ["recall turn off"],
    ["turn recall off"],
    ["turn off recall"],
    ["turn off recalling"],
    ["stop recalling"],
    ["disable recall"],
    ["off recall"],
    ["is recall off?"],
  ])("recall, for %j", async (typed) => {
    captureOn();
    setRecall(dataDir, true);
    const text = await run(typed);
    expect(text).toContain("Recall is off");
    expect(text).not.toContain("Automatic capture is off");
    expect(text).toContain("Automatic capture is still on: /metaphor:capture off turns it off.");
    expect(exitCodeOf(text)).toBe(0);
    expect(recallOn(dataDir)).toBe(false);
    expect(captureIs()).toBe(true);
  });

  it.each([
    ["recall and capture off"],
    ["recall off, capture off"],
    ["capture and recall off"],
    // Recall named with any word that could mean capture turns both off, never recall alone.
    ["turn off capturing but keep recall on"],
    ["turn capturing off, recall on"],
    ["off so you never recall this"],
    ["turn off capture but keep recall on"],
    ["turn it off, I don't want my agents to recall any of this"],
    ["turn everything off"],
    ["stop all of it"],
  ])("both, for %j", async (typed) => {
    captureOn();
    setRecall(dataDir, true);
    const text = await run(typed);
    expect(text).toContain("Recall is off");
    expect(text).toContain("Automatic capture is off.");
    expect(text).toContain("so it turned off capture and recall.");
    expect(text).toContain("To turn capture back on, run /metaphor:capture allow.");
    expect(text).toContain("To turn recall back on, run /metaphor:capture recall allow.");
    expect(exitCodeOf(text)).toBe(0);
    expect(recallOn(dataDir)).toBe(false);
    expect(captureIs()).toBe(false);
  });

  it("capture, when recall's off fails", async () => {
    captureOn();
    setRecall(dataDir, true);
    keepFromHook(expansion("recall and capture off"), { CLAUDE_PLUGIN_DATA: dataDir }, Date.now());
    const text = await commandOutput(passed(), {}, (dir, slot) => {
      const store = fileStore(dir, slot);
      if (slot === "recall") {
        store.removeSurely = async () => {
          throw new Error("no keychain program");
        };
      }
      return store;
    });
    expect(text).toContain("Metaphor failed before it finished. Automatic capture is off.");
    expect(exitCodeOf(text)).toBe(1);
    expect(captureIs()).toBe(false);
  });

  it("fails, changing nothing, when it has no data folder", async () => {
    const text = await commandOutput(["--", "off"], {}, fileStore);
    expect(text).toBe("Metaphor couldn't find its data folder, so nothing changed.");
    expect(exitCodeOf(text)).toBe(1);
  });

  it("capture, and says so when ending the sign-in then fails", async () => {
    captureOn();
    keepFromHook(expansion("off"), { CLAUDE_PLUGIN_DATA: dataDir }, Date.now());
    const text = await commandOutput(passed(), {}, (dir, slot) => {
      const store = fileStore(dir, slot);
      store.readAll = async () => {
        throw new Error("no keychain program");
      };
      store.remove = async () => {
        throw new Error("no keychain program");
      };
      return store;
    });
    expect(text).toContain("Metaphor failed before it finished. Automatic capture is off.");
    expect(exitCodeOf(text)).toBe(1);
    expect(captureIs()).toBe(false);
  });

  it("and removes the memory lines recall kept, as a plain off does", async () => {
    for (const typed of ["off", "off now", "turn it off"]) {
      const cache = join(dataDir, RECALL_CACHE_DIR, CARRY_DIR);
      mkdirSync(cache, { recursive: true });
      writeFileSync(join(cache, `${SESSION}.json`), "{}");
      await run(typed);
      expect(existsSync(join(cache, `${SESSION}.json`))).toBe(false);
    }
  });

  it("but never for another word that starts with off", async () => {
    captureOn();
    expect(await run("offline")).toContain("Usage:");
    expect(await run("off-topic")).toContain("Usage:");
    expect(await run("kickoff")).toContain("Usage:");
    expect(captureIs()).toBe(true);
  });
});
