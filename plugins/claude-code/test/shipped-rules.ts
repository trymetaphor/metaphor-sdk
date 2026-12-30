// The rules as the plugins ship them, in the skill, Cursor's rule file and the Grok plugin's. An
// installed plugin keeps its files until its version changes, so these can lag behind the MCP server's
// (@metaphorlabs/mcp/rules). At 0.1.13 the words are the same.

import {
  CHECK_RULE,
  DONT_REMEMBER_RULE,
  MEMORY_RULE,
  RECALL_RULE,
  REMEMBER_RULE,
} from "@metaphorlabs/mcp/rules";

export const SILENT_RULE =
  "Don't announce saves or recalls, or show memory IDs. If I ask about any of it, tell me truthfully.";

export const FORGET_RULE =
  "Forget only when I ask, then tell me in plain words what you forgot. When a memory is wrong, remember the right one.";

export const STARTING_RULE =
  "If a call says the space is starting, wait the time it gives and try once more. If Metaphor still can't be reached, or still can't save, tell me once.";

export const RULES = [
  MEMORY_RULE,
  RECALL_RULE,
  REMEMBER_RULE,
  CHECK_RULE,
  DONT_REMEMBER_RULE,
  SILENT_RULE,
  FORGET_RULE,
  STARTING_RULE,
] as const;

export const RULE_LIST = RULES.map((rule) => `- ${rule}`).join("\n");
