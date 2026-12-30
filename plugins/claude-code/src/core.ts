// The capture core's surface for another agent's plugin. Codex, Cursor and OpenCode each read
// their own agent's hook events, name their host (host.ts), and hand the turn to the same core
// Claude Code uses, so what is captured, cleaned, spooled and sent is decided in one place.
//
// An entry point calls useHost first, before it reads or sends anything. A plugin that sends a
// prompt anywhere else, such as recall's question, cleans it with `clean` and asks `excluded`
// first, so the person's pause and lists hold for whatever leaves the machine.
// It refreshes its own grant under a lock of its own name (takeLock), since the server rotates
// refresh tokens and two refreshes of one token revoke the grant.

export { type Context, dataDirOf, type Handled, handle } from "./capture.ts";
export { type Cleaned, clean, stripImagePlaceholders } from "./clean.ts";
export {
  argsOf,
  type CommandContext,
  exitCodeOf,
  failedText,
  noDataText,
  type Offs,
  type OffTargets,
  offTargets,
  runCommand,
  runOff,
  standing,
  tooLong,
  tooLongText,
  turnCaptureOff,
  usageOf,
} from "./command.ts";
export { CLAUDE_CODE, type Host, host, useHost } from "./host.ts";
export { CaptureError, type Fetch, request, safeUrl } from "./http.ts";
export { turnKey } from "./keys.ts";
export type { Notice } from "./notice.ts";
export {
  CAPTURE_SCOPE,
  PRODUCTION_ORIGIN,
  RECALL_REQUESTED_SCOPE,
  RECALL_SCOPE,
  REQUESTED_SCOPE,
  type RefreshResult,
  refresh,
  revoke,
  type SignInOptions,
  signIn,
} from "./oauth.ts";
export {
  type HookInput,
  MAX_HOOK_TEXT,
  type PromptId,
  promptIdOf,
  promptText,
  type SessionId,
  sessionIdOf,
} from "./payload.ts";
export {
  CAPTURE_ENV,
  CONFIG_FILE,
  type Controls,
  captureEnvOff,
  type Exclusions,
  excluded,
  OLDER_SIGNED_IN_FILE,
  REPO_OPT_OUT,
  readControls,
  readRemotes,
  remotesNeeded,
  remotesRootOf,
  SIGNED_IN_FILE,
  signedIn,
} from "./policy.ts";
export { printAnswer } from "./print.ts";
export {
  claimSpend,
  LOCK_FILE,
  type Lock,
  runSender,
  type SpendClaim,
  takeLock,
} from "./sender.ts";
export { type Count, count, SPOOL_DIR, spooled, takeCounts } from "./spool.ts";
export {
  type Grant,
  GrantStore,
  GrantUnreadableError,
  OLDER_RECALL_SIGNED_IN_FILE,
  RECALL_SIGNED_IN_FILE,
  recallSignedIn,
  type Slot,
} from "./token-store.ts";
export { processStarted } from "./told.ts";
