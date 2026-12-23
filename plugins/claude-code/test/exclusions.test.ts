// What the person keeps out, their pause and lists, a repo's .metaphor/no-capture file and the
// built-in folders, holds for recall and for capture, whether capture is on or off
// (src/policy.ts). Every case has a control the same rule lets through.

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CLAUDE_CODE,
  GrantStore,
  handle,
  promptIdOf,
  REPO_OPT_OUT,
  type SessionId,
  SIGNED_IN_FILE,
  sessionIdOf,
  spooled,
  useHost,
} from "../src/core.ts";
import { recallFor, setRecall } from "../src/recall.ts";
import { gitRepo } from "./fixtures.ts";
import {
  ATTENDED_ENV,
  EXAMPLE_HOST,
  exampleGrant,
  fakeFetch,
  ORIGIN,
  recallAnswer,
  SESSION,
  type Sent,
} from "./recall-fixtures.ts";

const OTHER = "0a9b8c7d-6e5f-4a3b-9c2d-1e0f9a8b7c6d";
const LINE = "- The billing repo runs its tests with pnpm test [from m1]";

// The real clock: the spool drops a turn by its file's age, so a made-up time would empty it.
let now: number;
let home: string;
let dataDir: string;
/** A repo the rules below keep out, and one beside it that they don't. */
let secret: string;
let open: string;
let store: GrantStore;
let sent: Sent[];
let asked: number;

beforeEach(async () => {
  useHost(EXAMPLE_HOST);
  home = realpathSync(mkdtempSync(join(tmpdir(), "plugin-exclusions-")));
  dataDir = join(home, "data");
  mkdirSync(dataDir, { mode: 0o700 });
  secret = gitRepo(join(home, "code", "secret"), "git@git.example.com:Acme/Secret.git");
  open = gitRepo(join(home, "code", "open"), "git@git.example.com:Acme/Open.git");
  store = new GrantStore(dataDir, { system: undefined, slot: "recall" });
  now = Date.now();
  await store.write(exampleGrant({ grantedAt: now - 1000, accessExpiresAt: now + 3_600_000 }));
  setRecall(dataDir, true);
  writeFileSync(join(dataDir, SIGNED_IN_FILE), "");
  sent = [];
  asked = 0;
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  useHost(CLAUDE_CODE);
});

interface At {
  readonly cwd: string;
  readonly session?: string;
}

function session(id: string): SessionId {
  const value = sessionIdOf(id);
  if (value === undefined) throw new Error("not a session");
  return value;
}

const env = () => ({ CLAUDE_PLUGIN_DATA: dataDir, [ATTENDED_ENV]: "1" });

/** Whether a prompt at `at` reached the server: each asks its own question, so none is a repeat. */
async function recalled(at: At): Promise<boolean> {
  const before = sent.length;
  asked += 1;
  const block = await recallFor(
    {
      session: session(at.session ?? SESSION),
      cwd: at.cwd,
      text: `Which test runner does billing service number ${asked} use?`,
    },
    {
      dataDir,
      env: env(),
      home,
      now,
      origin: ORIGIN,
      store,
      fetch: fakeFetch(sent, () => recallAnswer(`${LINE} ${asked}`)),
    },
  );
  const reached = sent.length > before;
  expect(block !== undefined).toBe(reached);
  return reached;
}

/** Whether a prompt at `at` was spooled by capture's hook. */
function captured(at: At): boolean {
  const before = spooled(dataDir).length;
  asked += 1;
  handle(
    {
      kind: "prompt",
      session: session(at.session ?? SESSION),
      turn: promptIdOf(`0a1b2c3d-4e5f-4a6b-8c7d-${String(asked).padStart(12, "0")}`),
      cwd: at.cwd,
      subagent: false,
      text: `Rename the parse helper in billing service number ${asked}.`,
    },
    { env: env(), home, now, started: now },
  );
  return spooled(dataDir).length > before;
}

interface Rule {
  readonly name: string;
  /** What capture.json holds besides `on`. */
  readonly controls: () => Record<string, unknown>;
  readonly prepare?: () => void;
  readonly out: () => At;
  readonly through: () => At;
}

const inside = (name: string): Rule => ({
  name: `the built-in list, ${name}`,
  controls: () => ({}),
  prepare: () => mkdirSync(join(home, name, "keys"), { recursive: true }),
  out: () => ({ cwd: join(home, name, "keys") }),
  through: () => ({ cwd: open }),
});

const rules: readonly Rule[] = [
  {
    name: "a denied folder",
    controls: () => ({ deny: [secret] }),
    out: () => ({ cwd: secret }),
    through: () => ({ cwd: open }),
  },
  {
    name: "a denied remote",
    controls: () => ({ deny: ["git.example.com/acme/secret"] }),
    out: () => ({ cwd: secret }),
    through: () => ({ cwd: open }),
  },
  {
    name: "an allow-list of folders",
    controls: () => ({ allow: [open] }),
    out: () => ({ cwd: secret }),
    through: () => ({ cwd: open }),
  },
  {
    name: "an allow-list of remotes",
    controls: () => ({ allow: ["git.example.com/acme/open"] }),
    out: () => ({ cwd: secret }),
    through: () => ({ cwd: open }),
  },
  {
    name: "a session's pause",
    controls: () => ({ paused_session: SESSION }),
    out: () => ({ cwd: open }),
    through: () => ({ cwd: open, session: OTHER }),
  },
  {
    name: "a repo's no-capture file",
    controls: () => ({}),
    prepare: () => {
      mkdirSync(join(secret, ".metaphor"));
      writeFileSync(join(secret, REPO_OPT_OUT), "");
    },
    out: () => ({ cwd: secret }),
    through: () => ({ cwd: open }),
  },
  {
    name: "the built-in list, the home folder",
    controls: () => ({}),
    out: () => ({ cwd: home }),
    through: () => ({ cwd: open }),
  },
  inside(".ssh"),
  inside(".aws"),
  inside(".config"),
];

function write(controls: Record<string, unknown> | string): void {
  writeFileSync(
    join(dataDir, "capture.json"),
    typeof controls === "string" ? controls : JSON.stringify(controls),
  );
}

describe.each([
  { capture: "on", on: { on: true } },
  { capture: "off", on: { on: false } },
  { capture: "never turned on", on: {} },
])("with capture $capture", ({ on }) => {
  it.each(rules)("keeps out $name", async (rule) => {
    rule.prepare?.();
    write({ ...on, ...rule.controls() });
    expect(await recalled(rule.out())).toBe(false);
    expect(await recalled(rule.through())).toBe(true);
    expect(captured(rule.out())).toBe(false);
    expect(captured(rule.through())).toBe("on" in on && on.on === true);
  });

  it("keeps everything out while paused, until the pause ends", async () => {
    write({ ...on, paused_until: now + 60_000 });
    expect(await recalled({ cwd: open })).toBe(false);
    expect(captured({ cwd: open })).toBe(false);
    write({ ...on, paused_until: now });
    expect(await recalled({ cwd: open })).toBe(true);
  });
});

describe("a controls file that can't be read", () => {
  it.each([
    ["not JSON", "{"],
    ["a list that isn't one", '{"on": false, "deny": "~/code/secret"}'],
    ["a misspelt list", '{"on": false, "denny": ["~/code/secret"]}'],
  ])("keeps everything out: %s", async (_, text) => {
    write(text);
    expect(await recalled({ cwd: open })).toBe(false);
    expect(captured({ cwd: open })).toBe(false);
  });

  it("keeps nothing out when there is no file", async () => {
    expect(await recalled({ cwd: open })).toBe(true);
  });
});
