// What the console and the api agree on about an import: files a person brings in, and what
// another assistant remembers about them (docs/import-design.md). Nothing serves these yet. Not
// part of the API: only the console will use them, so they stay out of openapi.yaml.
import { z } from "@hono/zod-openapi";

/**
 * The source names of what an import saves: one for a file's parts, one for the lines of another
 * assistant's list. Apart, because no fact is read from a file's part, and a list's line is saved
 * as if the person had just said it. Every other write under either is refused. A name is sealed
 * in each memory saved under it, so neither ever changes.
 */
export const IMPORT_SOURCES = {
  file: "metaphor-import-file",
  list: "metaphor-import-list",
} as const;

/** What an import brings in. */
export const ImportKind = z.enum(["file", "list"]);
export type ImportKind = z.infer<typeof ImportKind>;

/** The limits both sides hold an import to. A length in characters is a string's `length`. */
export const IMPORT_LIMITS = {
  /** The most text one file gives, in bytes of UTF-8. */
  fileTextBytes: 500_000,
  /** The most characters of a file's text in one part. */
  partText: 900,
  /** The most characters in the line api writes above each part. */
  partLine: 100,
  /** The most lines a list holds, and the most characters in one. */
  listLines: 200,
  listLine: 1_000,
  /** The most parts of a file one request sends. A list's lines all go in one. */
  itemsAtOnce: 100,
  /** The most files one check asks about, and the most text they give between them, in bytes. */
  filesAtOnce: 20,
  textAtOnce: 1_400_000,
  /** The most places one answer lists: two for each of up to 100 projects. */
  places: 200,
  /** The most past imports one answer lists. */
  listed: 100,
} as const;

/**
 * The most parts a file is cut into. Every part holds something, and the cutter joins short
 * sections, so a real file makes about 560.
 */
export const IMPORT_PARTS_MAX = 2_000;

/** A version 4 UUID in lower case, as crypto.randomUUID makes it. z.uuid() takes other kinds too. */
const RandomId = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

/** An import's ID, which api makes, so it holds nothing from the file. */
export const ImportId = RandomId;
export type ImportId = z.infer<typeof ImportId>;

const Count = z.number().int().min(0);
/** A time to the millisecond in UTC, as toISOString writes it, so its length is fixed. */
const Time = z.iso.datetime({ precision: 3 });

/** Controls, line and paragraph separators, and what sets the direction of the text around it. */
const DISRUPTS = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u;

/** A character that shows. U+2800 is a braille cell with no dots, so it looks like a space. */
const SHOWS = /[^\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/u;

/** A name on one line, shown and never parsed. The page cleans a file's name before it sends it. */
const Name = z
  .string()
  .max(255)
  .refine((name) => name.isWellFormed() && SHOWS.test(name) && !DISRUPTS.test(name), {
    message: "A name shows something, on one line, and doesn't change the direction of text",
  });

/**
 * Whole characters. The length is a string's, where an emoji is two or more, as the plugins
 * count. zod's own max() counts an emoji as one.
 */
const whole = (most: number) =>
  z
    .string()
    .min(1)
    .max(most)
    .refine((value) => value.length <= most, { message: `At most ${most} characters` })
    .refine((value) => value.isWellFormed(), { message: "No half of a character" });

/** Text to save: whole characters, at least one of which shows. */
const text = (most: number) =>
  whole(most).refine((value) => SHOWS.test(value), {
    message: "Text to save shows something",
  });

/**
 * Where a list goes: the person's own space alone. A line is about them, and in a team's space it
 * could replace a fact a teammate saved.
 */
const OwnPlace = z.strictObject({ space: z.literal("own"), project_id: RandomId.nullable() });

/**
 * A memory space an import can go to: the person's own in a project, or the project's shared one.
 * `project_id` is null for the default project, which has no shared space. It has the one shape the
 * audit events take, so an import that may start can always be logged.
 */
export const ImportPlace = z.discriminatedUnion("space", [
  OwnPlace,
  z.strictObject({ space: z.literal("team"), project_id: RandomId }),
]);
export type ImportPlace = z.infer<typeof ImportPlace>;

/** The places the person can pick, each with the name of its project as they see it. */
export const ImportPlaceList = z.strictObject({
  places: z
    .array(z.strictObject({ place: ImportPlace, project: Name.nullable() }))
    .max(IMPORT_LIMITS.places),
});
export type ImportPlaceList = z.infer<typeof ImportPlaceList>;

/** The kinds of file an import reads, all in the browser. Pasted text is `text`. */
export const ImportFileType = z.enum(["text", "markdown", "pdf", "docx"]);
export type ImportFileType = z.infer<typeof ImportFileType>;

/** The assistants a list can come from, as the person picks. */
export const ImportAssistant = z.enum(["chatgpt", "claude", "other"]);
export type ImportAssistant = z.infer<typeof ImportAssistant>;

/** The file's SHA-256 in hex. api hashes it again with the space's key and keeps only that. */
const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);

