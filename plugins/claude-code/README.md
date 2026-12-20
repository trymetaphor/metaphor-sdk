# Metaphor for Claude Code

This plugin connects Claude Code to Metaphor, so what you settle in one session can be recalled in the next, and by your other agents. It holds two things:

- **Metaphor's MCP server**, with the `remember`, `recall` and `forget` tools, at `https://mcp.metaphorlabs.io/mcp`.
- **Automatic capture**, which is off until you turn it on.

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

The plugin holds no key. Claude Code signs you in with OAuth the first time it reaches the server:

1. Run `/mcp` in a session.
2. Choose `plugin:metaphor:metaphor` and sign in. Metaphor's sign-in opens in your browser.

If you added Metaphor before with `claude mcp add`, remove that server so its tools aren't listed twice:

```sh
claude mcp remove --scope user metaphor
```

## Examples

Once you're signed in, ask in your own words. Claude calls Metaphor's tools when the answer could depend on something said before.

- "Remember that we deploy the API on Tuesdays and never on Fridays."
- "What did we decide about the retry limit for the billing webhooks?"
- "Forget what you remembered about my old phone number."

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

`off` turns something off whatever words come with it, so `off now`, `turn it off` and `is capture off?` work too, and so do `stop`, `disable`, `pause` and `opt out`. It turns capture off. It turns only recall off when the words are recall's off and nothing more, as in `turn recall off` or `stop recalling`. When they name recall with anything else, as in `off so you never recall this` or `stop recall, opt out`, both go off: being off by mistake shows and takes one command to undo. The answer says what is off, what is still on, and how to turn each back on. `on` and `allow` are exact: `start` or `enable` turns nothing on. A command it doesn't know changes nothing, says so and exits with an error.

Capture signs in on its own, with a grant that allows capture and nothing else. Turning it off revokes that grant and leaves the MCP tools signed in.

To keep one session out of capture, start Claude Code with `METAPHOR_CAPTURE=off` in its environment, such as `METAPHOR_CAPTURE=off claude`. Nothing that session's turns say is captured, while recall and the `remember` tool keep working in it. Use it for sessions a script starts and feeds its own prompts. Any other value leaves capture as `/metaphor:capture` set it.

Capture also skips a message from another Claude session, which Claude Code submits as a prompt you never typed.

Capture skips a prompt of four words or fewer that only acknowledges, answers yes or no, or greets, such as `ok`, `no`, `thanks!` or `go ahead`. It also skips a very short answer, one of fewer than 3 letters or digits, such as `42`, `B` or `東京`. Anything else is kept, so `use pnpm`, `yes, use port 4200` and `Port 4200` are. Claude's reply to a skipped prompt is still captured, and `remember` works as before.

Claude Code writes `[Image #1]` in a prompt where you pasted an image, and the image itself never reaches the plugin. Capture and recall drop these placeholders, so a prompt that holds nothing else is skipped, and a recalled line that holds nothing else is not added.

## Recall before each prompt

Recall adds what your memory holds to the session without being asked: a short brief when a session starts, and, with your next prompt, lines that match each prompt you type. Claude reads them as hidden context, so you see nothing and Claude doesn't need to call `recall` for them. The plugin's `metaphor-memory` skill tells Claude what those lines are.

Installing the plugin recalls nothing. Turn it on with `/metaphor:capture recall allow`, which signs in with access to your memory and nothing else. `recall status`, `recall on` and `recall off` work as capture's do. `recall off` signs recall out and deletes what recall keeps on your machine.

- **It never holds up a prompt.** The prompt hook doesn't wait for Metaphor. A second hook, which Claude Code doesn't wait for, asks about the prompt, and what it finds is added to your next prompt. If Metaphor is slow, offline or still starting, nothing is added. The prompt hook answers within 300 ms of starting, Node's start included; it takes that long only when a deny or allow list names a repo's remote and `git` is slow to name it.
- **It adds little.** At most about 400 tokens a prompt, each line once a session. Greetings and other small talk are not sent.
- **It skips what capture skips:** subagents, sessions with no one at the keyboard, and folders that hold a `.metaphor/no-capture` file.

## What it runs, sends and keeps

