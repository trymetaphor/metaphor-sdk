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

// Every credential here is made up and joined from parts at run time, so this file holds no
// string a secret scanner would report. The engine's own cases for `redact` stay in
// packages/engine/test/secrets.test.ts, which imports these rules through the engine.
const j = (...parts: string[]) => parts.join("");

// The package takes no Node types, so its rules cannot use Node by mistake. Its tests run in
// Node, and the linear-time tests read the process's CPU time.
declare const process: {
  cpuUsage(since?: { user: number; system: number }): { user: number; system: number };
};

const BEGIN = (kind: string) => j("-----", "BEGIN ", kind, "PRIVATE", " KEY-----");
const END = (kind: string) => j("-----", "END ", kind, "PRIVATE", " KEY-----");
const lower = "abcdefghijklmnopqrstuvwxyz";
const hex = (n: number) => "0123456789abcdef".repeat(Math.ceil(n / 16)).slice(0, n);

describe("redactDeveloper masks each developer shape", () => {
  // [shape, text, expected]. Each text is one the engine's rules leave at least partly
  // unmasked, so the case shows the new rule at work.
  const cases: [string, string, string][] = [
    [
      "PEM private key",
      `${BEGIN("RSA ")}\nMIIEow${lower}\n${END("RSA ")}\nok`,
      `${SECRET_MARK}\nok`,
    ],
    ["OpenSSH private key", `${BEGIN("OPENSSH ")}\nb3Blbn\n${END("OPENSSH ")}`, SECRET_MARK],
    ["PEM key cut off before its end", `key:\n${BEGIN("")}\nMIIEv${lower}`, `key:\n${SECRET_MARK}`],
    [
      "Google Cloud service-account key",
      j(
        '{"private_key_id": "',
        hex(40),
        '", "private_key": "',
        BEGIN(""),
        "\\nMIIEv",
        lower,
        "\\n",
        END(""),
        '\\n"}',
      ),
      j('{"private_key_id": "', hex(40), '", "private_key": "', SECRET_MARK, '"}'),
    ],
    [
      "JWT",
      j(
        "token ",
        "eyJhbGci",
        "OiJIUzI1NiJ9",
        ".",
        "eyJzdWIi",
        "OiIxMjM0In0",
        ".",
        "abc_def-ghi123",
      ),
      `token ${SECRET_MARK}`,
    ],
    [
      "unsigned JWT",
      j("eyJhbGciOiJub25lIn0", ".", "eyJzdWIiOiIxMjM0In0", ". ok"),
      `${SECRET_MARK} ok`,
    ],
    [
      "URL password",
      j("postgres://app:", "hunter2hunter2", "@db.internal:5432/app"),
      `postgres://app:${SECRET_MARK}@db.internal:5432/app`,
    ],
    [
      "URL password with no user",
      j("redis://:", "s3cretpass", "@cache:6379"),
      `redis://:${SECRET_MARK}@cache:6379`,
    ],
    [
      "URL password holding @",
      j("postgres://app:", "p@ss@w0rd", "@db/app?sslmode=require"),
      `postgres://app:${SECRET_MARK}@db/app?sslmode=require`,
    ],
    [
      "URL password holding #",
      j("postgres://app:", "p%40ss!w0rd#x", "@db:5432/x"),
      `postgres://app:${SECRET_MARK}@db:5432/x`,
    ],
    [
      "bare key and Amazon signature in a query string",
      j("https://x.test/v1?key=", "abc", "&X-Amz-Signature=", "f00ba4"),
      `https://x.test/v1?key=${SECRET_MARK}&X-Amz-Signature=${SECRET_MARK}`,
    ],
    [
      "API key and access key in a query string",
      j("https://x.test/v1?api_key=", "abc", "&access_key=", "def"),
      `https://x.test/v1?api_key=${SECRET_MARK}&access_key=${SECRET_MARK}`,
    ],
    [
      "connection string password",
      j("Server=db;User Id=sa;Password=", "hunter2!x", ";"),
      `Server=db;User Id=sa;Password=${SECRET_MARK};`,
    ],
    [
      "Azure storage key",
      j("AccountName=acme;AccountKey=", "abc123def456==", ";"),
      `AccountName=acme;AccountKey=${SECRET_MARK};`,
    ],
    [".env line", j("STRIPE_SECRET_KEY=", "s3cr3tvalue"), `STRIPE_SECRET_KEY=${SECRET_MARK}`],
    [
      "shell export",
      j('export GITHUB_TOKEN="', "abc-def", '"'),
      `export GITHUB_TOKEN="${SECRET_MARK}"`,
    ],
    [
      "AWS credentials file",
      j("aws_secret_access_key = ", "wJalrXUtnFEMI/K7MDENG/bPxRfiCY", "EXAMPLEKEY"),
      `aws_secret_access_key = ${SECRET_MARK}`,
    ],
    ["YAML", j("db:\n  password: ", "s3cretpass99"), `db:\n  password: ${SECRET_MARK}`],
    [
      "compose secret with a word for a value",
      j("services:\n  db:\n    environment:\n      POSTGRES_PASSWORD: ", "example"),
      `services:\n  db:\n    environment:\n      POSTGRES_PASSWORD: ${SECRET_MARK}`,
    ],
    [
      "compose list entry",
      j("    environment:\n      - POSTGRES_PASSWORD=", "example"),
      `    environment:\n      - POSTGRES_PASSWORD=${SECRET_MARK}`,
    ],
    [".env line with a word for a value", j("API_KEY=", "letmein"), `API_KEY=${SECRET_MARK}`],
    [
      "env value before a command",
      j("DB_PASSWORD=", "hunter2x", " npm start"),
      `DB_PASSWORD=${SECRET_MARK} npm start`,
    ],
    ["value that starts with $", j("DB_PASSWORD=", "$ecretpw1"), `DB_PASSWORD=${SECRET_MARK}`],
    ["value in braces", j("API_TOKEN=", "{abc123}"), `API_TOKEN=${SECRET_MARK}`],
    [
      "token keyword argument",
      j("client(token=", "abc123def456", ")"),
      `client(token=${SECRET_MARK})`,
    ],
    [
      "quoted passphrase in .env",
      j('DB_PASSWORD="', "correct horse ", "battery staple", '"'),
      `DB_PASSWORD="${SECRET_MARK}"`,
    ],
    [
      "quoted passphrase in a shell export",
      j("export PASS='", "my secret ", "phrase", "'"),
      `export PASS='${SECRET_MARK}'`,
    ],
    [
      "quoted value with a space under a secret name",
      j('SECRET_KEY="', "s3cr3t ", "value", '"'),
      `SECRET_KEY="${SECRET_MARK}"`,
    ],
    [
      "quoted passphrase in YAML",
      j("db:\n  password: '", "two ", "words", "'"),
      `db:\n  password: '${SECRET_MARK}'`,
    ],
    [
      "access token in a query string",
      j("open https://x.test/cb?state=1&access_token=", "hunter", " now"),
      `open https://x.test/cb?state=1&access_token=${SECRET_MARK} now`,
    ],
    [
      "token as the first query parameter",
      j("https://x.test/api?token=", "abc123def", "&page=2"),
      `https://x.test/api?token=${SECRET_MARK}&page=2`,
    ],
    [
      "OAuth code and signature in a query string",
      j("https://x.test/cb?code=", "4/0Aabc", "&X-Amz-Signature=", "f00ba4", ")"),
      `https://x.test/cb?code=${SECRET_MARK}&X-Amz-Signature=${SECRET_MARK})`,
    ],
    [
      "token in a URL fragment",
      j("https://x.test/#id_token=", "abc", "&expires_in=3600"),
      `https://x.test/#id_token=${SECRET_MARK}&expires_in=3600`,
    ],
    [
      "object literal",
      j("login({ user: u, password: ", "hunter2pass", " })"),
      `login({ user: u, password: ${SECRET_MARK} })`,
    ],
    [
      "YAML block scalar",
      j("db:\n  password: >-\n    ", "correct horse\n    battery", "\n  host: db\n"),
      `db:\n  password: >-\n    ${SECRET_MARK}\n  host: db\n`,
    ],
    [
      "shell default for a secret variable",
      j("POSTGRES_PASSWORD: $", "{DB_PASSWORD:-", "example", "}"),
      j("POSTGRES_PASSWORD: $", "{DB_PASSWORD:-", SECRET_MARK, "}"),
    ],
    ["JSON", j('{"client_secret": "', "abcdef123456", '"}'), `{"client_secret": "${SECRET_MARK}"}`],
    ["command-line flag", j("psql --password=", "hunter2x"), `psql --password=${SECRET_MARK}`],
    [
      "Authorization header",
      j("Authorization: Bearer ", "abc123def456ghi789"),
      `Authorization: Bearer ${SECRET_MARK}`,
    ],
    ["AWS temporary access key", j("ASIA", "IOSFODNN7EXAMPLE"), SECRET_MARK],
    ["GitHub OAuth token", j("gho", "_", lower, "0123456789"), SECRET_MARK],
    ["Stripe restricted key", j("rk", "_live_", "abcdefghij0123456789"), SECRET_MARK],
    ["Stripe webhook secret", j("whsec", "_", lower, "0123"), SECRET_MARK],
    ["Slack refresh token", j("xoxe.xoxp", "-1-", "abcdefghij0123"), SECRET_MARK],
    ["Slack app token", j("xapp", "-1-", "a0123456789"), SECRET_MARK],
    [
      "Slack webhook",
      j("https://hooks.slack", ".com/services/", "T00000000/B00000000/", lower),
      SECRET_MARK,
    ],
    ["Google OAuth access token", j("ya29", ".", lower), SECRET_MARK],
    ["Cloudflare Origin CA key", j("v1.0", "-", hex(24), "-", hex(146)), SECRET_MARK],
    ["Cloudflare API token", j("cfut", "_", lower, "0123"), SECRET_MARK],
    ["Cloudflare Wrangler OAuth token", j("cfoat", "_", lower, "0123"), SECRET_MARK],
    ["Cloudflare Access service secret", j("cfast", "_", lower, "0123"), SECRET_MARK],
    ["npm token", j("npm", "_", lower, "0123456789"), SECRET_MARK],
    ["GitLab token", j("glpat", "-", "abcdefghij0123456789"), SECRET_MARK],
    ["Hugging Face token", j("hf", "_", lower, "0123"), SECRET_MARK],
    ["PyPI token", j("pypi", "-", lower, lower), SECRET_MARK],
    ["Metaphor access token", j("mtph", "_at_", lower, "0123456789"), SECRET_MARK],
  ];

  for (const [shape, text, expected] of cases) {
    it(shape, () => {
      expect(redactDeveloper(text)).toBe(expected);
      expect(redact(text)).not.toBe(expected);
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
    for (const [, text] of cases) {
      const once = redactDeveloper(text);
      expect(redactDeveloper(once)).toBe(once);
    }
  });
});

// Ordinary code talk that names secrets without holding one.
const codeTalk = [
  "const token = getToken();",
  'if (token === "") return;',
  "password: z.string().min(8),",
  'password = input("Password: ")',
  "apiKey: process.env.API_KEY,",
  j("Set API_KEY=$API_KEY in CI, or API_KEY=$", "{{ secrets.API_KEY }}."),
  j("NPM_TOKEN: $", "{{ secrets.NPM_TOKEN }}"),
  "MAX_TOKENS=4096 and PASSWORD_MIN_LENGTH=12, TOKEN_TTL=3600",
  "DATABASE_URL=postgres://localhost:5432/app",
  "ENABLE_AUTH_TOKEN=true",
  "Password: required. The token: 5 minutes.",
  "token_type: Bearer",
  "The bearer token goes in the Authorization header.",
  "Clone ssh://git@github.com:org/repo.git, then open http://localhost:3000/@user.",
  "Keys start eyJ when they are base64 JSON.",
  "-----BEGIN PUBLIC KEY-----",
  "git push --force-with-lease origin main",
  "SECRET_MARK is [secret]; mask it as ****",
  "type Credentials = { user: string; password: string };",
  "conn = connect(host=host, password=password, token=DEFAULT_TOKEN)",
  "const password = userInput;",
  "return { user, password: hashedPassword, token: session.token };",
  '"forgotPassword": "Forgot your password?",',
  'resetPassword: "Reset your password",',
  "  password: see the vault entry",
  j("API_TOKEN=$", "{API_TOKEN:?unset}", " and $", "{PORT:-8080}"),
  "See https://x.test/search?q=token&page=2&code_style=dark#key-points",
  "GET /orders?status_code=404&country_code=US&sort_key=created_at&ExclusiveStartKey=a1",
  "Open http://h.test:8080/#frag@x for the docs.",
  'const label = "Enter your password";',
  "token_limit: |\n  4096\nhost: db",
  "PASSWORD=<your-password>",
  "",
];

describe("redactDeveloper leaves ordinary code talk as written", () => {
  for (const text of codeTalk) {
    it(JSON.stringify(text), () => expect(redactDeveloper(text)).toBe(text));
  }
});

describe("maskedShare", () => {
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
