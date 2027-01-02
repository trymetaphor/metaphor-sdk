# Metaphor for Claude Code

This plugin connects Claude Code to Metaphor, so what you settle in one session can be recalled in the next, and by your other agents. It holds two things:

- **Metaphor's MCP server**, with the `remember`, `recall` and `forget` tools, at `https://mcp.metaphorlabs.io/mcp`.
- **Auto capture and auto recall**, which are off until you allow them.

## Install

In Claude Code 2.1.275 or later, one command adds Metaphor's marketplace and installs the plugin:

```text
/plugin install metaphor --marketplace trymetaphor/metaphor-sdk
```

In an older version, add the marketplace first:

```text
/plugin marketplace add trymetaphor/metaphor-sdk
/plugin install metaphor@metaphor
```

To try a checkout of [metaphor-sdk](https://github.com/trymetaphor/metaphor-sdk) instead, run `claude --plugin-dir plugins/claude-code`. It needs no build step: the programs its hooks run are committed in `dist/`.

## Sign in

The plugin holds no key. You sign in with OAuth, on Metaphor's page in your browser.

**On a Mac**, run `/metaphor:setup` in a session. Installing turns nothing on. `/metaphor:setup` opens one page. Choose there whether Metaphor saves and recalls by itself, then select **Allow**. Restart any other Claude Code window that is open: until then it recalls and saves nothing. `/metaphor:setup off` turns saving and recall off and ends the sign-in setup made. If you signed in through `/mcp` before, it says how to end that one.

**On Windows and Linux**, Claude Code signs you in:

1. Run `/mcp` in a session.
2. Choose `plugin:metaphor:metaphor` and sign in.
3. To turn on saving and recall, see [Auto capture](#auto-capture) and [Recall before each prompt](#recall-before-each-prompt).

Everyone who uses this computer login and config folder shares one sign-in. Use separate logins to keep two people apart. If you do share one, start a new chat after changing accounts. On a Mac, an old chat you open again saves to whoever is signed in now and recalls from their memory, even if another person began it. On Windows and Linux, [Auto capture](#auto-capture) says which chats do.

If you added Metaphor before with `claude mcp add`, remove that server. Claude Code uses it in place of the plugin's:

```sh
claude mcp remove --scope user metaphor
```

## Examples

Once you're signed in, ask in your own words. Claude calls Metaphor's tools when the answer could depend on something said before.

- "Remember that we deploy the API on Tuesdays and never on Fridays."
- "What did we decide about the retry limit for the billing webhooks?"
- "Forget what you remembered about my old phone number."

## Auto capture

Capture saves each message you type and Claude's last reply of each turn into your own space in Metaphor. Messages from another session, and Claude's replies to them, aren't saved. It never sends tool calls or their output, files, subagents, sessions with no one at the keyboard, folders that hold a `.metaphor/no-capture` file, or turns of another agent, such as Grok Build or Cursor, that runs Claude Code's plugins. Secrets are masked on your machine before anything is sent, and a message that is mostly a secret is not sent. Masking can't catch every password, so don't paste one.

Installing the plugin captures nothing. Only you can turn it on, with `/metaphor:setup` on a Mac, or with `/metaphor:capture`:

| Command          | What it does                                                                                                    |
| ---------------- | --------------------------------------------------------------------------------------------------------------- |
| `status`         | Whether capture is on, and what waits to be sent.                                                               |
| `on`             | What capture sends and where, and how to allow it. It changes nothing.                                          |
| `allow`          | Signs in, if needed, and turns capture on. You choose on the page, which offers recall too.                     |
| `off`            | Turns capture off, takes back turns sent but not yet saved, signs this machine out and deletes what waits here. |
| `forget-session` | Forgets what this session captured.                                                                             |

`off` turns something off whatever words come with it, so `off now`, `turn it off` and `is capture off?` work too, and so do `stop`, `disable`, `pause` and `opt out`. It turns capture off. It turns only recall off when the words are recall's off and nothing more, as in `turn recall off` or `stop recalling`. When they name recall with anything else, as in `off so you never recall this` or `stop recall, opt out`, both go off: being off by mistake shows and takes one command to undo. The answer says what is off, what is still on, and how to turn each back on. `on` and `allow` are exact: `start` or `enable` turns nothing on. A command it doesn't know changes nothing, says so and exits with an error.

Capture has a grant of its own, which allows capture and nothing else. Turning it off revokes that grant and leaves the MCP tools signed in. On a Mac, `allow` opens the same page as `/metaphor:setup`, for everything at once. Elsewhere it opens one page for recall and capture, with a switch for each, and its yes replaces both sign-ins kept here. Messages still waiting are sent under the old sign-in first. What can't be sent is deleted, and the answer says so. The memory tools stay as they are.

That sign-in is for the chat you ran `allow` in and those you begin after it. A chat keeps to the sign-in it was first used under, even after `/resume`, so signing in again, also to the same account, leaves your older chats quiet: they save and recall nothing. `status` says so in that chat. Start a new chat, as with `/clear`.

- Some chats belong to no sign-in: one from before this version, one from before you signed in, and a fork, since Claude Code doesn't say which chat it came from.
- After the first sign-in on this computer, such a chat uses it once you resume or fork it.
- After a second sign-in, it stays quiet, since it may be another person's.
- To go on in it, run `allow` there, or `recall allow` if only auto recall is on. It then uses the sign-in kept here, whoever's it is, and your other chats go on as they were. With auto capture off, `allow` opens the page, and only that chat and new ones go on.

An older sign-in, from before `allow` opened this page, works in every chat until the next `allow`.

To keep one session out of capture, start Claude Code with `METAPHOR_CAPTURE=off` in its environment, such as `METAPHOR_CAPTURE=off claude`. Nothing that session's turns say is captured, while recall and the `remember` tool keep working in it. Use it for every session a script starts and feeds its own prompts. A prompt a script passes to an interactive session, as in `claude "fix the build"`, looks like typed text to the plugin, and so do a scheduled prompt and a `/loop` wakeup. Without this switch they are captured as your own words. Any other value leaves capture as `/metaphor:capture` set it. `status` says when it is set.

A turn that can't be sent waits here for up to 7 days, at most 1,000 turns or 10 MB. Past that the oldest are deleted. `status` says how many, and so does one line under a prompt you type in the terminal, at most once a day.

Capture also skips a message from another Claude session, which Claude Code submits as a prompt you never typed.

Capture skips a prompt of four words or fewer that only acknowledges, answers yes or no, or greets, such as `ok`, `no`, `thanks!` or `go ahead`. It also skips a very short answer, one of fewer than 3 letters or digits, such as `42`, `B` or `東京`. Anything else is kept, so `use pnpm`, `yes, use port 4200` and `Port 4200` are. Claude's reply to a skipped prompt is still captured, and `remember` works as before.

Claude Code writes `[Image #1]` in a prompt where you pasted an image, and the image itself never reaches the plugin. Capture and recall drop these placeholders, so a prompt that holds nothing else is skipped, and a recalled line that holds nothing else is not added.

## Recall before each prompt

Recall adds what your memory holds to the session without being asked: a short brief when a session starts, and, with your next prompt, lines that match each prompt you type. Claude reads them as hidden context, so you see nothing and Claude doesn't need to call `recall` for them. The plugin's `metaphor-memory` skill tells Claude what those lines are.

Installing the plugin recalls nothing. Turn it on with `/metaphor:setup` on a Mac, or with `/metaphor:capture recall allow`. Its grant allows access to your memory and nothing else. `recall status`, `recall on` and `recall off` work as capture's do. `recall off` signs recall out and deletes what recall keeps on your machine.

- **It never holds up a prompt.** The prompt hook doesn't wait for Metaphor. A second hook, which Claude Code doesn't wait for, asks about the prompt, and what it finds is added to your next prompt. If Metaphor is slow, offline or still starting, nothing is added. The prompt hook usually answers in well under 300 ms, Node's start included. It can take 300 ms when a deny or allow list names a repo's remote and `git` is slow to name it, and up to a second more when capture is on and your system's `ps` is very slow.
- **It adds little.** At most about 400 tokens a prompt, each line once a session. Greetings and other small talk are not sent.
- **It skips what capture skips:** subagents, sessions with no one at the keyboard, and folders that hold a `.metaphor/no-capture` file.

## What it runs, sends and keeps

- **Hosts.** The plugin reaches one host, `mcp.metaphorlabs.io`. Claude Code calls the MCP server at `/mcp`. Setup signs in at `/auth`. Capture signs in at `/auth`, sends turns to `/capture` and forgets them at `/capture/forget`. Recall signs in at `/auth`, asks at `/mcp` and fetches the session brief at `/recall/brief`. Sign-in opens Metaphor's page in your browser, and a one-off server on `127.0.0.1` takes the answer.
- **Programs.** Each hook runs `node "${CLAUDE_PLUGIN_ROOT}/dist/hook.mjs"`, `/metaphor:capture` runs `dist/command-main.mjs`, and `/metaphor:setup` runs `dist/setup-main.mjs`. The words you type after either reach it through a `UserPromptExpansion` hook, `dist/typed-main.mjs`, never through a shell line: Claude Code pastes a skill's arguments into its command line unescaped. `SessionStart` and `UserPromptSubmit` also run `dist/background-main.mjs`, which Claude Code doesn't wait for. With capture and recall off, each hook reads its settings and exits. With capture on, the `Stop` and `SessionEnd` hooks start `dist/sender.mjs` in the background to send what waits. With recall on, the background hook fetches the brief and asks about each prompt. Each time Claude Code connects to the MCP server it runs `dist/headers-main.mjs`, which prints the sign-in setup made, or on Windows and Linux nothing, so Claude Code uses its own. It starts `dist/tools-refresh-main.mjs` in the background when that sign-in needs renewing.
- **What capture sends.** For each turn: the message you typed or Claude's last reply, with secrets masked, and a key made from the session and prompt IDs so a resend is saved once. It also carries a conversation ID, which ties one session's turns together. The ID is a one-way hash of the session ID and your sign-in's client ID, so neither can be read from it. A session you carry on from another machine, or after signing in again, gets a new conversation ID. A message you type in the terminal carries where in it you pasted text, as start and end positions, when the plugin can tell (see below). Each request also carries `claude-code`, the plugin's version, and counts of turns it skipped, by reason. No file paths, git remotes, tool calls or tool output are sent. If the server refuses the conversation ID and paste positions, the plugin sends the same turns once more without them.
- **What you are told first.** If capture was on before the plugin sent conversation IDs and paste positions, it tells you once, in one line under a prompt you type in the terminal. The VS Code panel shows no line: there, `/metaphor:capture status`, `on` or `allow` says it. The plugin starts sending them the next time you start Claude Code after seeing the line. The line says so, except on Windows. Until then your messages and the replies go without them, but for the rare cases in the next point. This is because Claude Code can hold a message for a while before the plugin sees it, and doesn't say when you sent it. `/clear`, `/compact` and `/resume` don't count as starting Claude Code, and they don't stop the plugin sending them either. The plugin asks your system when Claude Code started, with `/bin/ps`. Where that can't say, as on Windows, in a sandbox that blocks it or on a Linux whose `/bin/ps` is missing or gives no start time, they are never sent. Nor are they when a program other than a shell, such as a wrapper around `node`, stands between Claude Code and the hook. An answer in `claude -p` or a background job doesn't count as telling you, and neither does one that was never printed. Turning capture off and on tells you again.
- **What can carry them from before the line.** The plugin can't tell these rare cases apart, and each can send the conversation ID:
  - A `/loop` or another job you set before the line. Claude Code sends it again once you resume that session. Its paste position goes too if the model copied Claude Code's paste markers into the job.
  - A prompt handed to Claude Code as it starts, if you see the line in another window in between: one the VS Code extension held, the prompt of `claude -w <name> --tmux`, or a `claude "<prompt>"` typed while your shell was busy. Its paste position goes too if its text holds those markers.
  - A turn that was cut off, if you resume its session in the VS Code panel with `CLAUDE_CODE_RESUME_INTERRUPTED_TURN` set. Claude Code runs it again, and the reply can carry the ID. We don't know whether the VS Code extension sets that variable.
  - A changed clock. A clock set back after that Claude Code started, or on Linux set forward after the line by more than it had been running by then, can let a prompt from before the line carry the fields, in the terminal its paste positions too.
- **What counts as pasted.** Claude Code marks a paste only when it is over 800 characters or has more than two line breaks, and in some sessions it marks none. So when the text outside the marked parts is itself over 800 characters or has more than two line breaks, typed or pasted, the plugin says nothing of pastes in that message. It also says nothing when it finds a paste marker it can't read or that isn't where Claude Code puts its own, in a slash command, in the VS Code panel, or on a Claude Code older than 2.1.348, the oldest version checked. Shorter unmarked pastes count as typed. So can the start and end of a long unmarked paste that itself copies Claude Code's marker lines and the blank line before them.
- **What recall sends.** Each prompt you type, with secrets masked, as a question to your own memory, and a random key per prompt in an `idempotency-key` header. The brief request sends no project, folder or path.
- **What recall sends about its hooks.** With a recall it was making anyway, a `metaphor-hook-stats` header of counts for each hook run since the last one: which hook ran (`session-start` or `prompt`), what it came to (such as `answered` or `late`), how many milliseconds it took, and how many lines and characters it added to the prompt. It also carries `claude-code`, the plugin's version, and how many runs it couldn't fit, at most 100 runs and 8 KB. It never holds a prompt, a memory, a path or anything you typed. A turn whose recall doesn't go out sends no counts and makes no request for them. Metaphor keeps them as counts for three months, to see whether the hooks stay fast.
- **What stays on your machine.** In Claude Code's data folder for the plugin: the on or off settings, whether you were told what capture now also sends, turns waiting to be sent with where their pasted text is, and the sign-in grants, kept in the system keychain where there is one. Each data folder has its own sign-in, so two people with a `CLAUDE_CONFIG_DIR` each never share one. A renamed folder keeps its sign-in. A copy, or a folder restored from a backup, starts signed out. A sign-in that setup hasn't finished with waits in the same place, and the next setup or `off` ends one that a stopped setup left. With no keychain, the sign-in is a file in the folder, so a copy holds it too. Under one macOS login, two copies can still share a sign-in after a whole disk is copied block by block, or if a folder copied from another disk happens to get the same number. The folder also notes when setup ran and which sessions were open, so a window from before it uses none of the new sign-in. After `allow` where setup isn't offered, it notes when you signed in, and which sign-in each chat belongs to, under a hash of the chat's ID. `off` leaves those notes, so an old chat never goes to whoever signs in next. A sign-in deletes the ones over a year old. With recall on, the folder also holds the last brief for your sign-in (up to 7 days), whether its last fetch failed, whether the server reads why a session start added none, lines found for a prompt, waiting for the next one (up to 10 minutes), what each session has asked and been given, so no line is added twice (up to 24 hours, or until the session ends), and the hook counts waiting for the next recall (at most 10 KB). The words you typed after `/metaphor:capture` or `/metaphor:setup` wait there for its program. They are deleted once read, at your next prompt, when the session ends, or by the next hook once 2 minutes old, and words kept for a run that never finished are never read by a later one. Only your user can read these files. `off` deletes the waiting turns and capture's grant. `recall off`, signing out, signing in again and forgetting delete what recall keeps.
  - **Keys of old messages.** `off` leaves up to 20 keys a session, made from the IDs of its last messages and none of its words. Once anyone has signed in on this computer, a message that isn't saved leaves one too, as while capture is off or paused, in a skipped folder or in a quiet chat.
  - **Why they stay.** They keep a reply still being written from whoever signs in next. A person who types into a chat that is still replying to someone else can, rarely, still get that reply saved to their account. Your next message deletes a chat's keys once its last one is 24 hours old.
- **What Metaphor keeps.** What you or Claude remember, and turns capture saves, until you forget them or your business's retention period ends. The [privacy policy](https://metaphorlabs.io/privacy/service/) has the rest.

## How it uses Claude Code

| Claude Code feature        | How the plugin uses it                                                                                                              |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Remote MCP server (HTTP)   | `remember`, `recall` and `forget`, each with a title and marked read-only or destructive.                                           |
| MCP OAuth                  | On Windows and Linux, Claude Code signs you in. The plugin holds no key.                                                            |
| MCP `headersHelper`        | On a Mac, gives Claude Code the sign-in `/metaphor:setup` made, from the keychain, each time it connects.                           |
| MCP server instructions    | The rules for when to remember and recall come from the server, once per session (about 345 tokens), not from a plugin file.        |
| `SessionStart` hook        | With recall on, adds the cached brief as hidden context, from local files only. Timeout 2 s.                                        |
| `UserPromptSubmit` hook    | Keeps the prompt for capture, and with recall on adds the lines found for the last prompt as hidden context. Timeout 5 s.           |
| Hook `systemMessage`       | Shows you one line: how to set up or sign in again, or once, what capture now also sends. Claude isn't given it.                    |
| `UserPromptExpansion` hook | Runs only for `/metaphor:capture` and `/metaphor:setup`, and keeps the words typed after them, so no shell reads them. Timeout 5 s. |
| Hooks with `async: true`   | Beside `SessionStart` and `UserPromptSubmit`, fetch the brief and ask about each prompt without holding the session.                |
| Skill for the model        | `metaphor-memory` tells Claude what recalled lines are and how to use the tools. You can't call it (`user-invocable: false`).       |
| `Stop` hook, `async`       | Keeps Claude's last reply and starts the sender in the background, so a slow network never holds the session. Timeout 30 s.         |
| `SubagentStop` hook, async | Counts a subagent's turn as skipped. Subagents are never captured.                                                                  |
| `SessionEnd` hook          | Starts sending what waits as the session closes, within 2 s.                                                                        |
| Skill with `!` command     | `/metaphor:capture` and `/metaphor:setup` run locally and show their answer. The model can't run them (`disable-model-invocation`). |
| `${CLAUDE_PLUGIN_DATA}`    | Holds the capture setting and the turns waiting, outside the plugin folder, so they survive an update.                              |

What each prompt costs, measured on an Apple M4 Pro with Node 26, 30 runs each, Node's own start included (about 20 ms):

| `UserPromptSubmit` hook | Median  | p90     | Tokens added |
| ----------------------- | ------- | ------- | ------------ |
| Capture off             | 28.2 ms | 29.1 ms | 0            |
| Capture on              | 31.5 ms | 32.7 ms | 0            |

With recall on, a prompt waits for nothing but the hook itself. Against a local fake server answering after 40 to 650 ms, as the bench does by default, 36 prompts that asked took 51 ms median, 65 ms p95 and 91 ms at most, and each answer was added to the next prompt of its conversation. That run was on a machine under load (load average 15), where the hook's bare start took 44 ms rather than 20. `node tooling/plugins/hook-bench.ts --fake` runs the bench; it needs no account.

**Async hooks on older Claude Code.** Claude Code has run hooks marked `async: true` in the background since at least 2.1.23. A version that doesn't know `async` would wait on the background hook instead, so those entries carry `"timeout": 1`: the most an old version can wait is 1 s, and the hook needs no more on a new one, where the timeout isn't enforced. The plugin doesn't declare a minimum Claude Code version, because versions 2.0.15 to 2.1.75 refuse a manifest with that key.

**Not used, and why.** The hooks never print the rules for Metaphor's tools: the MCP server's instructions already give them, and adding them again would cost about 345 tokens twice.

Read on 2026-12-08: [plugins reference](https://code.claude.com/docs/en/plugins-reference), [hooks](https://code.claude.com/docs/en/hooks), [plugin marketplaces](https://code.claude.com/docs/en/plugin-marketplaces), [discover plugins](https://code.claude.com/docs/en/discover-plugins), [submit a plugin](https://claude.com/docs/plugins/submit), [pre-submission checklist](https://claude.com/docs/plugins/pre-submission-checklist), [Software Directory Policy](https://support.claude.com/en/articles/13145358) and [Software Directory Terms](https://support.claude.com/en/articles/13145338).

## Support

Write to support@metaphorlabs.io. The [docs](https://docs.metaphorlabs.io) cover the API and the MCP server.

## Listing checklist

Anthropic's plugin directory, against the rules read on 2026-12-08. `claude plugin validate .` passes with no errors or warnings.

| Rule                                                                         | State                                                    |
| ---------------------------------------------------------------------------- | -------------------------------------------------------- |
| Name is lowercase with hyphens, 64 characters or fewer, and no reserved word | Met: `metaphor`                                          |
| No symlinks, `.DS_Store`, submodules or LFS; under 512 files                 | Met                                                      |
| A large text file, source maps included, is held for a person to review      | Expected: `dist/` keeps its source maps                  |
| No lockfile in the plugin folder                                             | Met                                                      |
| Hook and skill commands name their files from `${CLAUDE_PLUGIN_ROOT}`        | Met                                                      |
| Source readable, not minified                                                | Met: `dist/` keeps its source maps and lists its sources |
| README says everything the plugin runs, sends or fetches; LICENSE            | Met: see above; Apache-2.0                               |
| Remote MCP over HTTPS and OAuth, tools named and annotated (policy 5)        | Met                                                      |
| Icon: square PNG, 512 to 2048 px                                             | Met: `assets/icon.png`, 512 px                           |
| Privacy policy, terms and docs links (policy 3.A, 3.C)                       | Met: in `plugin.json`                                    |
| Network hosts declared                                                       | Met: `mcp.metaphorlabs.io`                               |
| Three example prompts (policy 3.E)                                           | Met: see Examples                                        |
| `version` raised with each release                                           | Met: `pnpm set-version`, see Develop                     |
| Support page URL (`supportUrl`, policy 3.B)                                  | Left to the operator: only an email so far               |
| A way to report a security flaw (directory terms)                            | Met: `SECURITY.md` in the public repo                    |
| Test account with sample data (policy 3.D)                                   | Left to the operator                                     |
| MCP server approved as a connector first (policy 3.F)                        | Left to the operator                                     |
| No collecting or storing conversation content (policy 1.E, 1.G)              | Waiting on Anthropic's written answer                    |
| Portal: acknowledgements, data-handling answers, account plan, public repo   | Left to the operator                                     |

Hooks that run a Node program are held for a person to review, so expect a manual review rather than an automatic pass.

## Develop

`pnpm test` and `pnpm typecheck` run the checks. The tests use a fake server, so they need no account and send nothing.

`dist/` is built from `src/` and committed, so a marketplace install can run it. It is not minified, each file has its source map, and each starts with a header listing its sources with their git blob ids, which `git hash-object <file>` prints. After changing a source, run `pnpm build` and commit `dist/`: CI rebuilds it and fails if a byte differs.

Every Metaphor plugin shares one version. Claude Code keeps an installed copy until `version` in `.claude-plugin/plugin.json` changes, so a release that changes what a plugin runs raises it. `pnpm set-version 0.2.0` writes the version into every plugin's `package.json` and manifests (`.claude-plugin/plugin.json`, `.cursor-plugin/plugin.json`, `.grok-plugin/plugin.json`) and into `src/version.ts`, then rebuilds `dist/` here and in the Cursor, Codex and OpenCode plugins, which bundle `src/version.ts`. It finds the files itself, so a new plugin joins the shared version with no change to the script. Commit them together. Changesets never version the plugins: they are released from git, and `tooling/checks/plugin-version.test.ts` fails if a changeset names one.

`claude plugin validate --strict` passes from Claude Code 2.1.281. Older versions report `displayName`, `icon`, the listing links and `network` as unrecognized keys, but still install and load the plugin: on 2026-12-08, Claude Code 2.1.80 installed it from this marketplace, enabled it and read its MCP server. Claude Code reads `network` from 2.1.328, and it allows or blocks no host.
