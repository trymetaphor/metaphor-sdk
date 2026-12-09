// Runs that stop part way, files that come back, and a record that was moved away: whatever
// happened before, a later run leaves exactly one memory per current part of each file.

import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MetaphorApiError } from "@metaphorlabs/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { importBrain } from "../src/importer.ts";
import { memoriesOf } from "../src/memories.ts";
import { FakeClient } from "./fake-client.ts";

const refusal = (status: number, code: string) =>
  new MetaphorApiError(status, code, code, {
    retryAfter: null,
    freesAt: null,
    limit: null,
    forget: null,
  });

/** A fake that fails its nth call, counting remembers, reads and forgets alike. */
class Failing extends FakeClient {
  count = 0;
  failAt = -1;
  kind: "throw" | "500" = "throw";

  constructor() {
    super();
    const wait = this.memories.waitUntilWritten;
    this.memories = {
      waitUntilWritten: async (id: string) => {
        this.tick();
        return wait(id);
      },
    };
  }

  private tick() {
    if (this.count++ !== this.failAt) return;
    if (this.kind === "500") throw refusal(500, "internal");
    throw new Error("The connection dropped.");
  }

  override async remember(input: Parameters<FakeClient["remember"]>[0]) {
    this.tick();
    return super.remember(input);
  }

  override async forget(input: Parameters<FakeClient["forget"]>[0]) {
    this.tick();
    return super.forget(input);
  }
}

type Step = Record<string, string | null>;

const big = (tag: string, parts: number) =>
  Array.from({ length: parts }, (_, n) => `# ${tag} ${n}\n\n${"x".repeat(20_000)}\n`).join("");

const SCENARIOS: Array<{ name: string; steps: Step[] }> = [
  {
    name: "changed, deleted, grown, shrunk and added",
    steps: [
      { "a.md": "A1\n", "b.md": "B\n", "c.md": "C1\n", "d.md": big("D", 3) },
      { "a.md": "A2\n", "b.md": null, "c.md": big("C", 3), "d.md": "D small\n", "e.md": "E\n" },
    ],
  },
  {
    name: "changed back",
    steps: [{ "a.md": "A\n", "z.md": "Z\n" }, { "a.md": "B\n" }, { "a.md": "A\n" }],
  },
  {
    name: "deleted, then added again",
    steps: [{ "a.md": "A\n", "z.md": "Z\n" }, { "a.md": null }, { "a.md": "A\n" }],
  },
  {
    name: "emptied",
    steps: [{ "a.md": "A\n", "z.md": "Z\n" }, { "a.md": "  \n" }],
  },
];

let root: string;
let client: FakeClient;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "brain-recovery-"));
  client = new FakeClient();
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function apply(folder: string, step: Step, current: Record<string, string>) {
  for (const [path, text] of Object.entries(step)) {
    if (text === null) {
      rmSync(join(folder, path), { force: true });
      delete current[path];
    } else {
      mkdirSync(join(folder, path, ".."), { recursive: true });
      writeFileSync(join(folder, path), text);
      current[path] = text;
    }
  }
}

const wanted = (files: Record<string, string>) =>
  Object.entries(files)
    .flatMap(([path, text]) => memoriesOf({ path, text, authors: [] }))
    .sort();

const live = (fake: FakeClient) =>
  fake
    .live()
    .map((kept) => kept.content)
    .sort();

const run = () => importBrain({ root, client, target: "t" });

function put(path: string, text: string) {
  writeFileSync(join(root, path), text);
}

