// What an export's folder holds, worked out from the export file alone: which memories go back
// to the file they came from, and which go in the monthly log of their source.
//
// Everything here comes from the server, so none of it is trusted. A `File:` path is refused
// unless it is a plain path inside the folder, and a memory refused a path is kept in the log
// instead, so an export never drops what the brain holds. Errors name line numbers, never what a
// line holds.

import { baseIdOf, type Header, headerOf, partsOf, pathRefusal } from "./memories.ts";

/** One memory, as an export's `memory` line gives it. */
export interface ExportedMemory {
  /** The line's number in the file, from 1. */
  line: number;
  space: number;
  id: string;
  content: string;
  source: { name: string; id: string } | null;
  /** When it was written, as the API writes a time. */
  at: string;
  /** The ID of the OAuth client that wrote it over MCP, when one did. */
  agent?: string;
}

/** An export file, read. */
export interface ExportFile {
  /** When the export began, from its first line. */
  exportedAt: string;
  memories: ExportedMemory[];
  /** Whether the file holds everything: its last line says so, and it has one. */
  complete: boolean;
  /** Why the file holds less than everything, when the server said. */
  reason: string | null;
}

/** An export file that can't be read. The message names a line, never what it holds. */
export class ExportFileError extends Error {}

/** The folder the log is kept in. A `File:` path may not start with it. */
export const LOG_FOLDER = "memories";

/** Names a path may never hold, in any case: they would change what git does with the folder. */
const RESERVED = /^(\.git.*|\.metaphor)$/i;
/** Names macOS gives files of its own, which an export passes over where it finds them. */
const FROM_MACOS = /^(\.DS_Store|\._.*)$/i;
/** A source name the API takes. Any other goes in a folder no source can be named. */
const SOURCE = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** The longest a file or folder's name may be, in bytes, on the file systems people use. */
const NAME_BYTES_MAX = 255;
/** The longest a path may be, in bytes, before the folder's own path is counted: macOS's. */
export const PATH_BYTES_MAX = 1023;
/** Lines an export writes that hold no memory. One that is waiting is no memory until a yes. */
const SKIPPED = new Set([
  "account",
  "business",
  "request",
  "sign_in_event",
  "sign_in_events_end",
  "space",
  "waiting",
]);

/**
 * A name as macOS's file system compares it, or stricter: in any Unicode form and with case
 * folded fully, so `ſ` is `s` and `ﬀ` is `ff`. Two names with one fold are one file.
 */
export const foldOf = (name: string) =>
  name.normalize("NFKD").toUpperCase().toLowerCase().normalize("NFKC");

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Reads an export file's lines. The first must say what was exported: a project or an
 * account. A file that holds the server's refusal instead, as a download of a 429 does, gets
 * a message saying what to do.
 */
export function readExport(lines: Iterable<string>): ExportFile {
  let number = 0;
  let exportedAt: string | null = null;
  let end: { complete: boolean; reason: string | null } | null = null;
  const memories: ExportedMemory[] = [];
  for (const line of lines) {
    number++;
    const raw = number === 1 && line.startsWith("\ufeff") ? line.slice(1) : line;
    if (raw.trim() === "") continue;
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      throw new ExportFileError(`Line ${number} is not JSON. Is this file an export?`);
    }
    if (!isRecord(value)) throw new ExportFileError(`Line ${number} is not an export line.`);
    if (exportedAt === null) {
      if ("error" in value) throw new ExportFileError(refusalMessage(value));
      if (
        (value.type !== "project" && value.type !== "account") ||
        typeof value.exported_at !== "string"
      ) {
        throw new ExportFileError(
          "The first line doesn't begin an export. Use a project's or your account's export from the console.",
        );
      }
      exportedAt = value.exported_at;
      continue;
    }
    if (end !== null) throw new ExportFileError(`Line ${number} comes after the export's end.`);
    if (value.type === "end") {
      end = {
        complete: value.complete === true,
        reason: typeof value.reason === "string" ? value.reason : null,
      };
      continue;
    }
    if (typeof value.type === "string" && SKIPPED.has(value.type)) continue;
    if (value.type !== "memory") throw new ExportFileError(`Line ${number} is not an export line.`);
    memories.push(memoryOf(value, number));
  }
  if (exportedAt === null) throw new ExportFileError("The file is empty.");
  return {
    exportedAt,
    memories,
    complete: end?.complete ?? false,
    reason: end === null ? "cut-off" : end.reason,
  };
}

