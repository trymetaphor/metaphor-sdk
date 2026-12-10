# Plugin core

What Metaphor's plugins for Cursor, OpenCode and Codex share beyond capture, which lives in the Claude Code plugin's core:

- `recall`: recall before a prompt, under a deadline, with its cache, and the block a host adds to the prompt.
- `refresh`: renewing recall's sign-in in a detached process, under recall's own lock.
- `recall-command`: recall's controls, `recall [status | on | allow | off]`.
- `session-context`: what the agent is told when a session starts.
- `data-dir`: the plugin's data folder, for a host that gives its plugins none.
- `args`: reading the person's words after the flags.

It is not published. Each plugin bundles what it uses into its own `dist/`, so an install carries no more of it than that plugin needs. A Claude Code install is a git checkout of its own folder, so this code sits outside it.