- **Hosts.** The plugin reaches one host, `mcp.metaphorlabs.io`. Claude Code calls the MCP server at `/mcp`. Capture signs in at `/auth`, sends turns to `/capture` and forgets them at `/capture/forget`. Recall signs in at `/auth`, asks at `/mcp` and fetches the session brief at `/recall/brief`. Sign-in opens Metaphor's page in your browser, and a one-off server on `127.0.0.1` takes the answer.
- **Programs.** Each hook runs `node "${CLAUDE_PLUGIN_ROOT}/dist/hook.mjs"`, and `/metaphor:capture` runs `dist/command-main.mjs`. The words you type after `/metaphor:capture` reach it through a `UserPromptExpansion` hook, `dist/typed-main.mjs`, never through a shell line: Claude Code pastes a skill's arguments into its command line unescaped. `SessionStart` and `UserPromptSubmit` also run `dist/background-main.mjs`, which Claude Code doesn't wait for. With capture and recall off, each hook reads its settings and exits. With capture on, the `Stop` and `SessionEnd` hooks start `dist/sender.mjs` in the background to send what waits. With recall on, the background hook fetches the brief and asks about each prompt.
- **What capture sends.** For each turn: the message you typed or Claude's last reply, with secrets masked, and a key made from the session and prompt IDs so a resend is saved once. Each request also carries `claude-code`, the plugin's version, and counts of turns it skipped, by reason. No file paths, git remotes, tool calls or tool output are sent.
- **What recall sends.** Each prompt you type, with secrets masked, as a question to your own memory, and a random key per prompt in an `idempotency-key` header. The brief request sends no project, folder or path.
- **What recall sends about its hooks.** With a recall it was making anyway, a `metaphor-hook-stats` header of counts for each hook run since the last one: which hook ran (`session-start` or `prompt`), what it came to (such as `answered` or `late`), how many milliseconds it took, and how many lines and characters it added to the prompt. It also carries `claude-code`, the plugin's version, and how many runs it couldn't fit, at most 100 runs and 8 KB. It never holds a prompt, a memory, a path or anything you typed. A turn whose recall doesn't go out sends no counts and makes no request for them. Metaphor keeps them as counts for three months, to see whether the hooks stay fast.
- **What stays on your machine.** In Claude Code's data folder for the plugin: the on or off settings, turns waiting to be sent, and the sign-in grants, kept in the system keychain where there is one. With recall on, the folder also holds the last brief for your sign-in (up to 7 days), whether its last fetch failed, whether the server reads why a session start added none, lines found for a prompt, waiting for the next one (up to 10 minutes), what each session has asked and been given, so no line is added twice (up to 24 hours, or until the session ends), and the hook counts waiting for the next recall (at most 10 KB). The words you typed after `/metaphor:capture` wait there for its program. They are deleted once read, at your next prompt, when the session ends, or by the next hook once 2 minutes old, and words kept for a run that never finished are never read by a later one. Only your user can read these files. `off` deletes the waiting turns and capture's grant; `recall off`, signing out, signing in again and forgetting delete what recall keeps.
- **What Metaphor keeps.** What you or Claude remember, and turns capture saves, until you forget them or your business's retention period ends. The [privacy policy](https://metaphorlabs.io/privacy) has the rest.

## How it uses Claude Code

| Claude Code feature        | How the plugin uses it                                                                                                        |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Remote MCP server (HTTP)   | `remember`, `recall` and `forget`, each with a title and marked read-only or destructive.                                     |
| MCP OAuth                  | Claude Code signs you in on first use. The plugin holds no key.                                                               |
| MCP server instructions    | The rules for when to remember and recall come from the server, once per session (about 345 tokens), not from a plugin file.  |
| `SessionStart` hook        | With recall on, adds the cached brief as hidden context, from local files only. Timeout 2 s.                                  |
| `UserPromptSubmit` hook    | Keeps the prompt for capture, and with recall on adds the lines found for the last prompt as hidden context. Timeout 5 s.     |
| `UserPromptExpansion` hook | Runs only for `/metaphor:capture`, and keeps the words typed after it for the command, so no shell reads them. Timeout 5 s.   |
| Hooks with `async: true`   | Beside `SessionStart` and `UserPromptSubmit`, fetch the brief and ask about each prompt without holding the session.          |
| Skill for the model        | `metaphor-memory` tells Claude what recalled lines are and how to use the tools. You can't call it (`user-invocable: false`). |
| `Stop` hook, `async`       | Keeps Claude's last reply and starts the sender in the background, so a slow network never holds the session. Timeout 30 s.   |
| `SubagentStop` hook, async | Counts a subagent's turn as skipped. Subagents are never captured.                                                            |
| `SessionEnd` hook          | Starts sending what waits as the session closes, within 2 s.                                                                  |
| Skill with `!` command     | `/metaphor:capture` runs the command locally and shows its answer. The model can't run it (`disable-model-invocation`).       |
| `${CLAUDE_PLUGIN_DATA}`    | Holds the capture setting and the turns waiting, outside the plugin folder, so they survive an update.                        |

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