function memoryOf(value: Record<string, unknown>, line: number): ExportedMemory {
  const { space, id, content, source, at, agent } = value;
  const sourceOk =
    source === null ||
    (isRecord(source) && typeof source.name === "string" && typeof source.id === "string");
  if (
    typeof space !== "number" ||
    !Number.isSafeInteger(space) ||
    space < 1 ||
    typeof id !== "string" ||
    typeof content !== "string" ||
    typeof at !== "string" ||
    !Number.isFinite(Date.parse(at)) ||
    !sourceOk ||
    (agent !== undefined && typeof agent !== "string")
  ) {
    throw new ExportFileError(`Line ${line} is not a memory as an export writes one.`);
  }
  return {
    line,
    space,
    id,
    content,
    source: source === null ? null : { name: String(source.name), id: String(source.id) },
    at,
    ...(agent === undefined ? {} : { agent }),
  };
}

/** What to tell the person when the file holds a refusal, not an export. */
function refusalMessage(value: Record<string, unknown>): string {
  const error = value.error;
  const code = isRecord(error) && typeof error.code === "string" ? error.code : "";
  if (value.limit === "exports-per-minute") {
    return "This file is Metaphor's refusal, not an export: your business began an export under a minute ago, and it begins one a minute. Download the export again after a minute.";
  }
  if (code === "rate-limited") {
    return "This file is Metaphor's refusal, not an export: too many requests came from your address. Download the export again in a few minutes.";
  }
  if (code === "sign-in-again") {
    return "This file is Metaphor's refusal, not an export: an export needs a sign-in under 24 hours old. Sign in again, then download it.";
  }
  const shown = /^[a-z][a-z-]{0,39}$/.test(code) ? ` (${code})` : "";
  return `This file is Metaphor's refusal${shown}, not an export. Download the export again from the console.`;
}

/**
 * Why a `File:` path can't be written in the export's folder, or null when it can. Only a plain
 * relative path inside the folder is written: no absolute path, no `.` or `..`, no backslash, no
 * name git or the export keeps for itself, and nothing in the log's folder.
 */
export function exportPathRefusal(path: string, room = PATH_BYTES_MAX): string | null {
  const header = pathRefusal(path);
  if (header !== null) return header;
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) return "an absolute path";
  if (path.includes("\\")) return "a path with a backslash";
  const parts = path.split("/");
  // Half of a character has no bytes of its own, so the name on the disk would be another.
  if (parts.some((part) => part === "" || part === "." || part === "..") || /\p{Cs}/u.test(path)) {
    return "a path that isn't plain";
  }
  if (parts.some((part) => RESERVED.test(part) || RESERVED.test(foldOf(part)))) {
    return "a path git or the export keeps";
  }
  if (parts.some((part) => FROM_MACOS.test(part))) return "a name macOS keeps";
  if (foldOf(parts[0] ?? "") === LOG_FOLDER) return "a path in the log's folder";
  if (parts.some((part) => Buffer.byteLength(part) > NAME_BYTES_MAX)) {
    return "a name over 255 bytes";
  }
  if (Buffer.byteLength(path) > room) return "a path too long for the folder";
  return null;
}

/** The folder of a source's log. A name the API wouldn't give goes in `_other`. */
export function logFolderOf(source: ExportedMemory["source"]): string {
  if (source === null) return "_none";
  return SOURCE.test(source.name) ? source.name : "_other";
}

/** What the folder holds: each file's path inside it and its text. */
export interface ExportPlan {
  files: Map<string, string>;
  /** Files rebuilt from memories with a `File:` line. */
  rebuilt: number;
  /** Memories written in the log. */
  logged: number;
  /** Memories with a `File:` line kept in the log instead, and why, by reason. */
  refused: Map<string, number>;
}

