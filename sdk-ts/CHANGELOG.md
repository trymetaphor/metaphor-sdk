# @metaphorlabs/sdk

## 0.3.0

### Minor Changes

- `memories.list` takes `include: "forgotten"` in the `personal` space: the list then also gives each memory a forget took that can still be undone, with the forget's `forget_id` and `undo_until`.
- Add `memories.versions(memoryId, query)`: a page of the versions of the fact a memory states, newest first, from `GET /v1/spaces/{space_id}/memories/{memory_id}/versions`.

### Patch Changes

- Tell the conversation log apart from memories. A memory and a recall line may carry `kind`: `log` for a turn automatic capture kept that has not been kept as a memory, and `memory` for anything else. A list asked with `include=log` gives the conversation log alone. A recall line made only from such turns comes after the others, and the MCP server and the AI SDK mark it for the model as from a past conversation, not a saved memory.
- A write the API keeps but holds, because the business has written what its plan allows this month, is still answered `accepted`, now with a `held` field: why it waits, and until when, if that is known. Clients that send a write again on anything but `accepted` keep working, and send it once. MCP `remember` tells the agent the memory is kept but not saved yet, and not to send it again. The `allowance-reached` description no longer tells the caller to raise the plan.
- The client works in Cloudflare Workers, where every call failed with `MetaphorConnectionError` because a Worker's `fetch` does not take `redirect: "error"`. A redirect is still never followed, in any runtime, and its error now says that the address answered with one.
- Updated dependencies
  - @metaphorlabs/contract@0.3.0

## 0.2.0

### Minor Changes

- 2f4708d: `next()` reads what's next from a space: what the user said they would do, and when. `timeZone` sets the zone its times are written in.

### Patch Changes

- b57ff69: Add keywords, homepage and issue tracker links, so the packages can be found on npm and PyPI.
- Updated dependencies [2f4708d]
- Updated dependencies [0623a68]
- Updated dependencies [b57ff69]
- Updated dependencies [e972156]
  - @metaphorlabs/contract@0.2.0

## 0.1.0

### Minor Changes

- ac4375d: The API moves to `https://api.metaphorlabs.io`. The SDK's default `baseUrl` and the OpenAPI document's server are now that address. `https://api.metaphoric.io` no longer answers: if you pinned it as `baseUrl`, set the new address. Your keys work unchanged.
- 23f0765: A typed client for remember, recall and forget, with reads of memories and forgets, undo, and API keys. Answers are checked against `@metaphorlabs/contract`, and refusals reject with `MetaphorApiError`, `MetaphorConnectionError` or `MetaphorResponseError`. A call is sent again only where that is safe: a write with the same source ID, a forget with the same idempotency key, and never a new key. It waits out a `Retry-After` of up to 60 seconds, as for a space that is starting.

### Patch Changes

- 20b3be4: The packages move from the `@metaphoriclabs` scope to `@metaphorlabs`. Install `@metaphorlabs/brand` in place of `@metaphoriclabs/brand` and change the scope in your imports. Nothing else changes. `@metaphoriclabs/brand` is deprecated and gets no new versions.
- Updated dependencies [cf8bc98]
- Updated dependencies [ac4375d]
- Updated dependencies [12c2f55]
- Updated dependencies [3d3ecb3]
- Updated dependencies [e234994]
- Updated dependencies [ebc6791]
- Updated dependencies [20b3be4]
- Updated dependencies [e0cbbba]
- Updated dependencies [a3f1647]
- Updated dependencies [4bf6893]
  - @metaphorlabs/contract@0.1.0
