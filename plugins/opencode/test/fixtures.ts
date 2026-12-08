// Synthetic values in the shapes OpenCode's V2 plugin API passes (@opencode/plugin 2.4.6, read
// 2026-12-08). None of this came from a real session: the IDs, paths and text are made up.

import type { Entry } from "../src/core.ts";

export const SESSION = "ses_0a1b2c3d4e5f6a7b8c9d0e1f2a";
export const MESSAGE = "msg_1b2c3d4e5f6a7b8c9d0e1f2a3b";
export const PROMPT = "Rename the parse helper to readConfig.";
export const REPLY = "Renamed parse to readConfig in src/config.ts and its two callers.";
/** The real time: the core drops a spool whose file is far older than `now`. */
export const NOW = Date.now();
export const ORIGIN = "https://mcp.example";

/** Glues parts together at run time, so no whole token-like string sits in the source. */
export const j = (...parts: string[]): string => parts.join("");

export const user = (id: string): Entry => ({ id, type: "user" });

export const assistant = (text: string, finish: string | undefined): Entry => ({
  id: `msg_reply_${finish ?? "none"}`,
  type: "assistant",
  finish,
  content: [{ type: "text", text }],
});

export const answered = (): Entry => assistant(REPLY, "stop");
