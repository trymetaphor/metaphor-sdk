# Metaphor for Codex

Automatic capture for Codex: the turns a person has with Codex are saved in Metaphor, on the same core as the Claude Code plugin (`open/plugins/claude-code`). That core decides what is captured, cleans it, keeps it on disk until it is sent, and sends it. This package reads Codex's hook events, names Codex as the agent and gives the person capture's controls in a terminal.

**It ships off.** There is no `hooks.json` and no plugin manifest yet, so nothing installs or offers it. They come once a real Codex session's hook input, logged locally, confirms the shape below.

## What it reads

Codex runs a hook command on `SessionStart`, `UserPromptSubmit`, `Stop`, `SubagentStop` and `SessionEnd` and sends the event as JSON on stdin. This package holds each event to the shape Codex publishes (openai/codex at `902eb4c0`, `codex-rs/hooks/schema/generated/<event>.command.input.schema.json`):

- A prompt comes from `UserPromptSubmit`, and its reply from `Stop`'s `last_assistant_message`. Both carry `turn_id`, which pairs a reply with its prompt.
- An event with a field missing, a field of the wrong type, or a field the schema doesn't list is counted as `skipped_unreadable` and sent nowhere. Codex has changed its shape, and the plugin doesn't guess.
- A turn inside a subagent (`agent_id` set) is never captured.
- `transcript_path` is never read.

## What it skips for now

Codex gives a hook no sign of whether a person is at the terminal. `codex exec` runs with no one there and hands hooks the same fields and environment. So every Codex turn counts as headless and is skipped (`skipped_headless`) until a logged input shows a way to tell the two apart.

## What it runs, sends and stores

- `node dist/hook.mjs` on each hook event. It prints nothing and always exits 0.
- `node dist/command.mjs [status | on | allow | off | forget-session] --data <plugin data folder>`, run by the person in a terminal. Codex has no command only a person can run, so the model can never turn capture on. A terminal isn't told which session is yours, so `forget-session` lists them, each with a code, and forgets the one whose code you give it.
- `node dist/send-main.mjs`, started in the background after a reply or at the session's end. It sends the kept turns over HTTPS to the Metaphor API, with the person's own grant, and nothing else. Once `status`, `on` or `allow` has said so, each session started or resumed after that carries a conversation ID with its turns: a one-way hash of the session ID and the sign-in's client ID, so another machine or a new sign-in gets another ID. Codex keeps a prompt sent while it is busy in a queue and runs the hook when its turn starts, so a session that was already open carries none. Codex doesn't say which parts of a prompt were pasted, so nothing is sent about pastes.
- Turns waiting to be sent, and the counts, are kept in Codex's plugin data folder (`PLUGIN_DATA`). The grant is kept in the system keychain under an account that starts with `codex`, apart from Claude Code's.

## Codex features

