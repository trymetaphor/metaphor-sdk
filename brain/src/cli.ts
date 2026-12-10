#!/usr/bin/env node
// metaphor-brain: imports a folder of markdown into a Metaphor space, and writes an export of
// one back out as a folder of markdown in git.
//
// The API key is read from METAPHOR_API_KEY alone. Export reads a file and needs none. A key on the command line would stay in the
// shell's history and show to anyone who lists the machine's processes.

import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createClient as createSdkClient, DEFAULT_BASE_URL } from "@metaphorlabs/sdk";
import { type ExportReport, exportBrain } from "./exporter.ts";
import { type BrainClient, type ImportReport, importBrain } from "./importer.ts";

const USAGE = `Usage: metaphor-brain import <folder> [options]
       metaphor-brain export <export.jsonl> <folder> [--partial]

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
  -h, --help          Show this.

Export writes a project's or your account's export, downloaded from the console, as a
folder of markdown, and commits it to git. Each file an import wrote goes back to its path;
every other memory goes in memories/<source>/<month>.md. The folder must be new, empty, or
one an earlier export wrote: each export clears it and writes it again.

  --partial           Write an export that holds part of the project. Files it lacks
                      leave the folder.`;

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
  partial: { type: "boolean" },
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
  if (positionals[0] === "export") return exportCommand(parsed, deps);
  const [command, folder, ...rest] = positionals;
  if (command !== "import" || folder === undefined || rest.length > 0 || values.partial) {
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

function exportLines(report: ExportReport): string[] {
  const lines = [
    `${plural(report.rebuilt, "file", "files")} rebuilt, ${plural(report.logged, "memory", "memories")} in the log.`,
  ];
  for (const { reason, count } of report.refused) {
    lines.push(`  ${plural(count, "memory", "memories")} in the log, not a file: ${reason}.`);
  }
  lines.push(
    report.commit === null
      ? "Nothing changed since the last export."
      : `Committed as ${report.commit}.`,
  );
  return lines;
}

async function exportCommand(parsed: ReturnType<typeof parse>, deps: CliDeps): Promise<number> {
  const { values, positionals } = parsed;
  const [, file, folder, ...rest] = positionals;
  const importOnly = ["file", "source", "space", "user", "base-url", "dry-run"] as const;
  if (file === undefined || folder === undefined || rest.length > 0) {
    deps.stderr(USAGE);
    return 2;
  }
  const wrong = importOnly.find((name) => values[name] !== undefined);
  if (wrong !== undefined) {
    deps.stderr(`--${wrong} is for import. Export reads the file alone.\n\n${USAGE}`);
    return 2;
  }
  try {
    const report = await exportBrain({ file, folder, partial: values.partial ?? false });
    for (const line of exportLines(report)) deps.stdout(line);
    return 0;
  } catch (error) {
    // Messages name paths and line numbers, never what a memory holds.
    deps.stderr(printable(error instanceof Error ? error.message : String(error)));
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
