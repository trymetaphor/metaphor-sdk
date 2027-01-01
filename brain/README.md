# @metaphorlabs/brain

Imports a folder of markdown into your Metaphor space, one memory per file, and writes an export back out as a folder of markdown in git. Run an import again and it sends only what changed: a changed file replaces its memory, and a deleted file's memory is forgotten.

## Use

```sh
export METAPHOR_API_KEY=...   # your API key
npx @metaphorlabs/brain import ./docs
```

The key is read from `METAPHOR_API_KEY` alone, never from the command line, where the shell's history would keep it.

| Option             | What it does                                                                                           |
| ------------------ | ------------------------------------------------------------------------------------------------------ |
| `--file <path>`    | Also imports this file, by its path inside the folder. Repeatable.                                     |
| `--source <name>`  | The source the memories are written under. Defaults to `brain`.                                        |
| `--project`        | Writes to `team`, a project's shared space, with a key held to that project. Shared spaces come later. |
| `--space <id>`     | The space to write to. Defaults to `personal`.                                                         |
| `--user <id>`      | The user to act for, with a key of your own server. Those keys come later.                             |
| `--base-url <url>` | The API's address.                                                                                     |
| `--dry-run`        | Says what an import would do, and sends none of your files.                                            |

## What it imports

- Every `.md` and `.mdx` file in the folder, and the files you name with `--file`.
- Not what `.gitignore` names, nor what a `.metaphorignore` at the folder's top names, in the same patterns. Naming such a file with `--file` is an error.
- In a repo, what its `.git/info/exclude` and the ignore file in your git settings name is left out too. Your `mailmap.file` applies as well, and no other git setting does.
- Never `.git`, `node_modules`, a link or a file reached through one, a file over 1 MiB, a file that isn't UTF-8 text, or a named file that holds credentials, such as `.env` or `*.pem`.

## What a memory holds

Each memory starts with the file's path and, in a git repository, its authors' names, never their emails:

```text
File: docs/onboarding.md
Written by Ana Lopez, Sam Okafor

<the file, as it is>
```

A file longer than one memory holds (32,000 characters) is split at its headings, and each part after the first repeats the file's title. Files are written oldest first, by their last commit.

## How a run works

1. It lists the files and reads them.
2. It writes each new or changed file, keeping at most 900 writes waiting at once. A changed file is sent as its memories' next version, and the API forgets the version before once the new one is written.
3. It reads each memory back, so a file counts as written only once the space holds it.
4. It forgets the memories of files that were deleted, and parts a file no longer has.
5. It reports what was written, replaced, left unchanged, left out and forgotten.

An import replaces and forgets only memories its own folder's record names. Two folders can each have a `CLAUDE.md`, so where the space already has a memory for a path the record doesn't name, that memory stays. If it says the same, nothing is sent. If not, the file is written beside it, and the report says how many files that was.

If two folders hold the same words at the same path, they share one memory. When one changes, import the other again.

When a file is new, an import first reads the list of your memories to see what is there, which needs `memories:read`. If it can't, it stops before it changes anything. `--dry-run` reads the same list. If it can't, it says how many files it couldn't check and ends with exit code 3.

**Importing more than one folder?** Give each its own `--source`, such as `--source website`, to tell their memories apart. An export still has one place for each path: the newest file goes there, and the others go in the monthly logs. Two folders first imported with 0.2.0 may still share a memory where they hold the same file, and a `--source` of its own parts them.

A forget counts toward the space's 200 an hour. Past that, the rest wait for the next run, and the report says how many.

Where the API asks a write to wait, the run waits up to 60 seconds and sends it again. A longer wait, or `allowance-reached` at the plan's monthly limit, stops that file alone: the report lists it with the time the API gave, the rest of the run goes on, and the next run sends it again.

Each memory's source ID is made from hashes of the file's path, its content and a random tag the folder's record keeps, so no path or name is sent as an ID, and no two folders make the same one. Each version of a memory gets a new memory ID; the run reads it from the API's answer. Where the API does not replace yet and answers `conflict`, the changed file is written under new source IDs, and its old memories are forgotten only once the new ones are written.

## The record it keeps

The run keeps a record in `.metaphor/brain.json` inside the folder: hashes of paths and content, and the memories' IDs, never content or paths. Only you can read it, and `.metaphor/.gitignore` keeps it out of git. Keep it. Without it, as on a second computer, an import can't tell your memories from another folder's: it writes changed files beside their old versions, and the old ones stay until you forget them. A folder copied with its `.metaphor` counts as the same folder, so delete `.metaphor` from the copy before you import it.

One run holds the folder at a time. If a run was killed and none is running, delete `.metaphor/brain.lock`.

## Export

Download a project's export, or your account's, from the console, then:

```sh
npx @metaphorlabs/brain export ./acme-export.jsonl ./acme-brain
```

Export reads the file alone. It needs no key and sends nothing.

- **A memory an import wrote goes back to its file**, at the path its `File:` line names, without the header lines. A split file's parts are joined in order. So a folder imported and exported again matches what was imported.
- **Every other memory goes in `memories/<source>/<YYYY-MM>.md`.** Each is one section, newest first, with its time, the agent that wrote it when the export names one, and its words. The export names no person, so neither does the folder.
- **The folder is committed to git**, so each export is a diff against the last. The commit's author is `metaphor-brain`, never you.

The folder must be new, empty, or one an earlier export wrote, which it marks in `.metaphor/brain-export.json`. Each export takes the place of the last, so a memory forgotten since then leaves the folder. Keep the export file outside it.

**An export deletes only what git has.** A file that is already as the export writes it stays. Any other goes only if the folder's last commit has exactly what it holds, and git can read that back whole. If there is a file that is neither, new or edited or staged, the export stops, names it and changes nothing. Commit it, or move it out of the folder, then export again. Don't edit the folder while an export runs.

If an export is stopped part way, run it again with the same file and it finishes. With another file it may first ask you to commit what the stopped one wrote.

| Option      | What it does                                                                              |
| ----------- | ----------------------------------------------------------------------------------------- |
| `--partial` | Writes an export that holds part of the project. Without it, a partial export is refused. |

### What it never writes

A `File:` path comes from the server, so export writes it only when it is a plain path inside the folder. It refuses an absolute path, `.` or `..`, a backslash, a control character, a name over 255 bytes, a path too long for the folder, a name starting `.git` or named `.metaphor`, and a path in `memories/`. It also refuses a path that another file already takes, matched in any case and Unicode form, as macOS matches them. A memory refused a path stays in the log, so the export drops nothing. So do earlier versions of a file and a split file missing a part.

Files are made new, never through a link, in folders the export makes itself. The export commits only to a `.git` as `git init` and commits leave it: one holding a link, an attributes file, the name of another repo or a setting `git init` doesn't write is refused. So is one in the middle of a merge or a rebase. Errors name a line of the file, never what a memory says.

A business exports once a minute. If the file you downloaded holds that refusal instead of an export, the command says so: download it again after a minute.

## License

Apache-2.0
