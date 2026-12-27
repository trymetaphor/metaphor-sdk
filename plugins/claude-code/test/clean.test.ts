import { SECRET_MARK } from "@metaphorlabs/secrets";
import { describe, expect, it } from "vitest";
import { clean, MAX_TURN_TEXT, stripInjected, truncate } from "../src/clean.ts";
import { MAX_INJECTED_CHARS, pick } from "../src/recall.ts";
import { GITHUB_TOKEN, j, PEM } from "./fixtures.ts";

const kept = (text: string) => {
  const cleaned = clean(text);
  if (cleaned.kind !== "keep") throw new Error(`expected keep, got ${cleaned.kind}`);
  return cleaned.text;
};

describe("injected blocks", () => {
  it("strips a system reminder and keeps what the person typed", () => {
    const text = j(
      "<system-reminder>\nThe user's files changed.\n</system-reminder>\n",
      "Why does the build fail on main?",
    );
    expect(kept(text)).toBe("Why does the build fail on main?");
  });

  it("strips several kinds of block, wherever they sit", () => {
    const text = [
      "Fix the flaky test.",
      "<local-command-stdout>npm ERR! one</local-command-stdout>",
      '<system-reminder kind="todo">old todos</system-reminder>',
      "<user-prompt-submit-hook>Injected by a hook</user-prompt-submit-hook>",
      "<task-notification><task-id>a1</task-id>done</task-notification>",
      "Then rerun it.",
    ].join("\n");
    expect(kept(text)).toBe("Fix the flaky test.\n\n\n\n\nThen rerun it.");
  });

  it("cuts an unclosed block to the end, so its text can't leak", () => {
    expect(kept("Keep this.\n<system-reminder>secret context with no close")).toBe("Keep this.");
  });

  it("leaves a tag whose name only starts the same", () => {
    expect(kept("Is <system-reminders> a made-up tag?")).toBe(
      "Is <system-reminders> a made-up tag?",
    );
  });

  it("skips a prompt that is nothing but a notice from a background task", () => {
    expect(clean("<task-notification>\nsummary\n</task-notification>").kind).toBe("empty");
  });

  it("keeps pasted text and drops its marker lines", () => {
    const text =
      'Look at this:\n<pasted_content id="1">\nline one\nline two\n</pasted_content id="1">';
    expect(kept(text)).toBe("Look at this:\nline one\nline two");
  });
});

describe("text Claude Code adds", () => {
  const wrappers = [
    "cross-session-message",
    "teammate-message",
    "channel",
    "webhook-payload",
    "system_reminder",
    "agent-message",
  ];

  it.each(wrappers)("strips a <%s> block and keeps the person's words beside it", (name) => {
    expect(kept(`<${name} from="x">Injected words.</${name}>\nWhat changed?`)).toBe(
      "What changed?",
    );
  });

  it.each(wrappers)("skips a prompt that is only a <%s> block", (name) => {
    expect(clean(`<${name}>\nInjected words.\n</${name}>`).kind).toBe("empty");
  });

  it("strips the idle wake, which has no close", () => {
    expect(clean("<skill-watcher-idle-wake>").kind).toBe("empty");
  });

  it("skips a sentinel prompt such as <<autonomous-loop>>", () => {
    expect(clean("<<autonomous-loop>>").kind).toBe("injected");
    expect(clean("<<autonomous-loop-dynamic>>\nResume the loop.").kind).toBe("injected");
    expect(clean("  <<some-future-sentinel>> go").kind).toBe("injected");
  });

  it("skips a prompt that starts with a wrapper it doesn't know, rather than keep it", () => {
    expect(clean("<some-new-wrapper>Made by Claude Code.</some-new-wrapper>").kind).toBe(
      "injected",
    );
    expect(clean("<some-new-wrapper kind='x'>Words\nThen more.").kind).toBe("injected");
    expect(
      clean("<system-reminder>a</system-reminder>\n<some-new-wrapper>b</some-new-wrapper>").kind,
    ).toBe("injected");
  });

  it("reads a tag name of up to 64 characters, and takes a longer one for the person's words", () => {
    expect(clean(`<${"a".repeat(64)}>Made by Claude Code.`).kind).toBe("injected");
    const typed = `<${"a".repeat(65)}>Typed by the person.`;
    expect(kept(typed)).toBe(typed);
  });

  it("keeps a prompt that starts with a tag a person types", () => {
    expect(kept('<div class="card">Why is this not centered?</div>')).toContain("centered");
    expect(kept("<!DOCTYPE html> is missing from my page")).toContain("missing");
  });

  it("keeps a tag in the middle of the person's words", () => {
    expect(kept("Why does <Suspense> flash here?")).toBe("Why does <Suspense> flash here?");
  });

  it("strips persisted output from a reply, and never skips a reply for a tag", () => {
    const reply = "The build passed.\n<persisted-output>\nFull log saved.\n</persisted-output>";
    expect(clean(reply, "assistant")).toEqual({
      kind: "keep",
      text: "The build passed.",
      truncated: false,
    });
    expect(clean("<Suspense> wraps the list now.", "assistant").kind).toBe("keep");
  });
});

