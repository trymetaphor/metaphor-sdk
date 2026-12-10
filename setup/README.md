# Metaphor setup

One command adds Metaphor's MCP server to the coding agents you already use: Claude Code, Codex, Cursor and OpenCode.

```sh
npx @metaphorlabs/setup
```

It finds the agents on your machine, shows every change it will make, and asks once before making them. Then it tells you how to sign in to Metaphor in each agent.

## What it changes

| Agent       | How                                                                    |
| ----------- | ---------------------------------------------------------------------- |
| Claude Code | Runs `claude mcp add --transport http --scope user metaphor <address>` |
| Codex       | Runs `codex mcp add metaphor --url <address>`, which then signs in     |
| Cursor      | Adds `metaphor` to `~/.cursor/mcp.json`                                |
| OpenCode    | Adds `metaphor` to its settings in `~/.config/opencode`                |

For a settings file, you see a diff first. Other values in the diff are masked, so a key in another server's settings never reaches your terminal. Comments, order and indentation in the file stay as they were.

If Metaphor is already set up at the same address, setup leaves that agent alone. If Metaphor's Claude Code plugin is on, Claude Code already has the server, so setup skips it.

## What it never does

- Write a key, a token or a header. Each agent signs in to Metaphor itself, with OAuth.
- Write to a project's settings, which you might commit. It changes only your own settings, in your home folder.
- Change any other server or setting.
- Make a network request. Codex's own command signs in once it has added the server.

## Options

| Option         | What it does                                                                                |
| -------------- | ------------------------------------------------------------------------------------------- |
| `--agent <id>` | Set up only this agent: `claude-code`, `codex`, `cursor` or `opencode`. Repeat it for more. |
| `--dry-run`    | Show the changes and make none.                                                             |
| `-y`, `--yes`  | Make the changes without asking. Needed where there is no terminal to ask in.               |
| `-h`, `--help` | Show the options.                                                                           |

It exits 0 when everything worked or there was nothing to do, 1 when an agent failed, needs adding by hand, or you said no, and 2 for an unknown option.

On Windows, setup edits the settings files and prints the Claude Code and Codex commands for you to run.

## Any other agent

Add a remote MCP server named `metaphor` at `https://mcp.metaphorlabs.io/mcp`. It signs in with OAuth, so it needs no key.
