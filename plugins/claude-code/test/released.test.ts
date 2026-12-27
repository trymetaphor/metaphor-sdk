import { describe, expect, it } from "vitest";
import { clean } from "../src/clean.ts";
import { j } from "./fixtures.ts";
import * as released from "./released-rules.ts";

// What 0.1.9 masked must stay masked. Its rules run beside today's `clean` on texts put together from
// lines of `.env` files, YAML, JSON, curl commands and chat, each with made-up secrets of its own.
// Whole secrets aren't enough to look for: a rule can mask the start of one and send its tail.

type Kind = "prompt" | "reply" | "command";

/** How many different texts each kind gets. */
const TEXTS = 20_000;

/** The shortest piece of a secret that counts as sent. */
const PIECE = 6;

/** Whole numbers under `k`, the same ones each run (mulberry32, which doesn't repeat for 2 ** 32). */
function numbers(seed: number): (k: number) => number {
  let state = seed;
  return (k) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * k);
  };
}

const LOWER = "abcdefghijklmnopqrstuvwxyz";
const UPPER = LOWER.toUpperCase();
const DIGITS = "0123456789";
const HEX = `${DIGITS}abcdef`;
const BASE32 = `${UPPER}234567`;
const MIXED = `${LOWER}${UPPER}${DIGITS}`;

const SECRET_NAMES = [
  "DB_PASSWORD",
  "POSTGRES_PASSWORD",
  "DB2_PASSWORD",
  "password",
  "smtp_pass",
  "api_key",
  "API_KEY",
  "apiKey",
  "x-api-key",
  "token",
  "AUTH_TOKEN",
  "client_secret",
  "s3_secret_access_key",
  "Authorization",
  "AUTHORIZATION",
  "auth0ManagementClientSecret",
  "oauth2GoogleClientSecret",
];
const OTHER_NAMES = [
  "name",
  "host",
  "DB_HOST",
  "user",
  "url",
  "image",
  "id2",
  "auth",
  "AUTH_TYPE",
  "AUTH_HEADER",
  "tokenType",
  "SESSION_ID",
];
const OTHER_VALUES = [
  "Bearer",
  "Basic",
  "bearer",
  "basic",
  "",
  "none",
  "true",
  "localhost",
  "5432",
  "postgres:16",
  '""',
  "''",
  "app",
  '"x',
  "'y",
];
const BREAKS = ["\n", "\n", "\n", "\r\n", "\n\n", " ", "\n  ", "\n    "];

interface Text {
  readonly text: string;
  readonly secrets: readonly string[];
}

/** Texts without end, each of two to six lines, one of them at least with a secret. */
function* texts(seed: number): Generator<Text> {
  const below = numbers(seed);
  const one = <T>(of: readonly T[]): T => of[below(of.length)] as T;
  const some = (of: string, length: number) =>
    Array.from({ length }, () => of.charAt(below(of.length))).join("");
  const shapes = [
    () => some(HEX, 32),
    () => some(LOWER, 12),
    () => `${some(LOWER, 8)}-${some(HEX, 8)}`,
    () => `${some(LOWER, 5)} ${some(LOWER, 6)}`,
    () => `hunt${some(HEX, 8)}`,
    () => `p@ss!${some(HEX, 6)}`,
    () => some(BASE32, 20),
    () => `${some(BASE32, 23)}=`,
    () => `${some(`${MIXED}+/`, 23)}=`,
    () => `${some(`${MIXED}+/`, 30)}==`,
    () => `aB3${some(MIXED, 23)}.${some(MIXED, 12)}`,
    () => `aB3${some(MIXED, 23)}+${some(MIXED, 9)}/${some(MIXED, 6)}=`,
    () => j("glpat", "-", some(MIXED, 20), ".01.", some(HEX, 9)),
  ];
  let secrets: string[] = [];
  const secret = () => {
    const made = one(shapes)();
    secrets.push(made);
    return made;
  };
  const name = () => one(SECRET_NAMES);
  // Lower case alone, so only the rule for keys knows it.
  const pem = (lead: string) => {
    const body = [some(LOWER, 40), some(LOWER, 40), some(LOWER, 20)];
    secrets.push(...body);
    const line = (word: string) => j("-----", word, " PRIVATE", " KEY-----");
    return [`${lead}${line("BEGIN")}`, ...body, line("END")].join("\n");
  };
  const scheme = () => one(["Bearer", "Basic", "bearer"]);
  const lines = [
    () => `${name()}=${secret()}`,
    () => `${name()}: ${secret()}`,
    () => `${name()}: "${secret()}"`,
    () => `"${name()}": "${secret()}",`,
    () => `- ${name()}=${secret()}`,
    () => `export ${name()}='${secret()}'`,
    () => `my ${name()}: ${secret()} is it`,
    () => `use this: ${name()}: ${secret()}`,
    () => `login(${name()}=${secret()})`,
    () => `--token ${secret()}`,
    () => `${name()}:\n${secret()}`,
    () => `${name()}:\n    "${secret()}",`,
    () => `${name()}: |\n    ${secret()}`,
    () => `${name()}=\${${name()}:-${secret()}}`,
    () => `${name()}=x,${scheme()} ${secret()}`,
    () => `CONNECTION="Server=db;Password=${secret()};x=1"`,
    () => pem(`${name()}=`),
    () => pem(""),
    () => `Authorization: ${scheme()} ${secret()}`,
    () => `Authorization: ${scheme()}\n  ${secret()}`,
    () => `curl -H "Authorization: ${scheme()} ${secret()}" https://h.test/x`,
    () => `curl -H "Authorization: ${scheme()}\n  ${secret()}" https://h.test/x`,
    () => `${scheme()} ${secret()}`,
    () => `https://u:${secret()}@h.test/x`,
    () => `https://h.test/?token=${secret()}&a=1`,
    () => secret(),
    () => `"${secret()}"`,
    () => `${name()}:`,
    () => `${name()}=`,
    () => `${name()}: |`,
    () => `${name()}: ${one(OTHER_VALUES)}`,
    () => `${name()}=${one(OTHER_VALUES)}`,
    () => `${one(OTHER_NAMES)}: ${one(OTHER_VALUES)}`,
    () => `${one(OTHER_NAMES)}=${one(OTHER_VALUES)}`,
    () => `"${one(OTHER_NAMES)}": "${one(OTHER_VALUES)}",`,
    () => `${one(OTHER_NAMES)}:`,
    () => "Bearer",
    () => "# a comment, don't mind",
    () => "it doesn't work, why?",
    () => "fix this:",
    () => "{",
    () => "}",
  ];
  while (true) {
    secrets = [];
    const usual = one(BREAKS);
    let text = "";
    for (let left = 2 + below(5); left > 0; left--) {
      text += one(lines)() + (below(5) === 0 ? one(BREAKS) : usual);
    }
    if (secrets.length > 0) yield { text, secrets };
  }
}

