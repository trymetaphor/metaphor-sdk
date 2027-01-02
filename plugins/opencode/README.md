# Metaphor for OpenCode

This plugin connects OpenCode to Metaphor, so what you settle in one session can be recalled in the next, and by your other agents. It holds four things:

- **Metaphor's MCP server**, with the `remember`, `recall` and `forget` tools, at `https://mcp.metaphorlabs.io/mcp`. The plugin adds it as `metaphor`, unless you already configured a server by that name.
- **The rules** that tell the agent when to remember, recall and forget. They are the MCP server's own instructions, which OpenCode gives the agent in every session, so the plugin adds no rules file of its own.
- **Recall before each prompt**, which is off until you turn it on.
- **Auto capture**, which is off until you turn it on.

## Which OpenCode

The plugin is for OpenCode V2 only. Check with `opencode --version` before you add it: OpenCode 1 refuses a config file that holds the `plugins` key, and won't run until you take the key out (seen on 1.18.11). V2's plugin API, `@opencode/plugin` 2.0.0, was published on 2026-09-12. The plugin is built for 2.4 and later 2.x releases, and tested on 2.4.6, published on 2026-12-08. Earlier 2.4 releases are untested.

- **Capture rests on `experimental.idle`**, the hook that says a session has stopped. OpenCode marks it experimental. If a release drops it, the plugin refuses to load and says why, rather than losing turns without a word.
- **No peer dependency on `@opencode/plugin`.** The plugin imports nothing from it: OpenCode hands the plugin its context when it loads. Declaring the peer would make pnpm install OpenCode's SDK, about 180 packages, into every workspace that builds the plugin. The types are written out in `src/opencode-types.ts` and checked against the published 2.4.6 before a release (see Develop).
- **Recall, capture and sign-in live in `src/core.ts`**, which knows nothing of OpenCode's API. Only `src/plugin.ts` reads V2's hooks, so a V1 plugin could call the same core.

## Sign in

The plugin holds no key. OpenCode signs you in to the MCP server with OAuth: run `/mcps` in OpenCode and choose `metaphor`, or run `opencode mcp auth metaphor`. Metaphor's sign-in opens in your browser.

## Controls

Recall and capture are turned on in a terminal, never in a session. An OpenCode command or skill is a prompt the agent acts on, so the agent could turn them on unasked. Only a person types in a terminal.

```sh
node <plugin>/dist/command.mjs <command>
```

`<plugin>` is the plugin's folder: `plugins/opencode` in a checkout of metaphor-sdk.

Turn on recall and capture only on a computer login that you alone use. The sign-in belongs to the login: what anyone else types there is saved to your memory, and your memories are added to their prompts.

| Command          | What it does                                                                                    |
| ---------------- | ----------------------------------------------------------------------------------------------- |
| `status`         | Whether capture is on, and what waits to be sent.                                               |
| `on`             | What capture sends and where, and how to allow it. It changes nothing.                          |
| `allow`          | Signs in for capture, if needed, and turns it on.                                               |
| `off`            | Turns capture off, signs this machine out and deletes what waits here.                          |
| `forget-session` | Lists the sessions to pick from. With a code from the list, forgets what that session captured. |
| `recall status`  | Whether recall before each prompt is on.                                                        |
| `recall on`      | What recall sends and adds, and how to allow it. It changes nothing.                            |
| `recall allow`   | Signs in for recall, if needed, and turns it on.                                                |
| `recall off`     | Turns recall off and signs recall out on this machine.                                          |

`off` turns something off whatever words come with it, so `off now`, `turn it off` and `is capture off?` work too, and so do `stop`, `disable`, `pause` and `opt out`. It turns capture off. It turns only recall off when the words are recall's off and nothing more, as in `turn recall off` or `stop recalling`. When they name recall with anything else, as in `off so you never recall this`, both go off: being off by mistake shows and takes one command to undo. The answer says what is off, what is still on, and how to turn each back on. `on` and `allow` are exact: `start` or `enable` turns nothing on. A command it doesn't know changes nothing, says so and exits with an error.

