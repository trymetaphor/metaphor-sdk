// The rules as plugin 0.1.12 ships them, in its skill, Cursor's rule file and the Grok plugin's. The
// MCP server's have moved on: they ask agents to use memory in silence. An installed plugin keeps its
// files until its version changes, so these wait for 0.1.13, which takes the server's again and
// deletes this file.

import {
  CHECK_RULE,
  DONT_REMEMBER_RULE,
  MEMORY_RULE,
  RECALL_RULE,
  REMEMBER_RULE,
} from "@metaphorlabs/mcp/rules";

export const FORGET_RULE =
  "Forget only when I ask, and tell me what you forgot. When a memory is wrong, remember the right one and tell me which memory looks wrong.";

export const STARTING_RULE =
  "If a call says the space is starting, wait the time it gives and try once more.";

export const RULES = [
  MEMORY_RULE,
  RECALL_RULE,
  REMEMBER_RULE,
  CHECK_RULE,
  DONT_REMEMBER_RULE,
  FORGET_RULE,
  STARTING_RULE,
] as const;

export const RULE_LIST = RULES.map((rule) => `- ${rule}`).join("\n");
