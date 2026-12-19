// How long Claude Code's prompt hook waits: the one place these numbers live. The prompt hook
// (run.ts, recall-hook.ts), the background hook's wait for its word (recall-late.ts) and the
// consent text (controls.ts) all read them from here.
//
// The prompt hook waits for no recall: recall must not delay the person's prompt (stage-6-launch
// D713, which replaced D553's wait of about a second). Each prompt's recall is handed to the
// background hook, and what it finds is added to the next prompt (recall-late.ts).

/** When a prompt's recall stops waiting, from the hook process's start: at once. */
export const PROMPT_DEADLINE_MS = 0;

/**
 * The most the prompt hook waits for git to name the repo's remotes, from the process's start,
 * when a deny or allow list names a remote (run.ts). Remotes not read by then deny the turn, for
 * capture and recall alike. Git answers in a few milliseconds; this bounds one that hangs.
 */
export const PROMPT_REMOTES_MS = 240;

/**
 * What the hook keeps after its last wait: for writing the cache and its word to the background
 * hook (recall-late.ts), and for its answer. Nothing it does then waits on the network or
 * another process.
 */
export const RESERVE_MS = 60;

/** The most time the prompt hook may take, from its process's start to its answer. */
export const PROMPT_BUDGET_MS = Math.max(PROMPT_DEADLINE_MS, PROMPT_REMOTES_MS) + RESERVE_MS;

/**
 * How much longer than the prompt hook's budget the background hook waits for its word: room for
 * a loaded machine, and for the two processes starting at different times.
 */
export const VERDICT_ROOM_MS = 700;
