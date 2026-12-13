# @metaphorlabs/brain

## 0.1.0

### Minor Changes

- 676df68: `metaphor-brain export <export.jsonl> <folder>` writes a project's or an account's export as a folder of markdown and commits it to git. A memory an import wrote goes back to its file; every other memory goes in `memories/<source>/<YYYY-MM>.md`.

### Patch Changes

- 1da33c1: `metaphor-brain import` keeps a file's UTF-8 byte order mark, so an export writes the file back byte for byte. A file that starts with one is sent once more on the next import, and the new memory replaces the one sent without it.
- b57ff69: Add keywords, homepage and issue tracker links, so the packages can be found on npm and PyPI.
- Updated dependencies [b57ff69]
- Updated dependencies [2f4708d]
  - @metaphorlabs/sdk@0.2.0
