# @metaphorlabs/sdk-py

## 0.1.0

### Minor Changes

- bf04801: The Python SDK, published as `metaphor-sdk`: remember, recall and forget, with reads of memories and forgets, undo, and API keys.

### Patch Changes

- 0623a68: A forget's `closed` state no longer says nothing of it can be read. It says what the API does: what the forget took is deleted from the space, but an older copy of the space could still open it until the state is `erased`. `erased_at` no longer says a key "will be" destroyed: it is null until `state` is `erased`, then gives when the last key was destroyed. Only the descriptions change.
- b57ff69: Add keywords, homepage and issue tracker links, so the packages can be found on npm and PyPI.
