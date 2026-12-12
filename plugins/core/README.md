# Plugin core

This package holds no code of its own. The recall code now lives in the Claude Code plugin, in `open/plugins/claude-code/src`; change it there. Each file here only re-exports one module from that folder, so the plugins for Cursor, OpenCode and Codex keep their imports:

- `recall`: recall before a prompt, under a deadline, with its cache, and the block a host adds to the prompt.
- `refresh`: renewing recall's sign-in in a detached process, under recall's own lock.
- `recall-command`: recall's controls, `recall [status | on | allow | off]`.
- `session-context`: what the agent is told when a session starts.
- `data-dir`: the plugin's data folder, for a host that gives its plugins none.
- `args`: reading the person's words after the flags.

It is not published. Each plugin bundles what it uses into its own `dist/`.
