// How long Claude Code's prompt hook waits for recall: the one place these numbers live. The
// prompt hook (recall-hook.ts), the background hook's wait for its word (recall-late.ts) and the
// consent text (controls.ts) all read them from here.
//
// The wait is about a second because server recall takes about 0.5 to 1 s: at 240 ms, none of
// production's prompt recalls arrived in time (stage-6-launch D553). It goes back down once
// recall is fast enough (D554). A recall slower than the wait is handed to the next prompt.

/** When a prompt's recall stops waiting, from the hook process's start. */
export const PROMPT_DEADLINE_MS = 1000;

/**
 * What the hook keeps after recall stops waiting: for writing the cache and its word to the
 * background hook (recall-late.ts), and for its answer. Nothing it does then waits on the
 * network or another process.
 */
export const RESERVE_MS = 60;

/** The most time the prompt hook may take, from its process's start to its answer. */
export const PROMPT_BUDGET_MS = PROMPT_DEADLINE_MS + RESERVE_MS;

/**
 * How much longer than the prompt hook's budget the background hook waits for its word: room for
 * a loaded machine, and for the two processes starting at different times.
 */
export const VERDICT_ROOM_MS = 700;
