import { describe, expect, it } from "vitest";
import {
  MOSTLY_SECRET,
  MOSTLY_SECRET_MIN_LENGTH,
  maskedShare,
  mostlySecret,
  redact,
  redactDeveloper,
  SECRET_MARK,
} from "../src/index.ts";
import cases from "./cases.json" with { type: "json" };

// Every credential here is made up and joined from parts at run time, so this file holds no
// string a secret scanner would report. The engine's own cases for `redact` stay in
// packages/engine/test/secrets.test.ts, which imports these rules through the engine.
const j = (...parts: string[]) => parts.join("");

// The package takes no Node types, so its rules cannot use Node by mistake. Its tests run in
// Node, and the linear-time tests read the process's CPU time.
declare const process: {
  cpuUsage(since?: { user: number; system: number }): { user: number; system: number };
};

// The cases every copy of these rules must pass, whatever language it is in.
const whole = (text: string) => text.replaceAll("¦", "");

const BEGIN = (kind: string) => j("-----", "BEGIN ", kind, "PRIVATE", " KEY-----");
const lower = "abcdefghijklmnopqrstuvwxyz";

describe("redactDeveloper masks each developer shape", () => {
  for (const { name, text, masked, engine } of cases.masked) {
    it(name, () => {
      expect(redactDeveloper(whole(text))).toBe(whole(masked));
      // Where the engine's rules alone don't give it, the case shows a developer shape at work.
      expect(redact(whole(text)) === whole(masked)).toBe(engine);
    });
  }

  it("masks what the engine's rules mask, such as OpenAI and Anthropic keys", () => {
    for (const text of [
      j("sk", "-proj-", "abcdefghij", "0123456789", "ABCD"),
      j("sk", "-ant-", "api03-", "abcdefghij", "0123456789"),
      j("AIza", "SyA", "abcdefghij0123456789ABCDEFGHIJ"),
      j("tok", "_x8KqLmN92pRsTuVwXyZa41Bc"),
    ]) {
      expect(redact(text)).toBe(SECRET_MARK);
      expect(redactDeveloper(text)).toBe(SECRET_MARK);
    }
  });

  it("gives the same text when run again", () => {
    for (const { text } of cases.masked) {
      const once = redactDeveloper(whole(text));
      expect(redactDeveloper(once)).toBe(once);
    }
  });
});

// Ordinary code talk that names secrets without holding one.
const codeTalk = cases.unchanged;

describe("redactDeveloper leaves ordinary code talk as written", () => {
  for (const text of codeTalk) {
    it(JSON.stringify(text), () => expect(redactDeveloper(text)).toBe(text));
  }
});

describe("maskedShare", () => {
  for (const { name, text, share, mostly_secret } of cases.shares) {
    it(`of ${name}`, () => {
      expect(maskedShare(whole(text))).toBe(share);
      expect(mostlySecret(whole(text))).toBe(mostly_secret);
    });
  }

  it("is 0 for empty text and text with no secret", () => {
    expect(maskedShare("")).toBe(0);
    expect(maskedShare("plain words")).toBe(0);
  });

  it("counts the characters of definite secrets", () => {
    expect(maskedShare(j("PASSWORD=", "hunter22"))).toBe(8 / 17);
    expect(maskedShare(j("gho", "_", lower, "0123456789"))).toBe(1);
    expect(maskedShare(j("sk", "-proj-", "abcdefghij", "0123456789"))).toBe(1);
  });

  it("leaves out the engine's generic rule, which long names set off", () => {
    const text = "rename handleOAuth2CallbackForGitHubProvider";
    expect(redact(text)).not.toBe(text);
    expect(maskedShare(text)).toBe(0);
  });

  it("scores ordinary code talk low", () => {
    for (const text of [
      ...codeTalk,
      "rename handleOAuth2CallbackForGitHubProvider to handleGitHubOAuth2Callback",
      "Why does useQueryClientV5Provider re-render when getServerSideProps2 runs?",
    ]) {
      expect(maskedShare(text)).toBe(0);
    }
  });

  it("does not count a mark the text held already", () => {
    expect(maskedShare(`masked as ${SECRET_MARK}`)).toBe(0);
  });
});

