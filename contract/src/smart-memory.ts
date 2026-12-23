// What the console and the server agree on about a person's own Smart memory setting
// (docs/auto-capture-design.md#smart-memory). The routes are the console's alone, so they are
// not in the OpenAPI document. Smart memory is in Beta.

import { z } from "@hono/zod-openapi";

/** Turns the person's own Smart memory on or off. */
export const SmartMemoryChange = z.object({ on: z.boolean() }).strict();
export type SmartMemoryChange = z.infer<typeof SmartMemoryChange>;

/** The person's own Smart memory setting. */
export const SmartMemorySetting = z.object({
  on: z.boolean(),
  /** When the person last turned it on, or null when they never did. */
  since: z.iso.datetime().nullable(),
  /** Whether it is off because their space was restored from a copy, and not by their choice. */
  off_after_restore: z.boolean(),
  /**
   * Whether they have never turned it on or off, so the console can tell them about it. False
   * after a restore, which may have lost their choice.
   */
  never_chosen: z.boolean(),
});
export type SmartMemorySetting = z.infer<typeof SmartMemorySetting>;
