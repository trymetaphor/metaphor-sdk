// The controls a person runs in a terminal (src/controls.ts): capture's and recall's, under
// OpenCode's name and in the folder the plugin uses inside OpenCode.

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CLAUDE_CODE,
  GrantStore,
  host,
  type Slot,
  useHost,
} from "@metaphorlabs/claude-code-plugin/core";
import { pluginDataDir } from "@metaphorlabs/plugin-core/data-dir";
import { recallOn, setRecall } from "@metaphorlabs/plugin-core/recall";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeServer } from "../../claude-code/test/fake-server.ts";
import { STUCK, stuckStore } from "../../claude-code/test/stuck-keychain.ts";
import { commandOutput } from "../src/controls.ts";
import { OPENCODE } from "../src/host.ts";

let root: string;
let dataDir: string;
let env: Record<string, string>;

const fileStore = (dir: string, slot: Slot) => new GrantStore(dir, { system: undefined, slot });

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "opencode-controls-")));
  env = { XDG_DATA_HOME: join(root, "data") };
  dataDir = pluginDataDir("opencode", env, "linux", root) as string;
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  useHost(CLAUDE_CODE);
});

const controls = (...argv: string[]) =>
  commandOutput(argv, env, { home: root, platform: "linux", storeOf: fileStore });

describe("the controls", () => {
  it("speak as OpenCode's, and name OpenCode's own command", async () => {
    const help = await controls("help");
    expect(host()).toBe(OPENCODE);
    expect(help).toContain(OPENCODE.command);
    expect(help).toContain(`${OPENCODE.command} recall`);
    for (const words of [["status"], ["on"], ["recall"], ["recall", "on"], ["nonsense"]]) {
      expect(await controls(...words)).not.toMatch(/Claude|Cursor|\/metaphor:capture/);
    }
  });

  it("keep their state in the folder the plugin uses inside OpenCode, never Claude Code's", async () => {
    env.CLAUDE_PLUGIN_DATA = join(root, "claude-code");
    await controls("off");
    expect(existsSync(join(root, "claude-code"))).toBe(false);
    expect(readdirSync(dataDir)).toContain("capture.json");
  });

  it.each([[["off"]], [["off", "now"]], [["OFF."]]])("turn capture off for %j", async (words) => {
    const file = join(dataDir, "capture.json");
    writeFileSync(file, '{"on":true}');
    expect(await controls(...words)).toContain("Automatic capture is off.");
    expect(JSON.parse(readFileSync(file, "utf8")).on).toBe(false);
  });

  it("say each line of a plain off once, and nothing of a host without recall", async () => {
    writeFileSync(join(dataDir, "capture.json"), '{"on":true}');
    setRecall(dataDir, true);
    const said = await controls("off");
    expect(said.split("To turn capture back on, run")).toHaveLength(2);
    expect(said.split("Recall before each prompt is still on")).toHaveLength(2);
    expect(said).not.toContain("has no recall");
  });

  it("say, before recall is allowed, how long a prompt waits for it", async () => {
    const said = await controls("recall", "on");
    expect(said).toContain(
      "If Metaphor takes longer than 1.5 seconds, nothing is added and the prompt goes on.",
    );
    expect(recallOn(dataDir)).toBe(false);
  });

  it("turn recall off whatever follows", async () => {
    setRecall(dataDir, true);
    expect(await controls("recall", "off", "now")).toContain("Recall is off");
    expect(recallOn(dataDir)).toBe(false);
  });

  it.each([[["help", "off"]], [["help", "me", "turn", "it", "off"]], [["turn it off"]]])(
    "turn capture off, never answer with the usage, for %j",
    async (words) => {
      const file = join(dataDir, "capture.json");
      writeFileSync(file, '{"on":true}');
      const said = await controls(...words);
      expect(said).toContain("Automatic capture is off.");
      expect(said).not.toContain("Usage:");
      expect(JSON.parse(readFileSync(file, "utf8")).on).toBe(false);
    },
  );

  it.each([
    [["turn", "recall", "off"]],
    [["off", "recall"]],
    [["is", "recall", "off?"]],
    [["turn", "off", "recalling"]],
    [["stop", "recalling"]],
    [["recall-off"]],
  ])("turn only recall off when recall is named, for %j", async (words) => {
    const file = join(dataDir, "capture.json");
    writeFileSync(file, '{"on":true}');
    setRecall(dataDir, true);
    const said = await controls(...words);
    expect(said).toContain("Recall is off");
    expect(recallOn(dataDir)).toBe(false);
    expect(JSON.parse(readFileSync(file, "utf8")).on).toBe(true);
  });

  it.each([
    [["recall", "and", "capture", "off"]],
    [["recall", "off,", "capture", "off"]],
    // Recall named with any word that could mean capture: both off, never recall alone.
    [["turn", "off", "capturing", "but", "keep", "recall", "on"]],
    [["turn", "capturing", "off,", "recall", "on"]],
    [["off", "so", "you", "never", "recall", "this"]],
    [["turn", "off", "auto-capture", "and", "auto-recall"]],
    [["automatic", "&", "recall", "off"]],
    [
      [
        "turn",
        "it",
        "off,",
        "I",
        "don't",
        "want",
        "my",
        "agents",
        "to",
        "recall",
        "any",
        "of",
        "this",
      ],
    ],
    [["stop", "everything"]],
  ])("turn both off when both are named, or could be, for %j", async (words) => {
    const file = join(dataDir, "capture.json");
    writeFileSync(file, '{"on":true}');
    setRecall(dataDir, true);
    const said = await controls(...words);
    expect(said).toContain("Recall is off");
    expect(said).toContain("Automatic capture is off.");
    expect(recallOn(dataDir)).toBe(false);
    expect(JSON.parse(readFileSync(file, "utf8")).on).toBe(false);
  });

  it("leave recall off until the person allows it", async () => {
    const said = await controls("recall", "on");
    expect(said).toContain("about 400 tokens");
    expect(said).toContain("allow");
    expect(recallOn(dataDir)).toBe(false);
  });

  it("say so where there is no safe data folder", async () => {
    const said = await commandOutput(["status"], {}, { home: "relative", platform: "linux" });
    expect(said).toBe("Metaphor couldn't find its data folder, so nothing changed.");
  });

  it("print a fixed line, never an error's own words", async () => {
    const broken = await commandOutput(["status"], env, {
      home: root,
      platform: "linux",
      storeOf: () => {
        throw new Error("/Users/someone/secret-path");
      },
    });
    expect(broken).toBe(
      `Metaphor failed before it finished. Automatic capture is off. Recall before each prompt is off. Run ${OPENCODE.command} status to see more.`,
    );
  });
});

describe("an off whose sign-in the keychain keeps", () => {
  const cases = STUCK.flatMap((fault) => [
    { fault, slot: "capture" as const, words: ["off"] },
    { fault, slot: "recall" as const, words: ["recall", "off"] },
  ]);
  it.each(cases)("never says $slot is signed out: $fault", async ({ fault, slot, words }) => {
    useHost(OPENCODE);
    const server = await fakeServer();
    try {
      const store = await stuckStore(dataDir, slot, fault, server.origin);
      const said = await commandOutput(words, env, {
        home: root,
        platform: "linux",
        storeOf: (dir, use) => (use === slot ? store : fileStore(dir, use)),
      });
      expect(said).toContain("so the sign-in couldn't be deleted.");
      expect(said).not.toMatch(/signed out|deleted here/);
      expect(store.ended()).toBe(true);
    } finally {
      await server.close();
    }
  });
});
