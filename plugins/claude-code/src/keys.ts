// A captured turn's key (docs/auto-capture-design.md, section 2): a lowercase UUIDv5 of the
// session, the turn and the role, under one fixed namespace. The server names the memory
// `{ name: "capture", id: key }` (apps/api/src/mcp-capture.ts), so the key alone is the turn's
// identity. The client is not part of it, and neither is any of the text: a source ID outlives
// its memory, so it must carry nothing of the content (D29).
//
// The same turn always gets the same key, so a turn spooled twice, or sent again after a run
// that stopped halfway, is one memory.

import { createHash } from "node:crypto";
import type { PromptId, SessionId } from "./payload.ts";

/** The namespace of every capture key. Never change it: every key already sent would change. */
export const CAPTURE_NAMESPACE = "ac2bdbcb-4648-46d3-b3a9-13203c55fa9d";

export type Role = "user" | "assistant";

/** A turn's key: a lowercase UUID, as the server checks it. */
export type TurnKey = string & { readonly __brand: "TurnKey" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isTurnKey(value: unknown): value is TurnKey {
  return typeof value === "string" && UUID.test(value);
}

/**
 * The namespace of every conversation's ID, apart from CAPTURE_NAMESPACE so an ID is never a
 * turn's key. Never change it: one conversation would become two.
 */
export const CONVERSATION_NAMESPACE = "5b0f3c1e-7a64-4d0e-9c55-2e8d1f6b7a30";

/** A conversation's ID as it is sent: a one-way hash of the sign-in's client ID and the session. */
export type ConversationId = string & { readonly __brand: "ConversationId" };

/** A UUIDv5 (RFC 9562, section 5.5) of `name` under `namespace`, in lowercase. */
export function uuidV5(namespace: string, name: string): string {
  const space = Buffer.from(namespace.replaceAll("-", ""), "hex");
  const hash = createHash("sha1").update(space).update(name, "utf8").digest();
  const bytes = hash.subarray(0, 16);
  bytes.writeUInt8(((bytes.readUInt8(6) & 0x0f) | 0x50) >>> 0, 6);
  bytes.writeUInt8(((bytes.readUInt8(8) & 0x3f) | 0x80) >>> 0, 8);
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function isConversationId(value: string): value is ConversationId {
  return UUID.test(value);
}

/**
 * The conversation ID of every turn of `session` sent under the sign-in `clientId`. Each sign-in
 * registers its own client (oauth.ts), and a renewed token keeps it. So two accounts that carry on
 * one session never share an ID. Neither do two sign-ins of one person, or two machines.
 */
export function conversationId(clientId: string, session: SessionId): ConversationId {
  const id = uuidV5(CONVERSATION_NAMESPACE, JSON.stringify([clientId, session]));
  if (!isConversationId(id)) throw new Error("A UUIDv5 did not have the UUID shape");
  return id;
}

/**
 * The key of one side of one turn. IDs hold no newline (payload.ts), so the name is unambiguous.
 * `nth` counts the other prompts sent before this one under the same turn ID: 0 for the first,
 * which is every prompt of an agent that gives each its own.
 */
export function turnKey(session: SessionId, turn: PromptId, role: Role, nth = 0): TurnKey {
  const name = `${session}\n${turn}\n${role}${nth === 0 ? "" : `\n${nth}`}`;
  const key = uuidV5(CAPTURE_NAMESPACE, name);
  if (!isTurnKey(key)) throw new Error("A UUIDv5 did not have the UUID shape");
  return key;
}