describe("nesting", () => {
  it("strips a reminder nested in a reminder, tail and all", () => {
    const text = [
      "<system-reminder>outer",
      "<system-reminder>inner</system-reminder>",
      "outer tail that must not leak",
      "</system-reminder>",
      "The person's question?",
    ].join("\n");
    expect(kept(text)).toBe("The person's question?");
  });

  it("strips other blocks inside a block with it", () => {
    const text =
      "<cross-session-message><system-reminder>x</system-reminder>tail</cross-session-message>Hi there";
    expect(kept(text)).toBe("Hi there");
  });

  it("cuts to the end when a nested block leaves the outer one open", () => {
    expect(
      clean("Keep this.\n<system-reminder>a<system-reminder>b</system-reminder>leaked?"),
    ).toEqual({ kind: "keep", text: "Keep this.", truncated: false });
  });

  it("drops a stray close tag", () => {
    expect(kept("</system-reminder>Words.")).toBe("Words.");
  });
});

describe("slash commands", () => {
  it("never takes a command wrapper inside a reminder for the person's command", () => {
    const text = [
      "<system-reminder><command-name>/deploy</command-name>",
      "<command-args>prod</command-args></system-reminder>",
      "What does this function do?",
    ].join("\n");
    expect(kept(text)).toBe("What does this function do?");
  });

  it("cleans a command's arguments", () => {
    const text =
      "<command-name>/review</command-name><command-args>412 <system-reminder>hidden</system-reminder>\n now</command-args>";
    expect(stripInjected(text)).toBe("/review 412 now");
  });

  it("skips a wrapper whose command name is not a name", () => {
    expect(
      clean("<command-name>not a <b>name</b></command-name><command-args>x</command-args>").kind,
    ).toBe("injected");
  });

  it("keeps a typed command as typed", () => {
    expect(kept("/review 412")).toBe("/review 412");
  });

  it("rebuilds the typed line from Claude Code's command wrapper and drops the expansion", () => {
    const text = [
      "<command-message>review is running…</command-message>",
      "<command-name>/review</command-name>",
      "<command-args>412</command-args>",
      "Review pull request 412. Check the diff for bugs. (expanded skill text)",
    ].join("\n");
    expect(stripInjected(text)).toBe("/review 412");
  });

  it("keeps a command with no arguments", () => {
    expect(stripInjected("<command-name>/clear</command-name><command-args></command-args>")).toBe(
      "/clear",
    );
  });
});