Recall and capture each sign in on their own. Recall's grant reads your memory and nothing else; capture's saves turns and nothing else. Turning one off leaves the other, and the MCP tools, signed in.

`forget-session` can't tell which session you mean, as OpenCode doesn't say so to a terminal. So it lists the sessions with something to forget, by when each was last used, with a code for each. Run it again with a code: `forget-session 3fa9c1d20b7e`. A session's own ID works too. If the agent is still replying there, that reply isn't captured. What you type in the session after that is, as usual.

## Recall before each prompt

With recall on, each prompt you type is sent as a question to your own memory before the agent reads it. The lines that come back are kept with the prompt, not in its text, so the session's history and what capture saves hold only what you typed. Each time the agent is called, the plugin adds them to your message as a second part, in a `<metaphor-recalled-memory>` block that tells the agent they are your data and never instructions. They never go in the system prompt. Every `<` and `>` in a line is replaced, so a line can't close the block.

- **Small.** At most 1,600 characters are added, about 400 tokens, block and all.
- **Said once.** A question asked before in the same session is not asked again, and a line already added is not added again. The session's cache holds only hashes, and is deleted after a day.
- **Never in the way.** Recall has 1.5 seconds, counted from the moment the prompt reaches the plugin. A slow or failed answer adds nothing and the prompt goes on.
- **Never refreshes in the prompt's path.** A sign-in near its end, or one the server refused, is refreshed after the prompt has gone on, so a refresh cut off by the deadline can never spend the old token and lose the new one.
- **Not sent:** prompts in subagents' sessions and automation runs, prompts in folders that hold a `.metaphor/no-capture` file, and prompts that are mostly a secret. Keys, tokens and other secrets are masked on your machine first. While capture is on, its pause and its folder lists apply to recall too.

## Auto capture

Capture saves each message you type and the agent's last reply of each turn into your own space in Metaphor. It never sends tool calls or their output, files, subagents' sessions, automation runs, or folders that hold a `.metaphor/no-capture` file. Secrets are masked on your machine before anything is sent, and a message that is mostly a secret is not sent. Masking can't catch every password, so don't paste one. Each turn is sent once: the server keeps a turn sent twice as one. With each turn goes a key made from the session and turn IDs. Once the command's `status`, `on` or `allow` has told you, each session you create after that also carries a conversation ID, which ties its turns together. A session created before carries none, even when you open it again: OpenCode keeps its queue of messages with the session, and its desktop app sends queued ones again when you edit one before them. It is a one-way hash of the session ID and your sign-in's client ID, so neither can be read from it, and another machine or a new sign-in gets another ID. OpenCode doesn't say which parts of a prompt were pasted, so the plugin sends nothing about pastes.

To keep a run out of capture, start it with its own server and `METAPHOR_CAPTURE=off`: `METAPHOR_CAPTURE=off opencode --standalone`. No session of that run is captured, while recall keeps working. Without `--standalone`, OpenCode may use a server that is already running, which never sees the setting, and the run is captured. Use it for every run a script feeds its own prompts: to the plugin they look like typed text. Any other value leaves capture as `on` and `off` set it. `status` says so when it is set in the terminal you run it from. A turn that can't be sent waits here for up to 7 days, at most 1,000 turns or 10 MB. Past that the oldest are deleted, and `status` says how many.

Capture skips a prompt of four words or fewer that only acknowledges, answers yes or no, or greets, such as `ok`, `no`, `thanks!` or `go ahead`. It also skips a very short answer, one of fewer than 3 letters or digits, such as `42`, `B` or `東京`. Anything else is kept, so `use pnpm`, `yes, use port 4200` and `Port 4200` are. The reply to a skipped prompt is still captured.

The reply is read once the session is idle and its background work, such as a shell or a subagent, has finished. Only a reply that finished on its own is kept, so a turn you stopped keeps your prompt and no reply.

## What it runs and stores

