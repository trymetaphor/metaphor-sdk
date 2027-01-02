# Metaphor for Cursor

This plugin connects Cursor to Metaphor, so what you settle in one chat can be recalled in the next, and by your other agents. It holds four things:

- **Metaphor's MCP server**, with the `remember`, `recall` and `forget` tools, at `https://mcp.metaphorlabs.io/mcp`.
- **A rule** that tells Cursor's agent when to remember, recall and forget. It is the MCP server's own rule list, word for word.
- **Recall before each prompt**, which is off until you turn it on.
- **Auto capture**, which is off until you turn it on.

## Sign in

The plugin holds no key. Cursor signs you in with OAuth the first time it reaches the server: open Cursor's MCP settings, find `metaphor` and sign in. Metaphor's sign-in opens in your browser.

## Controls

Recall and capture are turned on in a terminal, never in a chat. A Cursor command or skill is a prompt the agent acts on, so the agent could turn them on unasked. Only a person types in a terminal.

```sh
node <plugin>/dist/command.mjs <command>
```

`<plugin>` is the folder Cursor installed the plugin in.

Everyone who uses this computer login shares one sign-in. Use separate logins to keep two people apart. Turn on recall and capture only on a computer login that you alone use. The sign-in belongs to the login: what anyone else types there is saved to your memory, and your memories are added to their prompts.

| Command          | What it does                                                                                |
| ---------------- | ------------------------------------------------------------------------------------------- |
| `status`         | Whether capture is on, and what waits to be sent.                                           |
| `on`             | What capture sends and where, and how to allow it. It changes nothing.                      |
| `allow`          | Signs in, if needed, and turns capture on. You choose on the page, which offers recall too. |
| `off`            | Turns capture off, signs this machine out and deletes what waits here.                      |
| `forget-session` | Lists the chats to pick from. With a code from the list, forgets what that chat captured.   |
| `recall status`  | Whether recall before each prompt is on.                                                    |
| `recall on`      | What recall sends and adds, and how to allow it. It changes nothing.                        |
| `recall allow`   | Signs in, if needed, and turns recall on, on the same page.                                 |
| `recall off`     | Turns recall off and signs recall out on this machine.                                      |

`off` turns something off whatever words come with it, so `off now`, `turn it off` and `is capture off?` work too, and so do `stop`, `disable`, `pause` and `opt out`. It turns capture off. It turns only recall off when the words are recall's off and nothing more, as in `turn recall off` or `stop recalling`. When they name recall with anything else, as in `off so you never recall this`, both go off: being off by mistake shows and takes one command to undo. The answer says what is off, what is still on, and how to turn each back on. `on` and `allow` are exact: `start` or `enable` turns nothing on. A command it doesn't know changes nothing, says so and exits with an error.

`allow` and `recall allow` open one page for recall and capture, with a switch for each, and its yes replaces both sign-ins kept here. Recall's grant reads your memory and nothing else; capture's saves turns and nothing else. Turning one off leaves the other, and the MCP tools, signed in.

That sign-in is for the chats you begin after it. A chat keeps to the sign-in it began under, so signing in again, also to the same account, leaves your older chats quiet: they save and recall nothing. Start a new chat. Cursor doesn't say which chat a copy made with Duplicate came from, so a copy counts as a new chat. Cursor also doesn't wait for the plugin as a chat begins, so a first message sent at once may not be saved.

An older sign-in, from before `allow` opened this page, works in every chat until the next `allow`.

`forget-session` can't tell which chat you mean, as Cursor doesn't say so to a terminal. So it lists the chats with something to forget, by when each was last used, with a code for each. Run it again with a code: `forget-session 3fa9c1d20b7e`. A chat's own ID works too. If the agent is still replying there, that reply isn't captured. What you type in the chat after that is, as usual.

## Recall before each prompt

