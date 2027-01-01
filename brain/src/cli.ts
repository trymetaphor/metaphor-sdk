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
import {
  createClient as createSdkClient,
  DEFAULT_BASE_URL,
  MetaphorApiError,
} from "@metaphorlabs/sdk";
import { type ExportReport, exportBrain } from "./exporter.ts";
import { FilesError } from "./folder.ts";
import { type BrainClient, type ImportReport, importBrain, UnreadError } from "./importer.ts";
import { printable } from "./printable.ts";

const USAGE = `Usage: metaphor-brain import <folder> [options]
       metaphor-brain export <export.jsonl> <folder> [--partial]

Writes the folder's markdown to your Metaphor space, one memory per file. A changed file
replaces its memories, and a deleted file's are forgotten. Each space an import writes to
keeps its own record.

Set METAPHOR_API_KEY to your API key first.

Options:
  --file <path>       Also import this file, by its path inside the folder. Repeatable.
  --source <name>     The source the memories are written under. Defaults to brain.
  --project           Write to your project's shared space, team, which every member of
                      the project reads, with a key held to that space. Shared
                      spaces come later.
  --space <id>        The space to write to. Defaults to personal.
  --user <id>         The user to act for, for a key of your own server. Those
                      keys come later.
  --base-url <url>    The API's address. Defaults to ${DEFAULT_BASE_URL}.
  --dry-run           Say what an import would do, and send none of your files.
  -h, --help          Show this.

Export writes a project's or your account's export, downloaded from the console, as a
folder of markdown, and commits it to git. Each file an import wrote goes back to its path;
every other memory goes in memories/<source>/<month>.md. The folder must be new, empty, or
one an earlier export wrote. Each export replaces what the last one wrote, and stops first
if a file there is neither committed nor in the export.

  --partial           Write an export that holds part of the project. Files it lacks
                      leave the folder.`;

/** The name the API gives the shared space of the project an API key is held to. */
const SHARED_SPACE = "team";

/**
 * What --project says when the API answers that the key reaches no shared space. It answers a
 * space the key may not reach as one that does not exist.
 */
const NO_SHARED_SPACE =
  "Your key reaches no project's shared space. Shared spaces come later. " +
  "Import without --project to write to your personal space.";

/** A source name the API takes, but for those in KEPT_SOURCES. */
const SOURCE = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** The names the API refuses, as it keeps them for automatic capture and for imports. */
const KEPT_SOURCES = ["capture", "metaphor-import-file", "metaphor-import-list"];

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
  project: { type: "boolean" },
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
      `${plural(report.written, "file", "files")} written, ${report.replaced.toLocaleString("en")} of them replaced, ${report.unchanged.toLocaleString("en")} unchanged, ${plural(report.forgotten, "memory", "memories")} forgotten.`,
    );
    if (report.waiting > 0) {
      lines.push(
        `${plural(report.waiting, "file is", "files are")} not written yet. The next import checks again.`,
      );
    }
  }
  if (report.beside > 0) {
    const one = report.beside === 1;
    lines.push(
      `The space already has other words for ${one ? "1 of those files" : `${report.beside.toLocaleString("en")} of those files`}, from another folder or from before this record. They stay. To keep folders apart, import each with a --source of its own.`,
    );
  }
  if (report.unchecked > 0) {
    lines.push(
      `Couldn't check what is already there for ${plural(report.unchecked, "new file", "new files")}. An import checks first, and stops if it can't.`,
    );
  }
  if (report.refused.length > 0) {
    lines.push(`${plural(report.refused.length, "file", "files")} left out:`);
    for (const { path, reason } of report.refused) lines.push(`  ${printable(path)}: ${reason}`);
  }
  if (report.held.length > 0) {
    lines.push(
      `${plural(report.held.length, "file waits", "files wait")} longer than an import waits. The next import sends ${report.held.length === 1 ? "it" : "them"} again:`,
    );
    for (const { path, until } of report.held) {
      lines.push(`  ${printable(path)}: ${until === null ? "no time given" : `until ${until}`}`);
    }
  }
  if (report.stopped) {
    lines.push(
      `${report.stopped} ${plural(report.forgetsLeft, "memory waits", "memories wait")} to be forgotten.`,
    );
  }
  return lines;
}

/** Runs the command, and answers the exit code: 0 done, 1 failed, 2 used wrongly, 3 not all checked. */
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
  if (!SOURCE.test(source) || KEPT_SOURCES.includes(source)) {
    deps.stderr(
      `--source must be 1 to 32 lowercase letters, digits and hyphens, starting with a letter or digit, and not ${KEPT_SOURCES.join(", ")}.`,
    );
    return 2;
  }
  if (values.project && values.space !== undefined) {
    deps.stderr("Give --project or --space, not both.");
    return 2;
  }
  // A member's key writes in the project's shared space for its own member alone.
  if (values.project && values.user !== undefined) {
    deps.stderr("--project writes as the key's own member, so it takes no --user.");
    return 2;
  }
  const apiKey = deps.env.METAPHOR_API_KEY;
  if (!apiKey) {
    deps.stderr("Set METAPHOR_API_KEY to your Metaphor API key.");
    return 2;
  }

  const settings: ClientSettings = { apiKey };
  if (values["base-url"] !== undefined) settings.baseUrl = values["base-url"];
  if (values.project) settings.space = SHARED_SPACE;
  else if (values.space !== undefined) settings.space = values.space;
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
    return report.unchecked > 0 ? 3 : 0;
  } catch (error) {
    const cause = error instanceof UnreadError ? error.cause : error;
    if (
      values.project &&
      cause instanceof MetaphorApiError &&
      cause.status === 404 &&
      cause.code === "not-found"
    ) {
      deps.stderr(NO_SHARED_SPACE);
      return 1;
    }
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
  const importOnly = ["file", "source", "project", "space", "user", "base-url", "dry-run"] as const;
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
    if (error instanceof FilesError) {
      for (const line of error.lines) deps.stderr(printable(line));
      return 1;
    }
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
