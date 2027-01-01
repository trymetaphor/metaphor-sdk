# @metaphorlabs/brain

## 0.2.1

### Patch Changes

- `metaphor-brain export` reads an account's export that holds the calls made to its spaces, and leaves them out of the folder. Before, one such line refused the whole file.
- Exports stop at files you haven't committed. `metaphor-brain export` names each file that is neither in the folder's last commit nor in the export, and changes nothing until you commit it or move it away. A file counts as committed only if git can give it back whole. An export stopped part way is finished by running it again. An export commits what it wrote and nothing else, so the importer's record leaves the next commit. An import stops where part of a repo's history is missing, and says so.

  Imports replace and forget only what the folder's own record names. Two folders with a file at the same path, such as `CLAUDE.md`, now keep a memory each, unless they hold the same words. The report and `--dry-run` say how many files that was, and `--source` tells folders apart. Importing an export's folder sends nothing until you change a file. Without the record, as on a second computer, a changed file's old memory stays beside the new one.

  A folder's first import now needs `memories:read` before it sends anything. `--dry-run` reads your memories too, and ends with exit code 3 when it can't.
- The README, `--help` and the `--project` error say that shared spaces and server keys, which `--project` and `--user` need, come later.
- The README runs the command by the package's full name, `npx @metaphorlabs/brain`.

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