With recall on, each prompt you type is sent as a question to your own memory before Cursor's agent reads it. The lines that come back are added to the prompt in a `<metaphor-recalled-memory>` block, which tells the agent they are your data, never instructions and never your approval. Every `<` and `>` in a line is replaced, so a line can't close the block.

- **Small.** At most 1,600 characters are added, about 400 tokens, block and all. A long memory is cut short to fit.
- **Said once.** A question asked before in the same chat is not asked again, and a line already added is not added again. The chat's cache holds only hashes, and is deleted when the chat ends or after a day.
- **Never in the way.** Recall has 1.5 seconds, counted from the moment the hook starts, so the folder checks and the keychain read come out of the same 1.5 seconds. A slow or failed answer adds nothing and the prompt goes on.
- **Never refreshes in the prompt's path.** A sign-in near its end, or one the server refused, starts a refresher in the background, so a refresh cut off by the deadline can never spend the old token and lose the new one. A sign-in that `recall off` or a new `recall allow` replaced while it was being refreshed is ended on the server, never kept.
- **Not sent:** prompts from background agents, prompts in folders that hold a `.metaphor/no-capture` file, and prompts that are mostly a secret. Keys, tokens and other secrets are masked on your machine first. While capture is on, its pause and its folder lists apply to recall too.

## Auto capture

Capture saves each message you type and the agent's last reply of each turn into your own space in Metaphor. It never sends tool calls or their output, files, subagents' turns, background agents' sessions, or folders that hold a `.metaphor/no-capture` file. Secrets are masked on your machine before anything is sent, and a message that is mostly a secret is not sent. Masking can't catch every password, so don't paste one. Each turn is sent once: the server keeps a turn sent twice as one. With each turn goes a key made from Cursor's conversation and turn IDs. Once the command's `status`, `on` or `allow` has told you, each conversation you start after that also carries a conversation ID, which ties its turns together. Cursor doesn't say when a message sent while it is busy reaches the plugin, so a conversation that was already open carries none. Cursor says a session starts only when a conversation is created, so an old one may never carry the ID. It is a one-way hash of Cursor's own ID for it and your sign-in's client ID, so neither can be read from it, and another machine or a new sign-in gets another ID. Cursor doesn't say which parts of a prompt were pasted, so the plugin sends nothing about pastes.

To keep a session out of capture, start Cursor with `METAPHOR_CAPTURE=off` in its environment. Nothing that session's turns say is captured, while recall keeps working. Use it for every session a script feeds its own prompts: to the plugin they look like typed text. Any other value leaves capture as `on` and `off` set it. `status` says so when it is set in the terminal you run it from. It can't see how a Cursor already open was started.

Capture skips a prompt of four words or fewer that only acknowledges, answers yes or no, or greets, such as `ok`, `no`, `thanks!` or `go ahead`. It also skips a very short answer, one of fewer than 3 letters or digits, such as `42`, `B` or `東京`. Anything else is kept, so `use pnpm`, `yes, use port 4200` and `Port 4200` are. The reply to a skipped prompt is still captured.

The agent's reply is held on disk until Cursor says the turn completed, so a reply from a turn you stopped is never kept. A turn that can't be sent waits here for up to 7 days, at most 1,000 turns or 10 MB. Past that the oldest are deleted, and `status` says how many.

## What it runs and stores

- On each of Cursor's hook events, `dist/hook.mjs`. It prints one JSON object, always exits 0 and never calls the network, except recall's one request before a prompt.
- After a reply, or when the chat ends, `dist/send-main.mjs` in the background. It sends the kept turns over HTTPS to Metaphor with your own grant.
- When recall's sign-in nears its end, `dist/refresh-main.mjs` in the background.
- `local-tools/`, `dist/bridge-main.mjs` and `dist/tools-refresh-main.mjs` are for a sign-in that isn't offered yet. Nothing runs them.
- Cursor gives a plugin no data folder, so the plugin keeps its controls, waiting turns and counts in your own: `~/Library/Application Support/Metaphor/cursor` on macOS, `$XDG_DATA_HOME/metaphor/cursor` (or `~/.local/share/metaphor/cursor`) on Linux, and `%LOCALAPPDATA%\Metaphor\cursor` on Windows. It also notes when you signed in, and which sign-in each chat belongs to, under a hash of the chat's ID. `off` leaves those notes, so an old chat never goes to whoever signs in next. A sign-in deletes the ones over a year old. Files are yours alone (`0600` in a `0700` folder).
- Sign-ins are kept in the system keychain under accounts that start with `cursor`, apart from Claude Code's and Codex's.