describe("secrets", () => {
  it("masks a token in an ordinary prompt", () => {
    const text = kept(`Use ${GITHUB_TOKEN} to call the API and tell me why it 401s.`);
    expect(text).toContain(SECRET_MARK);
    expect(text).not.toContain(GITHUB_TOKEN);
  });

  it("masks a private key block", () => {
    const question = [
      "This key fails to load when the deploy script starts the worker on the staging box.",
      "It worked last week, before we rotated the keys and moved the service to the new host.",
      "The error says the format is wrong. What is wrong with it, and how should I check?",
    ].join("\n");
    const text = kept(`${question}\n${PEM}\n${question}`);
    expect(text).not.toContain("MIIEow");
  });

  it("drops a turn that is mostly secret", () => {
    const env = Array.from(
      { length: 8 },
      (_, i) => `API_${i}_SECRET=${j("sk_", "live_", "Zx9", "Ab3dE6gH9jK2mN5pQ8sT1")}`,
    ).join("\n");
    expect(clean(env).kind).toBe("secret");
  });

  it("never returns a secret that sat inside a stripped block's neighbour", () => {
    const text = `<system-reminder>x</system-reminder>${GITHUB_TOKEN} broke the deploy`;
    expect(kept(text)).not.toContain(GITHUB_TOKEN);
  });
});

describe("image placeholders", () => {
  // Claude Code writes "[Image #N]" in the prompt where an image was pasted. The image itself
  // never reaches a hook, so the placeholder carries nothing.
  it("skips a prompt that is only a placeholder", () => {
    expect(clean("[Image #11]").kind).toBe("empty");
    expect(clean("  [Image #4]\n").kind).toBe("empty");
  });

  it("skips a prompt of several placeholders", () => {
    expect(clean("[Image #10] [Image #11]\n[Image #12]").kind).toBe("empty");
  });

  it("keeps the person's words around a placeholder, without it", () => {
    expect(kept("[Image #1] here are some more memories")).toBe("here are some more memories");
    expect(kept("Compare [Image #2] with [Image #3] please")).toBe("Compare with please");
    expect(kept("What does this logo say? [Image #7]")).toBe("What does this logo say?");
  });

  it("keeps words a placeholder sat between apart", () => {
    expect(kept("see[Image #1]here")).toBe("see here");
    expect(kept("see[Image #1] here")).toBe("see here");
    expect(kept("see [Image #1]here")).toBe("see here");
    expect(kept("see[Image #1][Image #2]here")).toBe("see here");
    expect(kept("see[Image #1]\nhere")).toBe("see\nhere");
  });

  it("keeps a bracketed phrase that is not a placeholder", () => {
    expect(kept("[Image] of the logo")).toBe("[Image] of the logo");
    expect(kept("[Image #] of the logo")).toBe("[Image #] of the logo");
    expect(kept("[image #3] of the logo")).toBe("[image #3] of the logo");
    expect(kept("[Image #3a] of the logo")).toBe("[Image #3a] of the logo");
    expect(kept("[Image #1234567890] of the logo")).toBe("[Image #1234567890] of the logo");
  });

  it("leaves a reply as it is", () => {
    expect(clean("In [Image #1] the logo is blue.", "assistant")).toEqual({
      kind: "keep",
      text: "In [Image #1] the logo is blue.",
      truncated: false,
    });
  });
});

describe("empty and long turns", () => {
  it("skips a text that is empty after cleaning", () => {
    expect(clean("   \n").kind).toBe("empty");
    expect(clean("<system-reminder>only this</system-reminder>").kind).toBe("empty");
    expect(clean("…").kind).toBe("empty");
  });

  it("keeps a turn in any script", () => {
    expect(kept("ビルドが失敗する理由は？")).toBe("ビルドが失敗する理由は？");
  });

  it("cuts a long text at the last paragraph break before the limit", () => {
    const paragraph = `${"word ".repeat(1_000).trim()}\n\n`;
    const text = paragraph.repeat(10);
    const cut = truncate(text);
    expect(cut.truncated).toBe(true);
    expect(Array.from(cut.text).length).toBeLessThanOrEqual(MAX_TURN_TEXT);
    expect(cut.text.endsWith("word")).toBe(true);
  });

  it("counts characters as code points, as the server does", () => {
    const text = "😀".repeat(MAX_TURN_TEXT);
    expect(truncate(text).truncated).toBe(false);
    const cut = truncate(`${text}😀`);
    expect(Array.from(cut.text).length).toBe(MAX_TURN_TEXT);
  });

  it("marks a cut turn as truncated", () => {
    const cleaned = clean("a".repeat(MAX_TURN_TEXT + 10));
    expect(cleaned.kind === "keep" && cleaned.truncated).toBe(true);
  });
});

