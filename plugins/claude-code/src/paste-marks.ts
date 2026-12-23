// Whether the plugin can say where a prompt's pasted parts are. When it can't, it sends no list.
//
// No hook field says whether Claude Code marked the pastes in a prompt, and in some sessions, such
// as one whose feature flags never loaded, it marks none. So all of these must hold, as seen by
// running Claude Code against a local stand-in on 2026-12-21:
//
// - AI_AGENT names the version, as `claude-code_2-1-353_harness`, and it is at least
//   FIRST_MARKING. Claude Code sets it over any value it was started with. Its changelog says
//   2.1.328 began marking pastes with feature flags off, but 2.1.348 is the oldest version run.
// - CLAUDE_CODE_ENTRYPOINT is `cli`. The VS Code panel marks pastes by its own code, not run.
// - The prompt is no slash command. Claude Code marks nothing pasted into one, however long.
// - What lies outside the marked parts of the raw prompt is short enough that no single paste in
//   it had to be marked: at most MAX_UNMARKED units and MAX_UNMARKED_BREAKS line breaks. This also
//   catches two short pastes, and a first prompt that is all one paste, which are never marked.
// - No paste tag is left there that the plugin couldn't read, as a later version might write one,
//   and every marker line is where Claude Code puts it: in pairs, each opener after two line breaks.
//   A session that marks no paste doesn't escape marker lines in one either, so a long paste can
//   hold a copied pair. One that copies the two line breaks too can't be told from Claude Code's.

import { outsideMarks } from "./pasted.ts";

/** The longest paste Claude Code leaves unmarked, in UTF-16 units and in line breaks. */
export const MAX_UNMARKED = 800;
export const MAX_UNMARKED_BREAKS = 2;

/** The oldest Claude Code that was seen to mark pastes. */
const FIRST_MARKING = [2, 1, 348] as const;

const AGENT = /^claude-code_(\d{1,6})-(\d{1,6})-(\d{1,6})(?:_[a-z_-]*)?$/;

/**
 * Whether the pastes in a prompt were marked by the Claude Code that set `env`. `prompt` is the
 * cleaned text and `raw` the prompt as Claude Code gave it.
 */
export function marksPastes(
  env: Readonly<Record<string, string | undefined>>,
  prompt: string,
  raw: string,
): boolean {
  if (env.CLAUDE_CODE_ENTRYPOINT !== "cli" || prompt.startsWith("/")) return false;
  const version = AGENT.exec(env.AI_AGENT ?? "")
    ?.slice(1)
    .map(Number);
  if (version === undefined) return false;
  for (const [at, first] of FIRST_MARKING.entries()) {
    const part = version[at] ?? 0;
    if (part > first) break;
    if (part < first) return false;
  }
  const { length, breaks, tag } = outsideMarks(raw);
  return length <= MAX_UNMARKED && breaks <= MAX_UNMARKED_BREAKS && !tag;
}