Read on 2026-12-08 from [hooks](https://learn.chatgpt.com/docs/hooks), [plugins](https://learn.chatgpt.com/docs/plugins), [skills](https://learn.chatgpt.com/docs/build-skills), [MCP](https://learn.chatgpt.com/docs/extend/mcp?surface=cli), [slash commands](https://learn.chatgpt.com/docs/reference/slash-commands), [config reference](https://learn.chatgpt.com/docs/config-file/config-reference) and [submit plugins](https://developers.openai.com/codex/submit-plugins). The `developers.openai.com/codex` pages now redirect to `learn.chatgpt.com`.

| Feature                                                     | Used          | Why                                                                                                                                                                                  |
| ----------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `UserPromptSubmit` and `Stop` hooks                         | Yes           | The prompt and the reply, paired by `turn_id`.                                                                                                                                       |
| `SubagentStop`, and `agent_id` on a prompt                  | Yes, to skip  | A subagent's turns are the agent talking to itself, never the person.                                                                                                                |
| `SessionEnd` hook                                           | Yes           | Starts the sender in the background and returns, well inside its 1-second budget.                                                                                                    |
| `SessionStart` hook                                         | When it ships | Notes when a session started, which decides whether its turns carry a conversation ID.                                                                                               |
| `additionalContext` on `SessionStart` or `UserPromptSubmit` | No            | Capture injects nothing, so it costs no tokens. Recall stays with the MCP server's `recall` tool. Opt-in recall before each prompt is being built on the same core for Cursor first. |
| `async: true` hooks                                         | No            | Each hook takes about 60 ms. A background prompt hook could finish after its reply's hook, and Codex allows eight background hooks a session.                                        |
| `PreCompact` and `PostCompact`                              | No            | Capture keeps each turn as it ends, so compaction loses nothing it holds.                                                                                                            |
| Skills (`allow_implicit_invocation: false`)                 | No            | A skill can't run a command before the model reads it, so the model would run the controls. The controls run in a terminal instead.                                                  |
| Custom prompts (`/prompts:<name>`)                          | No            | A prompt goes to the model, so the same objection applies.                                                                                                                           |
| Status line (`tui.status_line`)                             | No            | It lists Codex's own footer items and runs no plugin command.                                                                                                                        |
| Plugin-bundled MCP server with OAuth                        | When it ships | One MCP server per plugin, signed in with `codex mcp login`. The server's `instructions` should keep their first 512 characters self-contained.                                      |
| A signal that a person is at the terminal                   | Not available | Hooks get the same fields under `codex exec`, so every turn is skipped as headless for now.                                                                                          |

**Cost per prompt, measured on 2026-12-08** (Apple silicon, Node 26, 20 runs of `dist/hook.mjs` on a `UserPromptSubmit` input with capture on): 0 tokens injected, and the hook took 58 ms at the median, 60 ms at p95 and 63 ms at worst. Nearly all of that is Node starting. The hook never calls the network: sending runs in a detached process, so a slow server never holds up Codex.

## Listing checklist

There is no public listing for this plugin. **The OpenAI plugin directory, shared by ChatGPT and Codex, refuses plugins with lifecycle hooks**: "Plugin ZIP packages containing app references (`apps` / `.app.json`) or lifecycle hooks cannot currently be submitted" ([submit-plugins](https://developers.openai.com/codex/submit-plugins)). Capture is hooks, so it ships through Metaphor's own marketplace, which people add with `codex plugin marketplace add`. The hosted MCP server is a separate listing.

Checked against Codex's plugin docs and openai/codex at `06767c17`, on 2026-12-08:

| Rule                                                                                             | Status                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hooks get `PLUGIN_ROOT` and `PLUGIN_DATA` (`codex-rs/hooks/src/engine/discovery.rs`)             | Met: the core reads `CLAUDE_PLUGIN_DATA`, which Codex also sets                                                                                          |
| A person reviews and trusts a plugin's hooks, again after any change to its files                | Met by Codex: nothing runs until trusted                                                                                                                 |
| Manifest at `.codex-plugin/plugin.json`; every path starts with `./` and stays inside the plugin | To do when it ships: not added while it ships off                                                                                                        |
| Hooks at `hooks/hooks.json`                                                                      | To do when it ships, after a logged input confirms the shape                                                                                             |
| Marketplace at `.agents/plugins/marketplace.json` in metaphor-sdk                                | To do when it ships                                                                                                                                      |
| Readable source, built output included, Apache-2.0 licence                                       | Met: the mirror to metaphor-sdk commits `dist/` unminified with a source map, and its CI rebuilds it byte for byte. The `tsdown` build is deterministic. |
| Directory listing (portal, verification, test account, URLs, icons)                              | Not applicable: the directory refuses hooks                                                                                                              |
| A person is at the terminal before a turn is captured                                            | Left to Codex: no signal yet, so every turn is skipped                                                                                                   |

## Develop

```sh
pnpm test        # vitest
pnpm typecheck   # tsc
pnpm build       # tsdown → dist/hook.mjs and dist/send-main.mjs
```

The tests use synthetic hook inputs (`test/fixtures.ts`), made by hand from Codex's published schemas. None comes from a real session.