/** Which cutter made a file's parts, so a file sent again is cut the same. */
const Cutter = z.number().int().min(1).max(1_000);

/** How many parts a file is cut into, and how many bytes of UTF-8 their text is. */
const fileSize = {
  parts: z.number().int().min(1).max(IMPORT_PARTS_MAX),
  bytes: z.number().int().min(1).max(IMPORT_LIMITS.fileTextBytes),
};

/** Starts an import of one file. The file itself never leaves the person's computer. */
const StartFile = z.strictObject({
  kind: z.literal("file"),
  place: ImportPlace,
  name: Name,
  type: ImportFileType,
  /** When the file was last changed, or null for pasted text. */
  changed_at: Time.nullable(),
  sha256: Sha256,
  cutter: Cutter,
  ...fileSize,
});

/** Starts an import of what another assistant remembers. */
const StartList = z.strictObject({
  kind: z.literal("list"),
  place: OwnPlace,
  assistant: ImportAssistant,
  /** How many lines the person ticked. */
  lines: z.number().int().min(1).max(IMPORT_LIMITS.listLines),
});

export const ImportStart = z.discriminatedUnion("kind", [StartFile, StartList]);
export type ImportStart = z.infer<typeof ImportStart>;

/**
 * What a check asks about, before anything is saved. It changes nothing: it opens no import, and a
 * start checks all of it again.
 */
export const ImportAsk = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("file"),
    place: ImportPlace,
    files: z
      .array(z.strictObject({ sha256: Sha256, ...fileSize }))
      .min(1)
      .max(IMPORT_LIMITS.filesAtOnce)
      .refine((all) => all.reduce((sum, { bytes }) => sum + bytes, 0) <= IMPORT_LIMITS.textAtOnce, {
        message: `At most ${IMPORT_LIMITS.textAtOnce} bytes of text at once`,
      }),
  }),
  z.strictObject({
    kind: z.literal("list"),
    place: OwnPlace,
    lines: z.array(text(IMPORT_LIMITS.listLine)).min(1).max(IMPORT_LIMITS.listLines),
  }),
]);
export type ImportAsk = z.infer<typeof ImportAsk>;

/**
 * Items with their places, from 0, each place once, `atOnce` at most. A place sent again is kept
 * once.
 */
const items = (count: number, most: number, atOnce: number) =>
  z
    .array(
      z.strictObject({
        at: z
          .number()
          .int()
          .min(0)
          .max(count - 1),
        text: text(most),
      }),
    )
    .min(1)
    .max(atOnce)
    .refine((all) => new Set(all.map(({ at }) => at)).size === all.length, {
      message: "Each place is sent once",
    });

/**
 * The next parts of a file, or every line of a list, for an import that has started. All of a call
 * is kept, or none of it. Nothing knows a pasted list again, so half of one can't go on later.
 */
export const ImportItems = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("file"),
    items: items(IMPORT_PARTS_MAX, IMPORT_LIMITS.partText, IMPORT_LIMITS.itemsAtOnce),
  }),
  z.strictObject({
    kind: z.literal("list"),
    items: items(IMPORT_LIMITS.listLines, IMPORT_LIMITS.listLine, IMPORT_LIMITS.listLines),
  }),
]);
export type ImportItems = z.infer<typeof ImportItems>;

