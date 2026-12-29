# @metaphorlabs/contract

## 0.3.0

### Minor Changes

- A write with the source name `metaphor-import-file` or `metaphor-import-list` is now refused with 400 `invalid-request`, since Metaphor keeps both names for itself. This also covers a memory already saved under either name: it can still be read, recalled and forgotten, but the same write sent again is refused.
- Add schemas used by Metaphor's console, plugins and operators. They are not part of the public API, so `openapi.yaml` does not change.
- `FREE_WRITES_PER_MINUTE`, the write rate for Free businesses, and `WritesPerMinuteError`: a write refused for the rate answers `429 rate-limited` with `limit: "writes-per-minute"` and a `Retry-After`. Nothing is kept, and the same write sent after the wait goes in. The SDKs already wait and send again.
- A write the API keeps but holds, because the business has written what its plan allows this month, is still answered `accepted`, now with a `held` field: why it waits, and until when, if that is known. Clients that send a write again on anything but `accepted` keep working, and send it once. MCP `remember` tells the agent the memory is kept but not saved yet, and not to send it again. The `allowance-reached` description no longer tells the caller to raise the plan.
- `listMemoriesRoute` takes `include=forgotten` in a personal space: the list then also gives each memory an open forget took, newest first under one cursor, with `status: "forgotten"`, the forget's `forget_id` and `undo_until`. Both are `null` for a memory no forget took, and for one a forget the user did not make took, such as the business's retention period. A memory whose undo window has ended is left out.
- Add `listMemoryVersionsRoute`, `GET /v1/spaces/{space_id}/memories/{memory_id}/versions`: a page of a memory's versions, newest first, each with the time it was written. A memory the caller may not read answers 404, as one that does not exist.
- New error code `two-step-required` (403). A business can require two-step sign-in. When it does, an API key or MCP client of a member who has not signed in to the console with two steps is refused with this code, and nothing is done. The key works again once they do.

### Patch Changes

- Say that held writes wait until the plan's month starts again. The text no longer offers a plan or cap change. The Python models carry the same text.
- Tell the conversation log apart from memories. A memory and a recall line may carry `kind`: `log` for a turn automatic capture kept that has not been kept as a memory, and `memory` for anything else. A list asked with `include=log` gives the conversation log alone. A recall line made only from such turns comes after the others, and the MCP server and the AI SDK mark it for the model as from a past conversation, not a saved memory.
- Say what billing keeps after a forget: each memory's ID (a hash of its source ID), a random key for its space, its token count and times, never its text, until 400 days after the end of the calendar month (UTC) it was counted in. Erasing the whole business deletes them. The API behaves as before.
- `getForgetRoute` and `undoForgetRoute` now answer 404 `not-found` from the moment a forget's undo window ends, at `undo_until`, exactly as for a forget that never existed, even before the window is closed. They used to answer 200 with `state` `closed` or `erased`. A forget sent again under its `Idempotency-Key` still answers as before, so it is now the only answer that gives `closed` or `erased`.
- Raise hono to 4.13.26, which fixes GHSA-fchq-xxfc-3c5m. The fault is in hono's AWS Lambda adapters, which this package doesn't use.
- `listMemoryVersionsRoute` answers a memory still in the inbox as `getMemoryRoute` does: 404 `not-ready` while it waits to be written, 404 `not-saved` once it is dropped.

## 0.2.0

### Minor Changes

- 2f4708d: `GET /v1/spaces/{space_id}/next` reads what's next from a space: what the user said they would do, and when, due first. `time_zone` is the user's zone: a time or a day they named is read on its clock, every time in the answer is written at its offset, and the answer names it.
- e972156: `POST /v1/users/erase` answers 200 once the user's space is wiped, and 202 with `state` `erasing` when it has not finished within 10 seconds. The erase then finishes on its own. Send the same request again after the seconds `Retry-After` gives, until it answers 200. Sending it again while the erase runs never begins a second one. The answer is the new `UserErasure`, which adds `state` to `erased_at`. The route is still a draft, served on staging alone.

