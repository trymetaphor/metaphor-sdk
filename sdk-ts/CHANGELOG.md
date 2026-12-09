# @metaphorlabs/sdk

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