| Rule                                                                                   | State                                                    |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Name is lowercase with hyphens, 64 characters or fewer, and no reserved word           | Met: `metaphor`                                          |
| No symlinks, `.DS_Store`, submodules or LFS; under 512 files; text files under 256 KiB | Met                                                      |
| No lockfile in the plugin folder                                                       | Met                                                      |
| Hook and skill commands name their files from `${CLAUDE_PLUGIN_ROOT}`                  | Met                                                      |
| Source readable, not minified                                                          | Met: `dist/` keeps its source maps and lists its sources |
| README says everything the plugin runs, sends or fetches; LICENSE                      | Met: see above; Apache-2.0                               |
| Remote MCP over HTTPS and OAuth, tools named and annotated (policy 5)                  | Met                                                      |
| Icon: square PNG, 512 to 2048 px                                                       | Met: `assets/icon.png`, 512 px                           |
| Privacy policy, terms and docs links (policy 3.A, 3.C)                                 | Met: in `plugin.json`                                    |
| Network hosts declared                                                                 | Met: `mcp.metaphorlabs.io`                               |
| Three example prompts (policy 3.E)                                                     | Met: see Examples                                        |
| `version` raised with each release                                                     | Met: `pnpm set-version`, see Develop                     |
| Support page URL (`supportUrl`, policy 3.B)                                            | Left to the operator: only an email so far               |
| A way to report a security flaw (directory terms)                                      | Left to the operator: none published yet                 |
| Test account with sample data (policy 3.D)                                             | Left to the operator                                     |
| MCP server approved as a connector first (policy 3.F)                                  | Left to the operator                                     |
| No collecting or storing conversation content (policy 1.E, 1.G)                        | Waiting on Anthropic's written answer                    |
| Portal: acknowledgements, data-handling answers, account plan, public repo             | Left to the operator                                     |

Hooks that run a Node program are held for a person to review, so expect a manual review rather than an automatic pass.

## Develop

`pnpm test` and `pnpm typecheck` run the checks. The tests use a fake server, so they need no account and send nothing.

`dist/` is built from `src/` and committed, so a marketplace install can run it. It is not minified, each file has its source map, and each starts with a header listing its sources with their git blob ids, which `git hash-object <file>` prints. After changing a source, run `pnpm build` and commit `dist/`: CI rebuilds it and fails if a byte differs.

Every Metaphor plugin shares one version. Claude Code keeps an installed copy until `version` in `.claude-plugin/plugin.json` changes, so a release that changes what a plugin runs raises it. `pnpm set-version 0.2.0` writes the version into every plugin's `package.json` and manifests (`.claude-plugin/plugin.json`, `.cursor-plugin/plugin.json`, `.grok-plugin/plugin.json`) and into `src/version.ts`, then rebuilds `dist/` here and in the Cursor, Codex and OpenCode plugins, which bundle `src/version.ts`. It finds the files itself, so a new plugin joins the shared version with no change to the script. Commit them together. Changesets never version the plugins: they are released from git, and `tooling/checks/plugin-version.test.ts` fails if a changeset names one.

`claude plugin validate --strict` passes from Claude Code 2.1.281. Older versions report `displayName`, `icon`, the listing links and `network` as unrecognized keys, but still install and load the plugin: on 2026-12-08, Claude Code 2.1.80 installed it from this marketplace, enabled it and read its MCP server. Claude Code reads `network` from 2.1.328, and it allows or blocks no host.