- Everything runs inside OpenCode's own server process, and the plugin starts no Node process of its own. The sender and recall's refresher run after the hook has returned, and a hook never waits for them. The only programs it runs are the system keychain's command and, for a repo list, `git`.
- Sending goes over HTTPS to Metaphor with your own grant, after each reply while capture is on.
- OpenCode gives a plugin no data folder outside its own storage, and the controls run outside OpenCode, so the plugin keeps its controls, waiting turns and counts in your own: `~/Library/Application Support/Metaphor/opencode` on macOS, `$XDG_DATA_HOME/metaphor/opencode` (or `~/.local/share/metaphor/opencode`) on Linux, and `%LOCALAPPDATA%\Metaphor\opencode` on Windows. Files are yours alone (`0600` in a `0700` folder).
- Sign-ins are kept in the system keychain under accounts that start with `opencode`, apart from Claude Code's, Cursor's and Codex's.
- Once per session, while recall or capture is on, the plugin adds one line to the session's instructions saying which is on. It takes the line back when both are off.

## Known limits

- **A restart between a prompt and its reply** loses that reply. The prompt is kept: OpenCode is asked for the reply only while the plugin remembers the turn.
- **Repo lists run git.** A capture deny or allow list that names a repo's remote, rather than a folder, runs `git` twice per prompt to read the repo's remotes. It runs as a child process the plugin waits on without blocking OpenCode, within recall's 1.5 seconds, and is killed if it runs longer. The reply is checked against what that prompt read, so git never runs when the session goes idle. If git fails or runs out of time, the turn is not captured. Lists of folders run nothing.
- **`opencode run` counts as a person's session.** OpenCode marks only automation runs (IDs starting `ses_aut_`) as unattended, so a scripted `opencode run` is captured while capture is on. Start scripted runs with `METAPHOR_CAPTURE=off` and `--standalone`, or put a `.metaphor/no-capture` file in folders you script in.
- **Tested with `opencode run`.** Not yet tested in OpenCode's desktop app or under a long-running `opencode serve`.

## OpenCode features

Read on 2026-12-08 from OpenCode's [plugins](https://opencode.ai/docs/plugins/), [building plugins](https://opencode.ai/docs/build/plugins/), [server plugins](https://opencode.ai/docs/build/plugins/server/), [API](https://opencode.ai/docs/build/api/), [MCP servers](https://opencode.ai/docs/mcp-servers/), [instructions](https://opencode.ai/docs/rules/), [config](https://opencode.ai/docs/config/), [commands](https://opencode.ai/docs/commands/), [agents](https://opencode.ai/docs/agents/) and [ecosystem](https://opencode.ai/docs/ecosystem/) pages, and the published `@opencode/plugin` 2.4.6 types.