/** What 0.1.9 sent of `text`: undefined when it dropped the turn. It put a command on one line first. */
function sentBefore(text: string, kind: Kind): string | undefined {
  const own = kind === "command" ? `/x ${text.trim().replace(/\s+/g, " ")}` : text.trim();
  return released.mostlySecret(own) ? undefined : released.redactDeveloper(own);
}

/** What is sent of `text` now: undefined when the turn is dropped. */
function sentNow(text: string, kind: Kind): string | undefined {
  const typed =
    kind === "command"
      ? `<command-name>/x</command-name><command-args>${text}</command-args>`
      : text;
  const cleaned = clean(typed, kind === "reply" ? "assistant" : "user");
  return cleaned.kind === "keep" ? cleaned.text : undefined;
}

const NAME = `["']?(?:${SECRET_NAMES.join("|")})["']?`;

// What stands before a secret that a slash command may lose. Its lines are masked before they are
// joined, and that can take the secret's own name for part of another value. Nobody types these; a
// file broken by hand could hold one. A prompt and a reply may lose nothing.
const ALLOWED = [
  // The name is in the block under another secret's name: "password: |", then "  token:".
  new RegExp(
    `(?:^|\\n)([ \\t]*)[^\\n]*${NAME}: \\|[ \\t]*(?:#[^\\n]*)?\\r?\\n(?:[ \\t\\r]*\\n|\\1[ \\t]+[^\\n]*\\n)*(?:\\1[ \\t]+[^\\n]*\\s+)["']?$`,
  ),
  // The name is itself another's value: "api_key: DB_PASSWORD:".
  new RegExp(`${NAME}[:=]\\s*${NAME}[:=]\\s*(?:bearer\\s*|basic\\s*)?["']?$`, "i"),
  // The name holds a digit and follows a scheme, whose credentials it is taken for:
  // "AUTH_TYPE=basic s3_secret_access_key:". 0.1.9 does the same.
  new RegExp(`(?:bearer|basic)["']?,?\\s+(?=\\S*\\d)${NAME}[:=]\\s*["']?$`, "i"),
  // A quote that opens a value and isn't closed on its line pairs with one on a later line.
  /[:=][ ]?["'][xy]?\s/,
];

/** The pieces of `secret` that `now` holds and `before` doesn't. */
const newlySent = (secret: string, before: string, now: string): string[] =>
  Array.from({ length: Math.max(1, secret.length - PIECE + 1) }, (_, at) =>
    secret.slice(at, at + PIECE),
  ).filter((piece) => now.includes(piece) && !before.includes(piece));

describe("what 0.1.9 masked is still masked", () => {
  it.each<Kind>(["prompt", "reply", "command"])("in a %s", (kind) => {
    const seen = new Set<string>();
    const lost: object[] = [];
    let masked = 0;
    for (const { text, secrets } of texts(1)) {
      if (seen.size === TEXTS) break;
      if (seen.has(text)) continue;
      seen.add(text);
      const before = sentBefore(text, kind);
      const now = sentNow(text, kind);
      masked += secrets.filter((secret) => before === undefined || !before.includes(secret)).length;
      if (now === undefined) continue;
      for (const secret of secrets) {
        const pieces = newlySent(secret, before ?? "", now);
        const lead = text.slice(0, text.indexOf(secret));
        const allowed = kind === "command" && ALLOWED.some((form) => form.test(lead));
        if (pieces.length > 0 && !allowed) lost.push({ text, before, now, secret });
      }
    }
    expect(lost).toEqual([]);
    expect(masked).toBeGreaterThan(TEXTS);
  });
});
