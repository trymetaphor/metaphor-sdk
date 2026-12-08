# Metaphor for Claude Code

This plugin connects Claude Code to Metaphor, so what you settle in one session can be recalled in the next, and by your other agents. It holds two things:

- **Metaphor's MCP server**, with the `remember`, `recall` and `forget` tools, at `https://mcp.metaphorlabs.io/mcp`.
- **Automatic capture**, which is off until you turn it on.

## Sign in

The plugin holds no key. Claude Code signs you in with OAuth the first time it reaches the server:

1. Run `/mcp` in a session.
2. Choose `plugin:metaphor:metaphor` and sign in. Metaphor's sign-in opens in your browser.

If you added Metaphor before with `claude mcp add`, remove that server so its tools aren't listed twice:

```sh
claude mcp remove --scope user metaphor
```

## Automatic capture

Capture saves each message you type and Claude's last reply of each turn into your own space in Metaphor. It never sends tool calls or their output, files, subagents, sessions with no one at the keyboard, folders that hold a `.metaphor/no-capture` file, or turns of another agent, such as Grok Build or Cursor, that runs Claude Code's plugins. Secrets are masked on your machine before anything is sent, and a message that is mostly a secret is not sent.

Installing the plugin captures nothing. Only you can turn it on, with `/metaphor:capture`:

| Command          | What it does                                                                                                    |
| ---------------- | --------------------------------------------------------------------------------------------------------------- |
| `status`         | Whether capture is on, and what waits to be sent.                                                               |
| `on`             | What capture sends and where, and how to allow it. It changes nothing.                                          |
| `allow`          | Signs in, if needed, and turns capture on.                                                                      |
| `off`            | Turns capture off, takes back turns sent but not yet saved, signs this machine out and deletes what waits here. |
| `forget-session` | Forgets what this session captured.                                                                             |

Capture signs in on its own, with a grant that allows capture and nothing else. Turning it off revokes that grant and leaves the MCP tools signed in.

## Install

The plugin is not listed in a marketplace yet. To try it, load it from a checkout of [metaphor-sdk](https://github.com/trymetaphor/metaphor-sdk):

```sh
claude --plugin-dir plugins/claude-code
```

It needs no build step: the programs its hooks run are committed in `dist/`.

## Develop

`pnpm test` and `pnpm typecheck` run the checks. The tests use a fake server, so they need no account and send nothing.

`dist/` is built from `src/` and committed, so a marketplace install can run it. It is not minified, each file has its source map, and each starts with a header listing its sources with their git blob ids, which `git hash-object <file>` prints. After changing a source, run `pnpm build` and commit `dist/`: CI rebuilds it and fails if a byte differs.