interface Version {
  path: string;
  byLine: string | null;
  parts: number;
  memories: Array<{ memory: ExportedMemory; part: number; body: string }>;
  newest: number;
}

/**
 * Works out the folder. A file's newest version that is whole goes back to its path; every
 * other memory goes in the log, among them earlier versions of a file, a split file missing a
 * part, and a memory whose path is refused.
 */
export function planExport(memories: readonly ExportedMemory[], room = PATH_BYTES_MAX): ExportPlan {
  const files = new Map<string, string>();
  const refused = new Map<string, number>();
  const toLog: ExportedMemory[] = [];
  const refuse = (reason: string, kept: readonly ExportedMemory[]) => {
    refused.set(reason, (refused.get(reason) ?? 0) + kept.length);
    toLog.push(...kept);
  };

  const versions = new Map<string, Version>();
  for (const memory of memories) {
    const header = headerFor(memory);
    if (header === null) {
      toLog.push(memory);
      continue;
    }
    const why = exportPathRefusal(header.path, room);
    if (why !== null) {
      refuse(why, [memory]);
      continue;
    }
    const key = versionKey(memory, header.path, header.parts, header.byLine);
    let version = versions.get(key);
    if (!version) {
      version = {
        path: header.path,
        byLine: header.byLine,
        parts: header.parts,
        memories: [],
        newest: Number.NEGATIVE_INFINITY,
      };
      versions.set(key, version);
    }
    version.memories.push({ memory, part: header.part, body: header.body });
    version.newest = Math.max(version.newest, timeOf(memory.at));
  }

  // Newest first, so a file's newest version takes its path. Ties break on the memory ID, so
  // the same file always makes the same folder.
  const ordered = [...versions.values()].sort(
    (a, b) => b.newest - a.newest || byText(firstId(a), firstId(b)),
  );
  const taken = new Map<string, string>();
  const folders = new Set<string>();
  for (const version of ordered) {
    const kept = version.memories.map(({ memory }) => memory);
    const text = textOf(version);
    if (text === null) {
      refuse("a split file missing a part or not joining back", kept);
      continue;
    }
    // Folders and files are matched as macOS and Windows match them by default: in any case
    // and Unicode form. Otherwise one path would write over another.
    const key = foldOf(version.path);
    const above = key.split("/").slice(0, -1);
    const clash =
      taken.has(key) ||
      folders.has(key) ||
      above.some((_, n) => taken.has(above.slice(0, n + 1).join("/")));
    if (clash) {
      refuse(
        taken.get(key) === version.path
          ? "an earlier version of a file"
          : "a path another file takes",
        kept,
      );
      continue;
    }
    taken.set(key, version.path);
    for (let n = 1; n <= above.length; n++) folders.add(above.slice(0, n).join("/"));
    files.set(version.path, text);
  }

  const logged = toLog.length;
  for (const [path, text] of logOf(toLog)) files.set(path, text);
  return { files, rebuilt: taken.size, logged, refused };
}

/**
 * A memory's header. A file named like `notes (part 1 of 2)` reads as a part of a split file,
 * so when the import's ID, made from the path, says the name is whole, it is read whole.
 */