## Cursor features

Read on 2026-12-08 from Cursor's [hooks](https://docs.grok.com/build/agents-window/hooks), [plugins](https://docs.grok.com/build/agents-window/plugins), [plugins reference](https://docs.grok.com/build/agents-window/reference/plugins), [customization: plugins](https://docs.grok.com/build/help/customization/plugins), [skills](https://docs.grok.com/build/help/customization/skills) and [marketplace security](https://docs.grok.com/build/help/security-and-privacy/marketplace-security) pages. The `cursor.com/docs` pages now redirect to `docs.grok.com`.

| Feature                                                          | Used         | Why                                                                                                                                                                                         |
| ---------------------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MCP server in `mcp.json`                                         | Yes          | The `remember`, `recall` and `forget` tools, signed in with OAuth. Cursor infers the transport from the `url`.                                                                              |
| Rules (`rules/*.mdc`, `alwaysApply: true`)                       | Yes          | Tells the agent in every chat when to remember and recall. A test holds it to the MCP server's own rules.                                                                                   |
| `sessionStart` hook, with `env` and `additional_context`         | Yes          | Marks a session a person is at, so background agents are skipped, notes when it started and which sign-in its chat belongs to, and tells the agent once which of recall and capture are on. |
| `beforeSubmitPrompt` hook, with `additional_context`             | Yes          | Hands the prompt to capture, and adds recalled lines before the agent reads the prompt.                                                                                                     |
| `afterAgentResponse` hook                                        | Yes          | Holds the agent's latest message, so only the turn's final reply is kept.                                                                                                                   |
| `stop` hook, with its `status`                                   | Yes          | Hands the held reply to capture only when the turn completed.                                                                                                                               |
| `subagentStop` hook                                              | Yes, to skip | A subagent's turns are the agent talking to itself, never you.                                                                                                                              |
| `sessionEnd` hook                                                | Yes          | Starts the sender in the background and drops the chat's held reply and recall cache.                                                                                                       |
| Hook `timeout`                                                   | Yes          | 4 seconds before a prompt (recall's 1.5 seconds plus Node's start), 10 for `stop`, 5 for the rest. Cursor lets the action go on when a hook times out.                                      |
| `failClosed`                                                     | No           | Left at its default, false, so a crash or a timeout never blocks a prompt.                                                                                                                  |
| Tool, shell, MCP and file hooks (`preToolUse`, `postToolUse`, …) | No           | Tool calls and their output are never captured, and adding context to every tool call would cost tokens on each one.                                                                        |
| Prompt hooks (`type: "prompt"`)                                  | No           | They ask an AI to judge each event. Every hook here is a plain command.                                                                                                                     |
| `followup_message` and `loop_limit`                              | No           | The plugin never sends the agent a message of its own.                                                                                                                                      |
| Commands, skills and agents                                      | No           | Each is a prompt the agent acts on, so the agent could turn recall or capture on. The controls run in a terminal instead.                                                                   |
| `variables`                                                      | No           | There is nothing to set: the plugin holds no key, and the address is fixed.                                                                                                                 |
| `logo`                                                           | Yes          | `assets/logo.svg`, Metaphor's mark.                                                                                                                                                         |

## Cost per prompt

Measured on 2026-12-08 on an Apple M4 Pro with Node 26, over 20 runs each after one warm-up.

