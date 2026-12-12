# Plugin core

The recall code the plugins for Cursor, OpenCode and Codex use. It now lives in the Claude Code plugin (`open/plugins/claude-code/src`), so Claude Code can use it too. Each file here re-exports one module from there, so the other plugins keep their imports:

- `recall`: recall before a prompt, under a deadline, with its cache, and the block a host adds to the prompt.
- `refresh`: renewing recall's sign-in in a detached process, under recall's own lock.
- `recall-command`: recall's controls, `recall [status | on | allow | off]`.
- `session-context`: what the agent is told when a session starts.
- `data-dir`: the plugin's data folder, for a host that gives its plugins none.
- `args`: reading the person's words after the flags.

It is not published. Each plugin bundles what it uses into its own `dist/`.