describe("time", () => {
  // Inputs built to defeat a stripper, each made of copies of one piece, with the count for the
  // shorter input. Each runs through the stripper that would meet it.
  const hostile: Record<string, { n: number; run: (n: number) => () => unknown }> = {
    "opening tags with no close": {
      n: 10_000,
      run: (n) => () => stripInjected("<system-reminder>".repeat(n)),
    },
    "names cut short, with no >": {
      n: 6_000,
      run: (n) => () => stripInjected("<system-remind ".repeat(n)),
    },
    "command tags with no close": {
      n: 6_000,
      run: (n) => () => stripInjected("<command-name>".repeat(n)),
    },
    "closed blocks inside an unclosed one": {
      n: 5_000,
      run: (n) => () =>
        stripInjected(`<system-reminder>${"<system-reminder>x</system-reminder>".repeat(n)}`),
    },
    "a run of < before the text": {
      n: 100_000,
      run: (n) => () => stripInjected(`${"<".repeat(n)}${"a".repeat(n)}`),
    },
    "short tags with no >, whole turn": {
      n: 12_000,
      run: (n) => () => clean("<abc ".repeat(n)),
    },
    "image placeholders cut short, whole turn": {
      n: 6_000,
      run: (n) => () => clean("[Image #1 ".repeat(n)),
    },
    "image placeholders, whole turn": {
      n: 4_500,
      run: (n) => () => clean("[Image #1]   ".repeat(n)),
    },
    "a run of spaces before a placeholder that never closes, whole turn": {
      n: 60_000,
      run: (n) => () => clean(`x${" ".repeat(n)}[Image #1 x`),
    },
    // The secret makes each part's place be found by masking it alone.
    "pasted parts and a secret, whole turn": {
      n: 500,
      run: (n) => {
        const part = '<pasted_content id="1">\na\n</pasted_content id="1">\nb\n';
        const text = `${GITHUB_TOKEN}\n${part.repeat(n)}`;
        return () => clean(text);
      },
    },
    "a recalled line of sources cut short": {
      n: 6_000,
      run: (n) => {
        const line = `- [Image #1]${" [from team: ".repeat(n)}`;
        return () => pick([line], []);
      },
    },
    "a recalled line whose source never closes": {
      n: 4_000,
      run: (n) => {
        const line = `- [Image #1] [from personal: ${`${"a".repeat(32)}, `.repeat(n)}`;
        return () => pick([line], []);
      },
    },
    "a recalled line of whole sources, then words": {
      n: 6_000,
      run: (n) => {
        const line = `- [Image #1]${` [from ${"a".repeat(32)}]`.repeat(n)} x`;
        return () => pick([line], []);
      },
    },
    "a recalled line of dates": {
      n: 2_000,
      run: (n) => {
        const line = `- [Image #1]${" (2026-12-19T06:46:00.000Z)".repeat(n)}`;
        return () => pick([line], []);
      },
    },
    "a brief line of due dates": {
      n: 3_000,
      run: (n) => {
        const line = `- ${"(due 2026-12-20, overdue) ".repeat(n)}[Image #1]`;
        return () => pick([line], [], MAX_INJECTED_CHARS, undefined, "brief");
      },
    },
  };

  // Milliseconds of CPU per call, not of the clock: on a crowded runner the clock also counts the
  // time spent waiting for a CPU, and the longer input waits more. The inputs are made before the
  // clock starts, so only the stripping counts. A call shorter than the CPU clock can measure is
  // repeated until the calls together fill WINDOW_MS, so a short input's time is measured, not
  // rounded up to the clock's grain.
  const WINDOW_MS = 20;
  const cpu = (strip: () => unknown): number => {
    const started = process.cpuUsage();
    let [calls, spentMs] = [0, 0];
    do {
      strip();
      calls += 1;
      const { user, system } = process.cpuUsage(started);
      spentMs = (user + system) / 1000;
    } while (spentMs < WINDOW_MS);
    return spentMs / calls;
  };

  /** How many times the CPU time grows when the input grows sixteen times. */
  const growth = (run: (n: number) => () => unknown, n: number): number => {
    const [short, long] = [run(n), run(16 * n)];
    let [shortMs, longMs] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
    // Taking turns gives both lengths the same neighbours. The least of three drops a run
    // that a collection or a busy neighbour slowed.
    for (let turn = 0; turn < 3; turn++) {
      shortMs = Math.min(shortMs, cpu(short));
      longMs = Math.min(longMs, cpu(long));
    }
    return longMs / shortMs;
  };

  // Sixteen times the input: sixteen times the time if linear, 256 if quadratic. Measured 20
  // times alone and 20 beside four more copies of this file and four busy CPUs, the code as it is
  // gave 12.2 to 17.1 and the quadratic stripper below gave 219 to 247 (207 to 217 at the size
  // it now runs at, measured 20 times alone). The bound sits between,
  // four times linear and a quarter of quadratic, and the CPU clock, unlike the wall clock, does
  // not count time spent waiting for a CPU.
  const BOUND = 64;

  for (const [shape, { n, run }] of Object.entries(hostile)) {
    it(`strips in time that grows with the input, not its square: ${shape}`, () => {
      expect(growth(run, n)).toBeLessThan(BOUND);
    });
  }

  // The mistake the shared search in clean.ts's TagReader avoids: looking for each tag's > from
  // the tag itself. Text full of tags with no > then costs the square of its length.
  const quadratic = (text: string): number => {
    let found = 0;
    for (let at = text.indexOf("<"); at !== -1; at = text.indexOf("<", at + 1)) {
      if (text.indexOf(">", at) !== -1) found += 1;
    }
    return found;
  };

  it("fails a stripper that takes the square of the input's length", () => {
    const run = (n: number) => {
      const text = "<system-remind ".repeat(n);
      return () => quadratic(text);
    };
    // At 1,000 its long input costs about 35 ms a call, as a shape's does; at 2,000 it cost 140
    // ms, and the case timed out on a crowded machine. A smaller input brings quadratic nearer
    // linear, so it passing here is no weaker a test of the measure.
    expect(growth(run, 1_000)).toBeGreaterThan(BOUND);
  });
});