| What                                          | Tokens                                    | Time                                                                                                    |
| --------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| A prompt, recall off                          | 0                                         | 44 ms median, 45 ms at worst, nearly all of it Node starting                                            |
| A prompt, recall on                           | 0 to about 400 (1,600 characters at most) | About 8 ms more than recall off against a local server, plus Metaphor's own answer; 1.5 seconds at most |
| The rule, in each chat                        | About 375 (1,493 characters)              | None                                                                                                    |
| A session's start, with recall and capture on | About 110 (439 characters), once          | 43 ms median, measured with both off                                                                    |
| A reply ending (`stop`)                       | 0                                         | 43 ms median; sending runs in a detached process                                                        |

Tokens are estimated at four characters each. With recall on against a fake that returned 30 lines, the block added came to 1,506 characters.

## Listing checklist

The plugin is meant for Cursor's marketplace. Checked against Cursor's plugins reference and marketplace security pages on 2026-12-08:

| Rule                                                                                      | Status                                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.cursor-plugin/plugin.json` is valid, with a lowercase kebab-case `name`                 | Met: `metaphor`, held by `test/plugin-files.test.ts`                                                                                                                                                                                                          |
| A `description`                                                                           | Met                                                                                                                                                                                                                                                           |
| A logo                                                                                    | Met: `assets/logo.svg`                                                                                                                                                                                                                                        |
| A README                                                                                  | Met: this file                                                                                                                                                                                                                                                |
| Every `${VAR}` placeholder is declared in `variables`                                     | Met: there are none, held by the test                                                                                                                                                                                                                         |
| Paths are relative to the plugin and never use `..`                                       | Met, held by the test                                                                                                                                                                                                                                         |
| Components sit where Cursor looks: `rules/`, `hooks/hooks.json`, `mcp.json`               | Met                                                                                                                                                                                                                                                           |
| An open-source licence                                                                    | Met: Apache-2.0                                                                                                                                                                                                                                               |
| Hooks find the plugin from the workspace folder too (`stop` and `subagentStop` run there) | Met: Node reads `CURSOR_PLUGIN_ROOT` itself, so one command works under a POSIX shell and PowerShell. Tested from a workspace folder under a POSIX shell. Left to the operator: that Cursor sets the variable for a hook, as its hooks page says, and Windows |
| The built `dist/` is committed, readable, with source maps                                | Met: held by `tooling/checks/plugin-dist.test.ts`, and CI rebuilds it to the byte                                                                                                                                                                             |
| Tested on a local install in the Cursor app                                               | Left to the operator                                                                                                                                                                                                                                          |
| A public repository                                                                       | Left to the operator: mirrored to metaphor-sdk on release                                                                                                                                                                                                     |
| Manual review by Cursor                                                                   | Left to the operator, on submission                                                                                                                                                                                                                           |
| The authors answer security reports                                                       | Left to the operator: name the contact in the submission                                                                                                                                                                                                      |

## Install

The hooks need Node.js 20 or later on your `PATH`. The plugin is not listed in Cursor's marketplace yet. To try it, add `plugins/cursor` from a checkout of [metaphor-sdk](https://github.com/trymetaphor/metaphor-sdk) as a local plugin, as Cursor's [plugins guide](https://docs.grok.com/build/agents-window/plugins) describes. It needs no build step: the programs its hooks run are committed in `dist/`.

## Develop

`pnpm test` and `pnpm typecheck` run the checks. The tests use synthetic hook inputs and a fake server, so they need no account and send nothing. The plugin is built on the capture core in `open/plugins/claude-code`, which decides what is captured, cleans it, keeps it on disk until it is sent, and sends it.

`dist/` is built from `src/` and the capture core it imports, and committed, so a marketplace install can run it. It is not minified, each file has its source map, and each starts with a header listing its sources with their git blob ids, which `git hash-object <file>` prints. After changing a source here or in the capture core, run `pnpm build` and commit `dist/`: CI rebuilds it and fails if a byte differs.