describe("mostlySecret", () => {
  const env = [
    j("OPENAI_API_KEY=", "abcdefghij0123456789abcdefghij0123456789abcdefghij"),
    j("STRIPE_SECRET_KEY=", "abcdefghij0123456789abcdefghij0123456789abcdefghij"),
    j("GITHUB_TOKEN=", "abcdefghij0123456789abcdefghij0123456789abcdefghij"),
    j("DATABASE_URL=postgres://app:", "abcdefghij0123456789abcdefghij", "@db/app"),
  ].join("\n");

  it("drops a pasted .env file", () => {
    expect(env.length).toBeGreaterThanOrEqual(MOSTLY_SECRET_MIN_LENGTH);
    expect(maskedShare(env)).toBeGreaterThan(MOSTLY_SECRET);
    expect(mostlySecret(env)).toBe(true);
  });

  it("keeps a turn shorter than the minimum, however secret", () => {
    const key = j("gho", "_", lower, "0123456789");
    expect(maskedShare(key)).toBe(1);
    expect(mostlySecret(key)).toBe(false);
  });

  it("keeps a question with one key in it", () => {
    const question = j(
      "Why does the deploy fail with 401 when I set GITHUB_TOKEN=",
      "abcdefghij0123456789",
      " in the workflow? It worked yesterday, and nothing in the repository changed since then. ",
      "I checked the token's scopes and its expiry, and both look right to me.",
    );
    expect(question.length).toBeGreaterThanOrEqual(MOSTLY_SECRET_MIN_LENGTH);
    expect(mostlySecret(question)).toBe(false);
  });
});

