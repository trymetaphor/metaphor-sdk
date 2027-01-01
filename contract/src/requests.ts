// What the console and the server agree on about Requests, the list of the calls made to a person's
// own spaces (docs/requests-design.md). The route is the console's alone, so it is not in the
// OpenAPI document.

import { z } from "@hono/zod-openapi";

const PROJECT_ID = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";

/**
 * A space whose calls can be asked for: the person's own, theirs in a project, or a project's
 * team's. Never a bare project ID, which would name two spaces. The server answers `team:` as it
 * does a place that isn't there.
 */
export const RequestPlace = z
  .string()
  .regex(new RegExp(`^(?:personal|(?:own|team):${PROJECT_ID})$`));
export type RequestPlace = z.infer<typeof RequestPlace>;

/** What a call asked for. Recall and Search are one: a space can't tell them apart. */
export const RequestKind = z.enum(["save", "recall", "chat", "brief", "next", "forget", "undo"]);
export type RequestKind = z.infer<typeof RequestKind>;

/**
 * What the list can be narrowed to. Every result a save can have counts as `worked`, but for
 * `not-saved`, which counts as `failed`, and `unknown`, which is none of these.
 */
export const RequestAnswer = z.enum(["worked", "refused", "failed"]);
export type RequestAnswer = z.infer<typeof RequestAnswer>;

/**
 * How a call ended, as it stands now. The rest are a save's alone. `worked` is a save written.
 * `kept`: a captured turn kept as conversation, not as a memory. `waiting`: not written yet.
 * `not-saved`: never written after all. `taken-back`: a forget came before it was written.
 * `sent-before`: it saved nothing new. `unknown`: the space kept no word of how it ended.
 */
export const RequestResult = z.enum([
  "worked",
  "refused",
  "failed",
  "kept",
  "waiting",
  "not-saved",
  "taken-back",
  "sent-before",
  "unknown",
]);
export type RequestResult = z.infer<typeof RequestResult>;

/**
 * Who made a call. `name` is null for an agent since disconnected and for a key no longer among the
 * person's keys. One they revoked keeps its name while the console still lists it.
 * `unnamed` is an agent that gave no name.
 */
export const RequestSender = z.discriminatedUnion("type", [
  z.object({ type: z.enum(["agent", "key"]), name: z.string().nullable() }),
  z.object({ type: z.enum(["capture", "playground", "unnamed"]) }),
]);
export type RequestSender = z.infer<typeof RequestSender>;

/** One call. It holds nothing of a memory or of a question. */
export const RequestEntry = z.object({
  /** Tells this call from the others in its space, and says nothing else. */
  id: z.string(),
  /** When it arrived. */
  at: z.iso.datetime(),
  kind: RequestKind,
  result: RequestResult,
  /**
   * Why the call was refused, or null. It stands beside a result other than `refused` where the
   * call was refused after the space kept its save, as when a replace could not finish.
   */
  reason: z.string().nullable(),
  /** How long it took in the space, in milliseconds. */
  ms: z.number().int().nonnegative(),
  /** The tokens a save was charged, or null where it was charged none, or none yet. */
  tokens: z.number().int().nonnegative().nullable(),
  sender: RequestSender,
});
export type RequestEntry = z.infer<typeof RequestEntry>;

/** Someone the list can be narrowed to. `id` goes back as the query's `sender`. */
export const RequestSenderChoice = z.object({ id: z.string(), sender: RequestSender });
export type RequestSenderChoice = z.infer<typeof RequestSenderChoice>;

/** One of the person's own spaces. `project` is null for the one that is theirs everywhere. */
export const RequestSpace = z.object({
  id: RequestPlace,
  project: z.object({ id: z.string(), name: z.string() }).nullable(),
});
export type RequestSpace = z.infer<typeof RequestSpace>;

/** How many calls a page holds. */
export const REQUESTS_PAGE = 50;

/** Which calls to read. Anything else in the query is refused. */
export const RequestsQuery = z.strictObject({
  space: RequestPlace.default("personal"),
  kind: RequestKind.optional(),
  answer: RequestAnswer.optional(),
  /** A RequestSenderChoice's `id`: an MCP client's can be its own address of 2,048 characters. */
  sender: z.string().min(1).max(2_052).optional(),
  /** The `next` of the page before, read with the same space and filters. */
  before: z.string().min(1).max(512).optional(),
});
export type RequestsQuery = z.infer<typeof RequestsQuery>;

/** A page of one space's calls, newest first. */
export const RequestsPage = z.object({
  /**
   * The business the calls belong to, as the server found it for whoever is signed in: the ID of
   * the first project the console's account lists in it. A page open since before the person moved
   * to another business tells by it that these calls aren't for what it shows.
   */
  business: z.string().min(1),
  requests: z.array(RequestEntry).max(REQUESTS_PAGE),
  /** There when the space keeps calls it could not read, so no page lists them. */
  unread: z.literal(true).optional(),
  /** Where the next page starts, or null at the end. */
  next: z.string().nullable(),
  /** The person's spaces to choose from. The first is where the list opens. */
  spaces: z.array(RequestSpace),
  senders: z.array(RequestSenderChoice),
});
export type RequestsPage = z.infer<typeof RequestsPage>;