describe("a run that stops part way", () => {
  it("is put right by the next run, wherever it stopped", async () => {
    const failures: string[] = [];
    for (const scenario of SCENARIOS) {
      for (const kind of ["throw", "500"] as const) {
        // The last step fails at call n; the steps before it run whole.
        for (let failAt = 0; ; failAt++) {
          const folder = mkdtempSync(join(tmpdir(), "brain-stop-"));
          const fake = new Failing();
          fake.kind = kind;
          const current: Record<string, string> = {};
          let failed = false;
          for (const [n, step] of scenario.steps.entries()) {
            apply(folder, step, current);
            if (n === scenario.steps.length - 1) {
              fake.count = 0;
              fake.failAt = failAt;
            }
            await importBrain({ root: folder, client: fake, target: "t" }).catch(() => {
              failed = true;
            });
            fake.failAt = -1;
          }
          await importBrain({ root: folder, client: fake, target: "t" });
          await importBrain({ root: folder, client: fake, target: "t" });
          if (JSON.stringify(live(fake)) !== JSON.stringify(wanted(current))) {
            failures.push(`${scenario.name}, ${kind} at call ${failAt}`);
          }
          rmSync(folder, { recursive: true, force: true });
          if (!failed) break;
        }
      }
    }
    expect(failures).toEqual([]);
  }, 120_000);

  it("writes a file that changed back while its change was unproven", async () => {
    for (const code of ["not-ready", "not-saved"]) {
      const fake = new FakeClient();
      const folder = mkdtempSync(join(tmpdir(), "brain-unproven-"));
      const runIn = () => importBrain({ root: folder, client: fake, target: "t" });
      writeFileSync(join(folder, "a.md"), "A\n");
      await runIn();
      writeFileSync(join(folder, "a.md"), "B\n");
      const wait = fake.memories.waitUntilWritten;
      fake.memories = {
        waitUntilWritten: async () => {
          throw refusal(code === "not-ready" ? 408 : 404, code);
        },
      };
      await runIn();
      fake.memories = { waitUntilWritten: wait };
      writeFileSync(join(folder, "a.md"), "A\n");
      await runIn();
      writeFileSync(join(folder, "a.md"), "C\n");
      await runIn();
      await runIn();
      expect(live(fake)).toEqual(["File: a.md\n\nC\n"]);
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe("a file that comes back", () => {
  it("forgets an emptied file's memory", async () => {
    put("a.md", "Alpha.\n");
    put("b.md", "Beta.\n");
    await run();
    put("a.md", "   \n");
    await run();
    expect(live(client)).toEqual(["File: b.md\n\nBeta.\n"]);
  });

  it("writes a file deleted and added again with the same text", async () => {
    put("a.md", "Alpha.\n");
    put("b.md", "Beta.\n");
    await run();
    unlinkSync(join(root, "a.md"));
    await run();
    put("a.md", "Alpha.\n");
    const report = await run();
    expect(report.refused).toEqual([]);
    expect(live(client)).toEqual(["File: a.md\n\nAlpha.\n", "File: b.md\n\nBeta.\n"]);
  });

  it("never lets a forget left from its deletion take it", async () => {
    put("a.md", "Alpha.\n");
    put("b.md", "Beta.\n");
    await run();
    unlinkSync(join(root, "a.md"));
    client.forgetsLeft = 0;
    await run();
    put("a.md", "Alpha.\n");
    client.forgetsLeft = Number.POSITIVE_INFINITY;
    await run();
    await run();
    expect(live(client)).toEqual(["File: a.md\n\nAlpha.\n", "File: b.md\n\nBeta.\n"]);
  });

  it("keeps each file once when the record was moved away after it changed back", async () => {
    put("a.md", "Alpha.\n");
    await run();
    put("a.md", "Beta.\n");
    await run();
    put("a.md", "Alpha.\n");
    await run();
    rmSync(join(root, ".metaphor", "brain.json"));
    expect((await run()).refused).toEqual([]);
    unlinkSync(join(root, "a.md"));
    put("z.md", "Other.\n");
    await run();
    expect(live(client)).toEqual(["File: z.md\n\nOther.\n"]);
  });

  it("keeps two files with the same text apart", async () => {
    put("a.md", "Same\n");
    put("b.md", "Same\n");
    await run();
    put("a.md", "Other\n");
    await run();
    expect(live(client)).toEqual(["File: a.md\n\nOther\n", "File: b.md\n\nSame\n"]);
  });
});