function headerFor(memory: ExportedMemory): Header | null {
  const header = headerOf(memory.content);
  if (header === null || header.parts === 1) return header;
  const base = /^(p-[0-9a-f]{32}(?:#[0-9]{1,5})?)(?:@|$)/.exec(memory.source?.id ?? "")?.[1];
  const whole = `${header.path} (part ${header.part} of ${header.parts})`;
  if (
    base !== undefined &&
    base !== baseIdOf(header.path, header.part) &&
    base === baseIdOf(whole)
  ) {
    return { ...header, path: whole, part: 1, parts: 1 };
  }
  return header;
}

/**
 * Which memories are parts of one version of one file. An import names a file's parts by its
 * path's hash, `#n` for part n, and a hash of the content, so dropping `#n` names the version.
 * Memories written another way are each their own version, unless split, when the path, the
 * count of parts and the authors' line join them.
 */
function versionKey(
  memory: ExportedMemory,
  path: string,
  parts: number,
  byLine: string | null,
): string {
  const scope = JSON.stringify([memory.space, memory.source?.name ?? null]);
  const id = memory.source?.id;
  if (id !== undefined && /^p-[0-9a-f]{32}(#[0-9]{1,5})?(@.*)?$/.test(id)) {
    return `${scope} ${id.replace(/#[0-9]{1,5}/, "")}`;
  }
  if (parts === 1) return `${scope} memory ${memory.id}`;
  return `${scope} parts ${JSON.stringify([path, parts, byLine])}`;
}

/**
 * The file's text from its parts, or null when they can't be joined back: a part is missing
 * or given twice, or the joined text doesn't split into the very parts given. A part after the
 * first repeats the file's title, which joining drops.
 */
function textOf(version: Version): string | null {
  const byPart = new Map<number, string>();
  const contents: string[] = [];
  for (const { part, body, memory } of [...version.memories].sort((a, b) => a.part - b.part)) {
    if (byPart.has(part)) return null;
    byPart.set(part, body);
    contents.push(memory.content);
  }
  if (byPart.size !== version.parts) return null;
  const bodies = [...byPart.values()];
  const first = bodies[0];
  if (first === undefined) return null;
  if (version.parts === 1) return first;

  const candidates = [bodies.join("")];
  const title = /^(# \S[^\n]*)\n\n/.exec(bodies[1] ?? "")?.[1];
  if (title !== undefined) {
    const lead = `${title}\n\n`;
    if (bodies.slice(1).every((body) => body.startsWith(lead))) {
      candidates.unshift(
        first +
          bodies
            .slice(1)
            .map((body) => body.slice(lead.length))
            .join(""),
      );
    }
  }
  for (const text of candidates) {
    const split = partsOf(version.path, text, version.byLine);
    if (split.length === contents.length && split.every((part, n) => part === contents[n])) {
      return text;
    }
  }
  return null;
}

/** The log's files: one a source a month, each memory a section, newest first. */
function logOf(memories: readonly ExportedMemory[]): Map<string, string> {
  const byFile = new Map<string, ExportedMemory[]>();
  for (const memory of memories) {
    const at = timeOf(memory.at);
    const name = Number.isFinite(at) ? new Date(at).toISOString().slice(0, 7) : "undated";
    const path = `${LOG_FOLDER}/${logFolderOf(memory.source)}/${name}.md`;
    const list = byFile.get(path) ?? [];
    list.push(memory);
    byFile.set(path, list);
  }
  const files = new Map<string, string>();
  for (const [path, list] of [...byFile].sort(([a], [b]) => byText(a, b))) {
    list.sort((a, b) => timeOf(b.at) - timeOf(a.at) || a.space - b.space || byText(a.id, b.id));
    files.set(path, list.map(sectionOf).join("\n"));
  }
  return files;
}

/** One memory in the log: its time, its writer when the export names one, and its words. */
function sectionOf(memory: ExportedMemory): string {
  const at = timeOf(memory.at);
  const when = Number.isFinite(at)
    ? `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`
    : "No time given";
  // An export names an agent by its client's ID alone, and no person at all (docs/erasure.md).
  const by =
    memory.agent !== undefined && /^[A-Za-z0-9._:-]{1,200}$/.test(memory.agent)
      ? `Written by agent ${memory.agent}\n\n`
      : "";
  const words = memory.content.endsWith("\n") ? memory.content : `${memory.content}\n`;
  return `## ${when}\n\n${by}${words}`;
}

const timeOf = (at: string) => Date.parse(at);
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** A version's first memory, by space then ID, to break a tie in time the same way each run. */
const firstId = (version: Version) =>
  version.memories
    .map(({ memory }) => `${String(memory.space).padStart(16, "0")} ${memory.id}`)
    .sort(byText)[0] ?? "";