const withinTotal = ({ saved, total }: { saved: number; total: number }) => saved <= total;
const WITHIN_TOTAL = { message: "No more is saved or held than there is" };

/**
 * Where an import stands:
 *
 * - `importing`: `saved` of `total` are saved.
 * - `waiting`: a limit holds the space's writes, until `until` where that is known. The space holds
 *   `held` of the rest and saves them by itself. When `saved` and `held` come to less than `total`,
 *   the page has the others.
 * - `stopped`: the page closed part way. The person who began it can go on.
 * - `imported`: all of it is saved.
 * - `undone`: forgotten. It can be brought back until `until`, and is erased after.
 */
export const ImportState = z.discriminatedUnion("kind", [
  z
    .strictObject({ kind: z.literal("importing"), saved: Count, total: Count })
    .refine(withinTotal, WITHIN_TOTAL),
  z
    .strictObject({
      kind: z.literal("waiting"),
      saved: Count,
      held: Count,
      total: Count,
      until: Time.nullable(),
    })
    .refine(({ saved, held, total }) => saved + held <= total, WITHIN_TOTAL),
  z
    .strictObject({ kind: z.literal("stopped"), saved: Count, total: Count })
    .refine(withinTotal, WITHIN_TOTAL),
  z.strictObject({ kind: z.literal("imported") }),
  z.strictObject({ kind: z.literal("undone"), until: Time }),
]);
export type ImportState = z.infer<typeof ImportState>;

/** One past import. */
export const Import = z
  .strictObject({
    id: ImportId,
    /** The file's name, or null where it can't be read: the page then shows the day. */
    of: z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("file"), name: Name.nullable() }),
      z.strictObject({ kind: z.literal("list"), assistant: ImportAssistant.nullable() }),
    ]),
    /** Who made it. `name` is null for someone who has left, or who has none to give. */
    by: z.strictObject({ name: Name.nullable(), you: z.boolean() }),
    started_at: Time,
    /** How many of its memories the space holds. */
    memories: Count,
    state: ImportState,
    /**
     * Set while a bring back stopped part way can go on: how many memories are still forgotten, and
     * until when they can come back. Null otherwise, and while the import is undone.
     */
    back: z.strictObject({ left: Count.min(1), until: Time }).nullable(),
  })
  .refine(({ state, back }) => back === null || state.kind !== "undone", {
    message: "An undone import has nothing brought back",
  });
export type Import = z.infer<typeof Import>;

/** Where a list of past imports goes on from. The space signs it, and takes back only its own. */
const Cursor = z.string().min(1).max(512);

/** Asks for the past imports of one space, from the start or from the last answer's `cursor`. */
export const ImportListAsk = z.strictObject({ place: ImportPlace, cursor: Cursor.nullable() });
export type ImportListAsk = z.infer<typeof ImportListAsk>;

/** The past imports of one space, newest first. */
export const ImportList = z.strictObject({
  imports: z.array(Import).max(IMPORT_LIMITS.listed),
  /** Where the next ones begin, or null at the end. */
  cursor: Cursor.nullable(),
});
export type ImportList = z.infer<typeof ImportList>;

/** The places of lines in a list asked about, each once. */
const LinePlaces = z
  .array(
    z
      .number()
      .int()
      .min(0)
      .max(IMPORT_LIMITS.listLines - 1),
  )
  .refine((all) => new Set(all).size === all.length, { message: "Each place is named once" });