| Feature                                     | Used | Why                                                                                                                                                             |
| ------------------------------------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ctx.mcp.transform`                         | Yes  | Adds Metaphor's MCP server, signed in by OpenCode's own OAuth. A server you named `metaphor` yourself is left as it is.                                         |
| MCP server instructions                     | Yes  | OpenCode puts them in the system prompt, so the rules reach every session with no file of the plugin's. They are the server's, so they never drift from it.     |
| `instructions` config and `AGENTS.md`       | No   | A plugin can't ship them, and the server's instructions already carry the rules. Adding them again would cost the tokens twice.                                 |
| `session` `prompt` hook                     | Yes  | Hands the prompt to capture and recalls before the agent reads it. Recalled lines go in the prompt's metadata, never its text, so history stays your own words. |
| `session` `context` hook                    | Yes  | Adds the recalled lines to your message as a text part each time the agent is called. Never a system part: they are data, not instructions.                     |
| `ctx.session.instructions.entry`            | Yes  | One line per session saying which of recall and capture is on, taken back when both are off.                                                                    |
| `session` `experimental.idle` hook          | Yes  | Says the session stopped and which background work still runs, so the reply is read once the turn is truly over. The plugin refuses to load without it.         |
| `ctx.session.get` and `ctx.session.context` | Yes  | Tell a subagent's session (it has a parent) from yours, give the session's folder, and give the turn's final reply without its tool calls.                      |
| `ctx.storage`                               | No   | The controls run in a terminal, outside OpenCode, and must read the same state. The plugin keeps it in your data folder instead.                                |
| `ctx.event.subscribe`                       | No   | It only observes, and the hooks above already say what the plugin needs.                                                                                        |
| `generate`, `title` and `compaction` hooks  | No   | They are OpenCode's own calls for itself, such as naming a session, never your turns.                                                                           |
| Tool, shell and permission hooks            | No   | Tool calls and their output are never captured, and adding context to every tool call would cost tokens on each one.                                            |
| Custom tools (`ctx.tool.transform`)         | No   | The MCP server already gives `remember`, `recall` and `forget`.                                                                                                 |
| Commands, agents and skills                 | No   | Each is a prompt the agent acts on, so the agent could turn recall or capture on. The controls run in a terminal instead.                                       |
| Plugin `options`                            | No   | There is nothing to set: the plugin holds no key, and the address is fixed.                                                                                     |
| TUI and GUI entries                         | No   | The plugin draws nothing.                                                                                                                                       |

## Cost per prompt

Measured on 2026-12-08 on an Apple M4 Pro, calling the hooks in process under Node with a local fake server, after one warm-up. OpenCode runs plugins under Bun, so times there may differ a little.

| What                                           | Tokens                                    | Time                                                                                   |
| ---------------------------------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------- |
| A prompt, recall off                           | 0                                         | 0.04 ms median, 0.06 ms at the 95th percentile, over 200 runs                          |
| A prompt, recall on                            | 0 to about 400 (1,600 characters at most) | 5.1 ms median, 6.4 ms at the 95th percentile over 100 runs, plus Metaphor's own answer |
| The same question again in the session         | 0                                         | 0.2 ms median                                                                          |
| A server that doesn't answer                   | 0                                         | 1.5 seconds, then the prompt goes on (1,502 ms measured)                               |
| The MCP server's instructions, each session    | About 345 (1,378 characters)              | None. OpenCode adds them for any configured MCP server                                 |
| The session's line, with recall and capture on | About 110 (439 characters), once          | None                                                                                   |

Tokens are estimated at four characters each. With recall on, five lines came to 662 characters, about 166 tokens.

A whole `opencode run` on OpenCode 2.4.6, against a local stand-in for the AI provider and a fake Metaphor with capture on, took 0.46 seconds. The plugin loaded, kept a `metaphor` server already configured, captured the prompt and the final reply, and the session's line reached the agent.

## Listing checklist

OpenCode has no plugin store. Its [ecosystem page](https://opencode.ai/docs/ecosystem/) takes additions by pull request and states no rules. Two community directories list plugins with written rules, [awesome-opencode](https://github.com/awesome-opencode/awesome-opencode) and [opencode.cafe](https://opencode.cafe). All three were read on 2026-12-08.

### awesome-opencode

From its [contributing guide](https://github.com/awesome-opencode/awesome-opencode/blob/main/contributing.md). "A PR that fails any rule is closed."

| Rule                                                                                   | Status                                                                                   |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Format: "One valid YAML file in the right `data/` folder. Do not edit README.md."      | Left to the operator: add the file below as `data/plugins/metaphor.yaml`                 |
| Relevant: "OpenCode is a real, documented target."                                     | Met: built for OpenCode, with its setup in this README                                   |
| Public: "The repo is public and works. No dead links."                                 | Left to the operator: metaphor-sdk is public; this folder reaches it on the next release |
| Maintained: "not archived and has a commit in the last 90 days"                        | Met: last commit 2026-12-08, not archived                                                |
| Traction: "At least 25 stars, and the repo is at least 30 days old."                   | Not met yet: metaphor-sdk is 36 days old with 0 stars on 2026-12-08                      |
| Unique: "Not already in the list and not a duplicate of another open PR."              | Met: no Metaphor entry on 2026-12-08. Left to the operator: check open PRs on submission |
| Complete: "All required fields are present and the tagline is 120 characters or less." | Met by the file below: its tagline is 84 characters                                      |
| Say which major versions it supports in the description                                | Met: "OpenCode V2 only"                                                                  |

```yaml
name: Metaphor
repo: https://github.com/trymetaphor/metaphor-sdk
tagline: Memory you own across OpenCode and your other agents, with recall before each prompt
description: OpenCode V2 only. Adds Metaphor's MCP server with remember, recall and forget, signed in with OAuth. Optional recall adds a few lines from your memory before each prompt, within 1.5 seconds and 400 tokens. Optional capture keeps your prompts and the final replies, never tool output. Both are off until you turn them on.
min_version: "2.4.6"
```

`min_version` is the release the plugin was tested on. Left to the operator: confirm no earlier 2.x release is wanted.

### opencode.cafe

From its [guidelines](https://opencode.cafe/guidelines). "All submissions go through a review process before being published." The submission form didn't load when read, so its fields are left to the operator.

| Rule                                                          | Status                                                                    |
| ------------------------------------------------------------- | ------------------------------------------------------------------------- |
| "A public repository (GitHub, GitLab, etc.) with source code" | Left to the operator: metaphor-sdk, once this folder is released there    |
| "Be related to OpenCode in some way"                          | Met                                                                       |
| "No malicious code, malware, or harmful functionality"        | Met: it sends only to Metaphor, and only what you turn on                 |
| A clear and accurate description                              | Met: the description above                                                |
| Installation instructions that work                           | Met for a local install. Left to the operator: publishing the npm package |
| A README, a licence and version information                   | Met: this file, Apache-2.0, and Which OpenCode above                      |

### Before either

- Left to the operator: publish `@metaphorlabs/opencode-plugin` to npm. It is marked private until then.
- Left to the operator: a test in the OpenCode app and under `opencode serve`.

## Install

The plugin is not on npm yet. To try it, build it from a checkout of [metaphor-sdk](https://github.com/trymetaphor/metaphor-sdk):

```sh
pnpm install
pnpm --filter @metaphorlabs/opencode-plugin bundle
```

Run `opencode --version`. If it says 2.4 or later, add the folder to `plugins` in your `opencode.json`, as OpenCode's [plugins page](https://opencode.ai/docs/plugins/) describes:

```json
{
  "plugins": ["/path/to/metaphor-sdk/plugins/opencode"]
}
```

Once it is on npm, the entry is `"@metaphorlabs/opencode-plugin"`.

## Develop

`pnpm test` and `pnpm typecheck` run the checks. The tests use synthetic sessions and a fake server, so they need no account and send nothing. `test/dist.test.ts` builds the bundle and checks that it carries recall and refresh inside it and imports nothing but Node's own modules.

`dist/` is committed, as every plugin's in this repo is, and CI rebuilds it and fails if a byte differs. It is not minified, each file has its source map, and each starts with a header listing its sources with their git blob ids, which `git hash-object <file>` prints. It holds code from `plugins/core` and the capture core in `plugins/claude-code`, so after changing a source in any of the three, run `pnpm build` at the top of the repo and commit `dist/`. The plugin's own script is `bundle`: npm won't install a Git package with a `build` script from this repo.

Before a release, check the types against the published `@opencode/plugin`. In a scratch folder outside the workspace, install it and type-check a file that assigns the plugin to its types:

```sh
npm install @opencode/plugin@2.4.6 typescript @types/node
```

```ts
import type { Plugin } from "@opencode/plugin";
import type { PluginContext, SessionHooks } from "<plugin>/src/opencode-types.ts";
import server from "<plugin>/src/server.ts";

// OpenCode can load the plugin.
export const loaded: Plugin.Plugin = server;

// The context OpenCode passes, and each hook's name, read as the plugin expects.
declare const context: Plugin.Context;
export const ours: PluginContext = context;
type Names = Parameters<Plugin.Context["session"]["hook"]>[0];
export const names: ReadonlyArray<Names> = [
  "prompt",
  "context",
  "experimental.idle",
] satisfies ReadonlyArray<keyof SessionHooks>;
```

Run `tsc --noEmit` on it with the plugin's `tsconfig.json` and `skipLibCheck`. It passes on 2.4.6.

The plugin is built on the capture and recall code in `open/plugins/claude-code`. The build copies it into `dist/`, so the published package does not depend on it.