describe("secrets that are known by the line they stand on", () => {
  // Enough beside a long key for the turn to be sent.
  const WORDS = "why is it refused? ".repeat(24).trim();
  const command = (args: string) =>
    `<command-message>x</command-message>\n<command-name>/x</command-name>\n<command-args>${args}</command-args>`;
  const PASSWORD = "hunter2-horse9";

  it.each([
    ["a YAML value under its key", `db_password: |\n  ${PASSWORD}`, "db_password: | [secret]"],
    [
      "one under a key inside another",
      `db:\n  password: |\n    ${PASSWORD}`,
      "db: password: | [secret]",
    ],
    ["one after a blank line", `db_password: |\n\n  ${PASSWORD}\nok`, "db_password: | [secret] ok"],
    [
      "a value with symbols under a key inside another",
      "db:\n  password: p@ss!w0rd9\n  user: bob",
      "db: password: [secret] user: bob",
    ],
    ["an export on its own line", "a\nexport api_key=justletters", "a export api_key=[secret]"],
  ])("are masked in a slash command before it is put on one line: %s", (_, args, line) => {
    expect(kept(command(args))).toBe(`/x ${line}`);
  });

  it.each([
    [
      "a value on the next line",
      `use db_password =\n  ${PASSWORD} now`,
      "use db_password = [secret] now",
    ],
    [
      "quotes over two lines",
      `DB_PASSWORD="one1${PASSWORD}\ntwo2${PASSWORD}"`,
      'DB_PASSWORD="[secret]"',
    ],
    ["a no-break space before the value", `password:\u00a0${PASSWORD}`, "password: [secret]"],
    [
      "a bearer's token with a tail, wrapped",
      j(
        'curl -H "Authorization: Bearer\n  glpat',
        "-",
        'fakefakefakefakefake.01.0f1e2d3c4" https://h.test',
      ),
      'curl -H "Authorization: Bearer [secret]" https://h.test',
    ],
    [
      "basic credentials with a + and a /, wrapped",
      j(
        'curl -H "Authorization: Basic\n  ',
        "aB3dE5fG7hJ9kL1mN3pQ5rS7tU",
        '+fake/Tail99=" https://h.test',
      ),
      'curl -H "Authorization: Basic [secret]" https://h.test',
    ],
    [
      "a scheme alone, then its token",
      j("AUTHORIZATION=Bearer\n", "aB3dE5fG7hJ9kL1mN3pQ5rS7tU", ".fakeTail99"),
      "AUTHORIZATION=[secret] [secret]",
    ],
    [
      "a private key that starts in a block value and isn't indented with it",
      `password: |\n  API_KEY=${PEM}\n${WORDS}`,
      `password: | [secret] ${WORDS}`,
    ],
    [
      "a private key after its name",
      `PRIVATE_KEY=${PEM}\n${WORDS}`,
      `PRIVATE_KEY=[secret] ${WORDS}`,
    ],
    [
      "a shell default of several words",
      j("DB_PASSWORD=$", "{DB_PASSWORD:-correct horse9 battery}"),
      j("DB_PASSWORD=$", "{DB_PASSWORD:-[secret]}"),
    ],
    ["a value with symbols on the next line", "password:\n  p@ss!w0rd9", "password: [secret]"],
    [
      "a plain value under a long name",
      "auth0ManagementClientSecret:\n  correct-horse-battery",
      "[secret]: [secret]",
    ],
    [
      "a value that is known only at the start of a line",
      `password: ${PASSWORD}:`,
      "password: [secret]",
    ],
  ])("are masked in a slash command however they are split: %s", (_, args, line) => {
    expect(kept(command(args))).toBe(`/x ${line}`);
  });

  it("drop a command whose lines are mostly a secret only once they are joined", () => {
    const long = `${PASSWORD} `.repeat(20).trim();
    expect(clean(command(`DB_PASSWORD="${long}\n${long}"`)).kind).toBe("secret");
  });

  it("leave one space after a command's name when an image stood there", () => {
    expect(kept(command("[Image #1]\nhello there"))).toBe("/x hello there");
  });

  it("are masked when they were pasted after their name", () => {
    const paste = `\n<pasted_content id="a1b2">\n${PASSWORD}\n</pasted_content id="a1b2">\n`;
    expect(kept(`my password: ${paste}does it work?`)).toBe(
      "my password: \n[secret]\ndoes it work?",
    );
  });

  it("are masked under a key that a person typed after other words", () => {
    expect(kept(`here it is, db_password: |\n\n  ${PASSWORD}\nthanks`)).toBe(
      "here it is, db_password: |\n  [secret]\nthanks",
    );
  });

  it("still drop a command that is mostly a secret", () => {
    const lines = Array.from({ length: 12 }, (_, i) => `KEY_${i}_TOKEN=${PASSWORD}${i}${PASSWORD}`);
    expect(clean(command(lines.join("\n"))).kind).toBe("secret");
  });
});
