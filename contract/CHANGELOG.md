# @metaphorlabs/contract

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
