// A synthetic host and values for the core's tests. None of it came from a real session: the IDs,
// paths and text are made up.

import type { Host } from "@metaphorlabs/claude-code-plugin/core";

export const SESSION = "6f1c2b9a-3d4e-4f5a-8b7c-9d0e1f2a3b4c";

/** Set in a session's environment when a person is at it, as Cursor's sessionStart hook does. */
export const ATTENDED_ENV = "METAPHOR_EXAMPLE_ATTENDED";

/** A host like the ones the core serves: no data folder of its own, attended only when told so. */
export const EXAMPLE_HOST: Host = {
  client: "cursor",
  agent: "example",
  oauthClientName: "Metaphor capture for Example",
  keychainAccount: "example",
  assistant: "Example",
  product: "Example",
  command: "node <plugin>/dist/command.mjs",
  attended: (env) => env[ATTENDED_ENV] === "1",
};

/** Glues parts together at run time, so no whole token-like string sits in the source. */
export const j = (...parts: string[]): string => parts.join("");
