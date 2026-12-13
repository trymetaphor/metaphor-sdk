# @metaphorlabs/mcp

## 0.0.2

### Patch Changes

- b57ff69: Add keywords, homepage and issue tracker links, so the packages can be found on npm and PyPI.
- Updated dependencies [2f4708d]
- Updated dependencies [0623a68]
- Updated dependencies [b57ff69]
- Updated dependencies [e972156]
  - @metaphorlabs/contract@0.2.0

## 0.0.1

### Patch Changes

- a3f1647: The remember, recall and forget tools now describe every input. `content`, `question`, `budget` and `memory_ids` had their text only in the OpenAPI document, so a model saw those fields with no description. The contract now sets that text with zod's `.describe()`, which feeds both the OpenAPI document and the tool schemas, and the text itself is unchanged. The contract exports `ForgetMemoryIds`, the `memory_ids` field the forget request and the forget tool share.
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
