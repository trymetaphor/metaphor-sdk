# @metaphorlabs/brain

Imports a folder of markdown into your Metaphor space, one memory per file. Run it again and it sends only what changed: a changed file replaces its memory, and a deleted file's memory is forgotten.

## Use

```sh
export METAPHOR_API_KEY=...   # your API key
npx metaphor-brain import ./docs
```

The key is read from `METAPHOR_API_KEY` alone, never from the command line, where the shell's history would keep it.

| Option             | What it does                                                       |
| ------------------ | ------------------------------------------------------------------ |
| `--file <path>`    | Also imports this file, by its path inside the folder. Repeatable. |
| `--source <name>`  | The source the memories are written under. Defaults to `brain`.    |
| `--space <id>`     | The space to write to. Defaults to `personal`.                     |
| `--user <id>`      | The user to act for, with a key of your own server.                |
| `--base-url <url>` | The API's address.                                                 |
| `--dry-run`        | Says what an import would do, and sends nothing.                   |

## What it imports

- Every `.md` and `.mdx` file in the folder, and the files you name with `--file`.
- Not what `.gitignore` names, nor what a `.metaphorignore` at the folder's top names, in the same patterns. Naming such a file with `--file` is an error.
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
2. It writes each new or changed file, keeping at most 900 writes waiting at once.
3. It reads each memory back, so a file counts as written only once the space holds it.
4. It forgets the memories of files that changed or were deleted, once their new version is in.
5. It reports what was written, left unchanged, left out and forgotten.

A forget counts toward the space's 200 an hour. Past that, the rest wait for the next run, and the report says how many.

Each memory's source ID is a hash of the file's path and its content, so no path or name is sent as an ID. A changed file is written under a new ID, because the API never writes over a memory, and its old memories are then forgotten.

## The record it keeps

The run keeps a record in `.metaphor/brain.json` inside the folder: hashes of paths and content, and the memories' IDs, never content or paths. Only you can read it, and `.metaphor/.gitignore` keeps it out of git. Keep it. Without it, a run finds each file's current memories again, but not those of its earlier versions, which stay until you forget them.

One run holds the folder at a time. If a run was killed and none is running, delete `.metaphor/brain.lock`.

## License

Apache-2.0