### Patch Changes

- 0623a68: A forget's `closed` state no longer says nothing of it can be read. It says what the API does: what the forget took is deleted from the space, but an older copy of the space could still open it until the state is `erased`. `erased_at` no longer says a key "will be" destroyed: it is null until `state` is `erased`, then gives when the last key was destroyed. Only the descriptions change.
- b57ff69: Add keywords, homepage and issue tracker links, so the packages can be found on npm and PyPI.

## 0.1.0

### Minor Changes

- cf8bc98: New error code `allowance-reached` (429): the business has written what its plan allows this month. A write on the business's own provider key is refused with it, and so is a write that finds its space's waiting writes full while the limit holds them. Capture answers it as an outcome too. Wait the seconds in `Retry-After`, or raise the plan.
- 12c2f55: A new module, `@metaphorlabs/contract/capture`, holds what a capture client and the server agree on: the clients a body may name, the plugin version's shape, the counts a body may carry, and the telemetry layout. Each value is read leniently, so a client off the list or a free-text version is read as `unknown`, and a bad count as 0.
- e234994: A business that brings its own provider key and whose key fails has its writes wait, tried once an hour, for 7 days instead of 24 hours. Then every write still waiting is dropped and read as 404 `not-saved`. A forget during that wait takes back the waiting writes it names at once, with nothing to undo. New export: `KEY_FAILED_DAYS`.
- ebc6791: `Scope` gains `memories:forget-others`, for the business owner's key that forgets what other members wrote in a project's shared space. The console makes that key for the owner alone; no key can make a key that holds it, and it reaches nothing yet. A key list may now hold it, so a client reading `scopes` should expect it. `ScopeV0` still holds it, now through `Scope`.
- e0cbbba: The business owner's moderation key, which holds `memories:forget-others`, now reaches its project's shared space as `space_id` `team`. It lists and reads what every member wrote, forgets memories by `memory_ids` with an `Idempotency-Key`, and reads or undoes that forget. Every such forget and undo is kept in the business's audit log. `Memory.author` gains an optional `name`, sent only to this key. Every other key is answered at `team` as before.
- a3f1647: The remember, recall and forget tools now describe every input. `content`, `question`, `budget` and `memory_ids` had their text only in the OpenAPI document, so a model saw those fields with no description. The contract now sets that text with zod's `.describe()`, which feeds both the OpenAPI document and the tool schemas, and the text itself is unchanged. The contract exports `ForgetMemoryIds`, the `memory_ids` field the forget request and the forget tool share.
- 4bf6893: A write is now kept and answered 202 at once, and written moments later in the order it was sent. Read after write: until it is written, `GET /v1/spaces/{space_id}/memories/{memory_id}` answers 404 `not-ready`, so poll it until it answers 200. A write that still fails after 24 hours is dropped, not billed, and read as 404 `not-saved` for 31 days. A space holding 1,000 waiting writes or 8 MiB refuses more with 429 `inbox-full` and a Retry-After. A forget naming a waiting memory waits for it, or answers 503 with a Retry-After. New exports: `INBOX_LIMITS`, `WRITE_TRIES_HOURS`, `NOT_SAVED_KEPT_DAYS`.

### Patch Changes

- ac4375d: The API moves to `https://api.metaphorlabs.io`. The SDK's default `baseUrl` and the OpenAPI document's server are now that address. `https://api.metaphoric.io` no longer answers: if you pinned it as `baseUrl`, set the new address. Your keys work unchanged.
- 3d3ecb3: A write with the source name `capture` is now refused with 400 `invalid-request`, since that name is kept for automatic capture.
- 20b3be4: The packages move from the `@metaphoriclabs` scope to `@metaphorlabs`. Install `@metaphorlabs/brand` in place of `@metaphoriclabs/brand` and change the scope in your imports. Nothing else changes. `@metaphoriclabs/brand` is deprecated and gets no new versions.
