# Metaphor setup

One command adds Metaphor's MCP server to the coding agents you already use: Claude Code, Codex, Cursor, OpenCode, VS Code, Windsurf and Gemini CLI.

```sh
npx @metaphorlabs/setup
```

It finds the agents on your machine, shows every change it will make, and asks once before making them. Then it tells you how to sign in to Metaphor in each agent.

## What it changes

| Agent       | How                                                                                           |
| ----------- | --------------------------------------------------------------------------------------------- |
| Claude Code | Runs `claude mcp add --transport http --scope user metaphor <address>`                        |
| Codex       | Runs `codex mcp add metaphor --url <address>`, which then signs in                            |
| Cursor      | Adds `metaphor` to `~/.cursor/mcp.json`                                                       |
| OpenCode    | Adds `metaphor` to its settings in `~/.config/opencode`                                       |
| VS Code     | Adds `metaphor` to `~/.copilot/mcp-config.json`, which VS Code's Copilot and Copilot CLI read |
| Windsurf    | Adds `metaphor` to `~/.config/devin/mcp_config.json` (`%APPDATA%\devin` on Windows)           |
| Gemini CLI  | Adds `metaphor` to `~/.gemini/settings.json`                                                  |

For a settings file, you see a diff first. Other values in the diff are masked, so a key in another server's settings never reaches your terminal. Comments, order and indentation in the file stay as they were.

If Metaphor is already set up at the same address, setup leaves that agent alone. If Metaphor's Claude Code plugin is on, Claude Code already has the server, so setup skips it.

## Taking it out

```sh
npx @metaphorlabs/setup --remove
```

This takes out the `metaphor` entry setup added, and nothing else, with the same preview and question. It also looks in the settings of agents it doesn't find, since an entry can outlive its agent. For Claude Code and Codex it runs their own `mcp remove`; for Codex it runs `codex mcp logout metaphor` first, so Codex's stored sign-in goes too. If Metaphor's Claude Code plugin brings the server, remove the plugin in `/plugin`.

Setup keeps no backup file. It writes each file in one step, refuses to write over a file that changed after you saw the diff, and `--remove` undoes exactly what it added.

## What it never does

- Write a key, a token or a header. Each agent signs in to Metaphor itself, with OAuth.
- Write to a project's settings, which you might commit. It changes only your own settings, in your home folder.
- Change any other server or setting.
- Make a network request. Codex's own command signs in once it has added the server.

## Options

| Option         | What it does                                                                                                                |
| -------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `--agent <id>` | Set up only this agent: `claude-code`, `codex`, `cursor`, `opencode`, `vscode`, `windsurf` or `gemini`. Repeat it for more. |
| `--remove`     | Take Metaphor's server out instead.                                                                                         |
| `--dry-run`    | Show the changes and make none.                                                                                             |
| `-y`, `--yes`  | Make the changes without asking. Needed where there is no terminal to ask in.                                               |
| `-h`, `--help` | Show the options.                                                                                                           |

It exits 0 when everything worked or there was nothing to do, including nothing to remove, 1 when an agent failed, needs adding by hand, or you said no, and 2 for an unknown option.

On Windows, setup edits the settings files and prints the Claude Code and Codex commands for you to run.

## Any other agent

Add a remote MCP server named `metaphor` at `https://mcp.metaphorlabs.io/mcp`. It signs in with OAuth, so it needs no key.