describe("every rule runs in linear time", () => {
  // Each input is measured at a sixteenth of N and at N.
  const N = 200_000;
  // Sixteen times the input: sixteen times the time if linear, 256 if quadratic. Measured 10
  // times alone and 50 times as one of five copies beside four busy CPUs, the rules as they are
  // grew 8.4 to 24.9 times, and a PEM rule that scans from each BEGIN to the end of the text
  // grew 200 to 231 times on unclosed PEM headers. The bound sits between, four times linear and
  // a quarter of quadratic, as in open/plugins/claude-code/test/clean.test.ts.
  const BOUND = 64;
  // The block scalar inputs have a line per header, and their length is about the square of
  // the lines: 600 lines make about N.
  const lines = (n: number) => Math.round(600 * Math.sqrt(n / N));
  // Each input is built to make a careless rule rescan the rest of the text from many starts,
  // so its time grows with the square of the input's length. A linear rule's grows with the
  // length. Each is a function of n, the length it is measured at.
  const inputs: [string, (n: number) => string][] = [
    ["hyphen-joined words", (n) => "a-".repeat(n)],
    ["hyphen-joined mixed words", (n) => "aB3-".repeat(n / 2)],
    ["repeated sk-", (n) => "sk-".repeat(n)],
    ["sk- then hyphens", (n) => `sk-${"-".repeat(n)}`],
    ["unclosed PEM headers", (n) => BEGIN("").repeat(n / 20)],
    ["PEM header then hyphens", (n) => `${BEGIN("")}${"-".repeat(n)}`],
    ["PEM BEGIN then a long header", (n) => `-----BEGIN ${"A".repeat(n)}`],
    ["repeated eyJ-", (n) => "eyJ-".repeat(n)],
    ["JWT-like segments", (n) => "eyJaaaaaaaa.".repeat(n / 4)],
    ["repeated schemes", (n) => "a://".repeat(n)],
    ["repeated user info", (n) => "a://a:".repeat(n)],
    ["user info with no @", (n) => `a://a:${"a".repeat(n)}`],
    ["repeated Bearer", (n) => "Bearer ".repeat(n / 2)],
    ["repeated assignments", (n) => "A=".repeat(n)],
    ["repeated open quotes", (n) => "A='".repeat(n)],
    ["repeated open double quotes", (n) => 'A="'.repeat(n)],
    ["repeated spaced quotes", (n) => 'TOKEN = "'.repeat(n / 4)],
    ["repeated JSON keys", (n) => '"a":"'.repeat(n)],
    ["repeated flags", (n) => "--a=".repeat(n)],
    ["block scalar heads in one long comment", (n) => "password: | # ".repeat(n / 7)],
    ["block scalar heads with a tag", (n) => "password:!".repeat(n / 5)],
    ["block scalar heads after carriage returns", (n) => "password: |\r".repeat(n / 6)],
    ["names with blank lines after them", (n) => "password:\n\n".repeat(n / 6)],
    ["a long value of slashes on the next line", (n) => `password:\na1${"/".repeat(n)}`],
    ["base64 on the next line", (n) => `the token:\n${"aB3/xY9+".repeat(n / 8)}`],
    ["names on the next line", (n) => "token:\n".repeat(n / 7)],
    ["Bearer on lines of its own", (n) => "Bearer\n".repeat(n / 7)],
    ["secret names in each other's values", (n) => "api_key:".repeat(n / 8)],
    ["calls in each other's values", (n) => "api_key:a(".repeat(n / 10)],
    ["schemes named on one line", (n) => "Bearer a=".repeat(n / 9)],
    ["block scalar heads on one line", (n) => "password: | ".repeat(n / 12)],
    ["a secret name then blanks", (n) => `password${" ".repeat(n)}`],
    ["a secret name in quotes of its own", (n) => 'x="key='.repeat(n / 7)],
    ["a long value that is almost a call", (n) => `x: secret:${"a".repeat(n)}`],
    ["a long secret name", (n) => `${"TOKEN_".repeat(n / 2)}=x`],
    ["a long camel-case name", (n) => `${"aB".repeat(n)}=x`],
    ["closers after a secret value", (n) => `PASSWORD=x${")".repeat(n)}`],
    ["a long secret value", (n) => `PASSWORD=${"x".repeat(n)}`],
    ["repeated webhook secrets", (n) => "whsec_+".repeat(n / 2)],
    ["repeated Slack refresh prefixes", (n) => "xoxe.xoxp-".repeat(n / 4)],
    ["repeated webhook URLs", (n) => "https://hooks.slack.com/services/".repeat(n / 10)],
    ["user info then @ signs", (n) => `a://a:${"@".repeat(n)}`],
    ["repeated user info and @", (n) => "a://:@".repeat(n / 6)],
    ["user info then @ and words", (n) => `a://a:${"a@".repeat(n / 2)}`],
    ["a long template opener", (n) => `PASSWORD=$${"{".repeat(n)}`],
    ["a long unclosed reference", (n) => `PASSWORD=$${"{A".repeat(n / 2)}`],
    ["repeated template openers", (n) => `PASSWORD=${"{{".repeat(n / 2)}`],
    ["blanks before each assignment", (n) => "  - a=b\n".repeat(n / 8)],
    ["blanks after each value", (n) => "token: x ".repeat(n / 9)],
    ["repeated exports", (n) => "export export ".repeat(n / 14)],
    ["a long run of blanks then an assignment", (n) => `${" ".repeat(n)}PASSWORD=x`],
    ["a value full of brackets", (n) => `PASSWORD=${"({[".repeat(n / 3)}${")".repeat(n / 3)}`],
    ["repeated query starts", (n) => "?a".repeat(n / 2)],
    ["user info then # signs", (n) => `a://a:${"#".repeat(n)}`],
    ["repeated user info and #", (n) => "a://:#@".repeat(n / 7)],
    ["query parameter with a long value", (n) => `?token=${"a".repeat(n)}`],
    ["repeated query names with no =", (n) => `?${"a.".repeat(n / 2)}`],
    ["repeated default openers", (n) => "$".concat("{A:-x").repeat(n / 6)],
    ["a default with no closing brace", (n) => `$${"{A:-"}${"x".repeat(n)}`],
    ["repeated block scalar headers", (n) => "password: |\n".repeat(n / 12)],
    ["a deep indent then a header", (n) => `${" ".repeat(n)}password: |\n  x`],
    ["a block scalar with a long body", (n) => `password: |\n${"  x\n".repeat(n / 4)}`],
    // A header per line, each indented one more or one less than the last. The text is about
    // the square of the lines, so lines(n) of them make a text of about n.
    [
      "block scalars nested ever deeper",
      (n) => Array.from({ length: lines(n) }, (_, i) => `${" ".repeat(i)}password: |\n`).join(""),
    ],
    [
      "block scalars ever shallower",
      (n) =>
        Array.from({ length: lines(n) }, (_, i) => `${" ".repeat(lines(n) - i)}password: |\n`).join(
          "",
        ),
    ],
  ];

  // Every prefix and separator the rules know, mixed at random.
  const pieces = [
    "-",
    "_",
    ".",
    ":",
    "/",
    "@",
    "=",
    '"',
    "'",
    " ",
    "\n",
    "a",
    "Z",
    "7",
    "eyJ",
    "sk-",
    "://",
    "BEGIN",
    "-----",
    "Bearer ",
    "PASSWORD",
    "TOKEN",
    "xox",
    "mtph_",
  ];
  inputs.push([
    "random prefixes and separators",
    (n) => {
      let seed = 3;
      const rand = (k: number) => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return Math.floor(seed / 65536) % k;
      };
      let mix = "";
      while (mix.length < n) mix += pieces[rand(pieces.length)];
      return mix;
    },
  ]);

  // Milliseconds of CPU per call, not of the clock: on a crowded runner the clock also counts the
  // time spent waiting for a CPU, and the longer input waits more. The inputs are made before the
  // clock starts, so only the rules count. A call shorter than the CPU clock can measure is
  // repeated until the calls together fill WINDOW_MS, so a short input's time is measured, not
  // rounded up to the clock's grain.
  const WINDOW_MS = 20;
  const cpu = (call: () => unknown): number => {
    const started = process.cpuUsage();
    let [calls, spentMs] = [0, 0];
    do {
      call();
      calls += 1;
      const { user, system } = process.cpuUsage(started);
      spentMs = (user + system) / 1000;
    } while (spentMs < WINDOW_MS);
    return spentMs / calls;
  };

  /** How many times the CPU time of `rules` grows when the input grows from n / 16 to n. */
  const growth = (
    rules: (text: string) => unknown,
    input: (n: number) => string,
    n = N,
  ): number => {
    const [short, long] = [input(n / 16), input(n)];
    let [shortMs, longMs] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
    // Taking turns gives both lengths the same neighbours. The least of three drops a run
    // that a collection or a busy neighbour slowed.
    for (let turn = 0; turn < 3; turn++) {
      shortMs = Math.min(
        shortMs,
        cpu(() => rules(short)),
      );
      longMs = Math.min(
        longMs,
        cpu(() => rules(long)),
      );
    }
    return longMs / shortMs;
  };

  const everyRule = (text: string) => {
    redact(text);
    redactDeveloper(text);
    maskedShare(text);
  };

  for (const [name, input] of inputs) {
    it(name, () => {
      expect(growth(everyRule, input)).toBeLessThan(BOUND);
    });
  }

  // The mistake a rule that is not anchored makes: from each start, a run of name characters
  // that never meets its = is read to the end of the text again.
  const backtracking = (text: string) => text.replace(/[\w-]+=/g, SECRET_MARK);

  it("fails a rule that takes the square of the input's length", () => {
    expect(growth(backtracking, (n) => "a-".repeat(n / 2), 8_000)).toBeGreaterThan(BOUND);
  });
});
