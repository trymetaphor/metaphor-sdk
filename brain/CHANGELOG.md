# @metaphorlabs/brain

## 0.2.0

### Minor Changes

- `metaphor-brain import` never sleeps more than 60 seconds on a `Retry-After`. A longer wait, or `allowance-reached` at the plan's monthly limit, stops that file alone: the report lists it with the time the API gave, the rest of the run goes on, and the next import sends it again and finishes it. A file in several parts can be held at a later part, after its earlier parts are written. The report gains `held` for these files.

### Patch Changes

- `--source` refuses `metaphor-import-file` and `metaphor-import-list` before anything is sent, since the API keeps both names for itself. Files already imported under either name stay saved, but brain can no longer update or prune them.
- Updated dependencies
  - @metaphorlabs/sdk@0.3.0

## 0.1.0

### Minor Changes

- 676df68: `metaphor-brain export <export.jsonl> <folder>` writes a project's or an account's export as a folder of markdown and commits it to git. A memory an import wrote goes back to its file; every other memory goes in `memories/<source>/<YYYY-MM>.md`.

### Patch Changes

- 1da33c1: `metaphor-brain import` keeps a file's UTF-8 byte order mark, so an export writes the file back byte for byte. A file that starts with one is sent once more on the next import, and the new memory replaces the one sent without it.
- b57ff69: Add keywords, homepage and issue tracker links, so the packages can be found on npm and PyPI.
- Updated dependencies [b57ff69]
- Updated dependencies [2f4708d]
  - @metaphorlabs/sdk@0.2.0
