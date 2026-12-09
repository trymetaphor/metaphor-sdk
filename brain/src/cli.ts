#!/usr/bin/env node
// metaphor-brain: imports a folder of markdown into a Metaphor space.
//
// The API key is read from METAPHOR_API_KEY alone. A key on the command line would stay in the
// shell's history and show to anyone who lists the machine's processes.

import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createClient as createSdkClient, DEFAULT_BASE_URL } from "@metaphorlabs/sdk";
import { type BrainClient, type ImportReport, importBrain } from "./importer.ts";

const USAGE = `Usage: metaphor-brain import <folder> [options]

Writes the folder's markdown to your Metaphor space, one memory per file, and forgets
the memories of files changed or deleted since the last import.

Set METAPHOR_API_KEY to your API key first.

Options:
  --file <path>       Also import this file, by its path inside the folder. Repeatable.
  --source <name>     The source the memories are written under. Defaults to brain.
  --space <id>        The space to write to. Defaults to personal.
  --user <id>         The user to act for, for a key of your own server.
  --base-url <url>    The API's address. Defaults to ${DEFAULT_BASE_URL}.
  --dry-run           Say what an import would do, and send nothing.
  -h, --help          Show this.`;

/** A source name the API takes, but not `capture`, which is kept for automatic capture. */
const SOURCE = /^[a-z0-9][a-z0-9-]{0,31}$/;

export interface ClientSettings {
  apiKey: string;
  baseUrl?: string;
  space?: string;
  user?: string;
  source?: string;
}

export interface CliDeps {
  env: Record<string, string | undefined>;
  stdout: (line: string) => void;
  stderr: (line: string) => void;
  createClient: (settings: ClientSettings) => BrainClient;
}

class UsageError extends Error {}

/** Text from the folder or the API, made safe to print: no control or format characters. */
const printable = (text: string) =>
  text.replace(
    /[\p{Cc}\p{Cf}\u2028\u2029]/gu,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );

const plural = (count: number, one: string, many: string) =>
  `${count.toLocaleString("en")} ${count === 1 ? one : many}`;

function parse(argv: readonly string[]) {
  for (const arg of argv) {
    if (/^--(api-)?key(=|$)/.test(arg)) {
      throw new UsageError(
        "Give the API key in METAPHOR_API_KEY, never on the command line, where the shell's history keeps it.",
      );
    }
  }
  let parsed: ReturnType<typeof parseArgs<{ allowPositionals: true; options: typeof OPTIONS }>>;
  try {
    parsed = parseArgs({ args: [...argv], options: OPTIONS, allowPositionals: true, strict: true });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  return parsed;
}

const OPTIONS = {
  file: { type: "string", multiple: true },
  source: { type: "string" },
  space: { type: "string" },
  user: { type: "string" },
  "base-url": { type: "string" },
  "dry-run": { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

function reportLines(report: ImportReport, dryRun: boolean): string[] {
  const lines: string[] = [];
  if (dryRun) {
    lines.push(
      `${plural(report.written, "file", "files")} to write, ${report.unchanged.toLocaleString("en")} unchanged, ${plural(report.forgotten, "memory", "memories")} to forget.`,
    );
  } else {
    lines.push(
      `${plural(report.written, "file", "files")} written, ${report.unchanged.toLocaleString("en")} unchanged, ${plural(report.forgotten, "memory", "memories")} forgotten.`,
    );
    if (report.waiting > 0) {
      lines.push(
        `${plural(report.waiting, "file is", "files are")} not written yet. The next import checks again.`,
      );
    }
  }
  if (report.refused.length > 0) {
    lines.push(`${plural(report.refused.length, "file", "files")} left out:`);
    for (const { path, reason } of report.refused) lines.push(`  ${printable(path)}: ${reason}`);
  }
  if (report.stopped) {
    lines.push(
      `${report.stopped} ${plural(report.forgetsLeft, "memory waits", "memories wait")} to be forgotten.`,
    );
  }
  return lines;
}

/** Runs the command, and answers the exit code: 0 done, 1 failed, 2 used wrongly. */
export async function main(argv: readonly string[], deps: CliDeps): Promise<number> {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(argv);
  } catch (error) {
    deps.stderr(`${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.help) {
    deps.stdout(USAGE);
    return 0;
  }
  const [command, folder, ...rest] = positionals;
  if (command !== "import" || folder === undefined || rest.length > 0) {
    deps.stderr(USAGE);
    return 2;
  }
  const source = values.source ?? "brain";
  if (!SOURCE.test(source) || source === "capture") {
    deps.stderr(
      "--source must be 1 to 32 lowercase letters, digits and hyphens, starting with a letter or digit, and not capture.",
    );
    return 2;
  }
  const apiKey = deps.env.METAPHOR_API_KEY;
  if (!apiKey) {
    deps.stderr("Set METAPHOR_API_KEY to your Metaphor API key.");
    return 2;
  }

  const settings: ClientSettings = { apiKey };
  if (values["base-url"] !== undefined) settings.baseUrl = values["base-url"];
  if (values.space !== undefined) settings.space = values.space;
  if (values.user !== undefined) settings.user = values.user;
  settings.source = source;
  const dryRun = values["dry-run"] ?? false;

  try {
    const client = deps.createClient(settings);
    // Each place an import writes to keeps its own record. It is named by a hash, since a user's
    // ID may be personal data and the record holds none.
    const target = createHash("sha256")
      .update(
        JSON.stringify([
          settings.baseUrl ?? DEFAULT_BASE_URL,
          settings.space ?? "personal",
          settings.user ?? null,
          source,
        ]),
      )
      .digest("hex");
    const report = await importBrain({
      root: folder,
      client,
      target,
      source,
      ...(values.file === undefined ? {} : { named: values.file }),
      dryRun,
    });
    for (const line of reportLines(report, dryRun)) deps.stdout(line);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    deps.stderr(printable(message.split(apiKey).join("[API key]")));
    return 1;
  }
}

const defaultDeps: CliDeps = {
  env: process.env,
  stdout: (line) => process.stdout.write(`${line}\n`),
  stderr: (line) => process.stderr.write(`${line}\n`),
  createClient: ({ apiKey, baseUrl, space, user }) =>
    createSdkClient({
      apiKey,
      ...(baseUrl === undefined ? {} : { baseUrl }),
      ...(space === undefined ? {} : { space }),
      ...(user === undefined ? {} : { user }),
    }),
};

function isMain(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort(new Error("Stopped. What was sent is kept.")));
  process.exitCode = await main(process.argv.slice(2), defaultDeps);
}