/** What an import would do (ImportAsk). */
export const ImportCheck = z.strictObject({
  /** Whether the space takes files. One that doesn't still takes a list. */
  takes_files: z.boolean(),
  /** How many tokens it would use, as the server counts them. */
  tokens: Count,
  /**
   * What is left for imports now, or null where nothing limits them. When this one doesn't fit,
   * `until` is the day it does, or null where none can be told, as when it is more than a whole
   * month gives.
   * When it fits, `until` is when the month ends.
   */
  share: z.strictObject({ left: Count, until: Time.nullable() }).nullable(),
  /**
   * Whether the space has room. `until` is the day enough comes back by itself, or null where
   * something must be forgotten or undone first.
   */
  room: z.discriminatedUnion("fits", [
    z.strictObject({ fits: z.literal(true) }),
    z.strictObject({ fits: z.literal(false), until: Time.nullable() }),
  ]),
  /** The files already in this space, each with its import. */
  before: z
    .array(z.strictObject({ sha256: Sha256, import: Import }))
    .max(IMPORT_LIMITS.filesAtOnce),
  /** The places of the lines the space holds word for word, saved or waiting to be. */
  saved: LinePlaces,
  /** The places of the lines the person forgot, while that can still be undone. Never another's. */
  forgotten: LinePlaces,
});
export type ImportCheck = z.infer<typeof ImportCheck>;

/**
 * An import that began, or, where `resumed`, one of the same file that goes on. The page then cuts
 * the file with the cutter the import began with, so each part comes out the same.
 */
export const ImportStarted = z.strictObject({
  import: Import,
  resumed: z.boolean(),
  /** Null for a list. */
  cutter: Cutter.nullable(),
  /** When the file was last changed, as the import began with. Null for pasted text and a list. */
  changed_at: Time.nullable(),
});
export type ImportStarted = z.infer<typeof ImportStarted>;

/** An import after a call that sent some of it. */
export const ImportSent = z.strictObject({ import: Import });
export type ImportSent = z.infer<typeof ImportSent>;

/** An import after part of an undo or a bring back. The same call goes on while `more` is true. */
export const ImportTurned = z.strictObject({ import: Import, more: z.boolean() });
export type ImportTurned = z.infer<typeof ImportTurned>;

/**
 * The most characters of a saved line, as many as any memory holds. It can be longer than the line
 * sent, since the space writes a mark in place of a credential.
 */
const HELD_TEXT_MAX = 32_000;

/**
 * What stays forgotten when an undone list is brought back: each line, and whether the space holds
 * the same words already (`saved`) or the person forgot them (`forgotten`). Empty for a file.
 */
export const ImportHeld = z.strictObject({
  held: z
    .array(z.strictObject({ text: whole(HELD_TEXT_MAX), why: z.enum(["saved", "forgotten"]) }))
    .max(IMPORT_LIMITS.listLines),
});
export type ImportHeld = z.infer<typeof ImportHeld>;

/** The longest wait an answer names, in seconds: 31 days, the longest month's allowance. */
const WAIT_MAX = 31 * 86_400;

/**
 * Why a call was refused. Nothing the call sent is kept, but a bring back can answer `wait` with
 * some of the import back already, and the same call then ends it:
 *
 * - `not-found`: there is no such space or import, or it isn't this person's to use. One answer.
 * - `no-files`: the space can't take files.
 * - `over-share`: it doesn't fit in what is left for imports.
 * - `no-room`: it doesn't fit in the space.
 * - `changed`: a place already holds other words, so this isn't the text the import began with.
 * - `newer-import`: a newer import of the same file is there, so an older one can't come back.
 * - `maker-erased`: the person's memories were once erased here, so an import can't come back.
 * - `wait`: too much waits, or something can't be reached now. The same call works after `seconds`.
 */
export const ImportRefusal = z.discriminatedUnion("why", [
  z.strictObject({
    why: z.enum([
      "not-found",
      "no-files",
      "over-share",
      "no-room",
      "changed",
      "newer-import",
      "maker-erased",
    ]),
  }),
  z.strictObject({ why: z.literal("wait"), seconds: z.number().int().min(1).max(WAIT_MAX) }),
]);
export type ImportRefusal = z.infer<typeof ImportRefusal>;

/**
 * The names of the audit events about imports, as the business's log keeps them. A name is never
 * changed or taken away once an event is kept under it. None of the events holds a file's name,
 * its hash or any text.
 */
export const IMPORT_AUDIT_EVENTS = [
  "import.started",
  "import.finished",
  "import.undone",
  "import.brought_back",
] as const;

export const ImportAuditEvent = z.enum(IMPORT_AUDIT_EVENTS);
export type ImportAuditEvent = z.infer<typeof ImportAuditEvent>;
