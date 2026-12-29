# @metaphorlabs/sdk-py

## 0.2.0

### Minor Changes

- A write the API keeps but holds, because the business has written what its plan allows this month, is still answered `accepted`, now with a `held` field: why it waits, and until when, if that is known. Clients that send a write again on anything but `accepted` keep working, and send it once. MCP `remember` tells the agent the memory is kept but not saved yet, and not to send it again. The `allowance-reached` description no longer tells the caller to raise the plan.
- Add `memories.versions(memory_id)`: a page of the versions of the fact a memory states, newest first. `memories.list` takes `include="forgotten"` in the `personal` space: the list then also gives each memory a forget took that can still be undone, with the forget's `forget_id` and `undo_until`.
- New error code `two-step-required` (403). A business can require two-step sign-in. When it does, an API key or MCP client of a member who has not signed in to the console with two steps is refused with this code, and nothing is done. The key works again once they do.

### Patch Changes

- Say that held writes wait until the plan's month starts again. The text no longer offers a plan or cap change. The Python models carry the same text.
- Tell the conversation log apart from memories. A memory and a recall line may carry `kind`: `log` for a turn automatic capture kept that has not been kept as a memory, and `memory` for anything else. A list asked with `include=log` gives the conversation log alone. A recall line made only from such turns comes after the others, and the MCP server and the AI SDK mark it for the model as from a past conversation, not a saved memory.
- `Forget.state` now says that reading or undoing a forget answers 404 once its undo window ends, so `closed` and `erased` come only from a forget sent again under its `Idempotency-Key`.
- The `rate-limited` error now says it also covers a Free business's 30 writes a minute, named by `limit`. The client already waits out its `Retry-After` and sends the same write again.

## 0.1.0

### Minor Changes

- bf04801: The Python SDK, published as `metaphor-sdk`: remember, recall and forget, with reads of memories and forgets, undo, and API keys.

### Patch Changes

- 0623a68: A forget's `closed` state no longer says nothing of it can be read. It says what the API does: what the forget took is deleted from the space, but an older copy of the space could still open it until the state is `erased`. `erased_at` no longer says a key "will be" destroyed: it is null until `state` is `erased`, then gives when the last key was destroyed. Only the descriptions change.
- b57ff69: Add keywords, homepage and issue tracker links, so the packages can be found on npm and PyPI.
