# Metaphor for Grok

This plugin connects Grok Build and Grok Bot to Metaphor, so what you settle in one chat can be recalled in the next, and by your other agents. It holds:

- **Metaphor's MCP server**, with the `remember`, `recall` and `forget` tools, at `https://mcp.metaphorlabs.io/mcp`.
- **The `metaphor-memory` skill**: when to recall, what to remember and when to forget.
- **The `metaphor` rule**, always on in the Agents Window: what Metaphor is, and when to recall and remember.

The skill and the rule are the rules Metaphor's MCP server sends, word for word. It has no hooks, commands, scripts or local executables, and installs no dependencies. Automatic capture in the Agents Window comes from the Metaphor plugin for Cursor; the terminal UI has none.

It loads in both of Grok Build's surfaces. The terminal UI reads `.grok-plugin/plugin.json` and `.mcp.json`. The Agents Window reads `.cursor-plugin/plugin.json` and `mcp.json`. The two MCP files name the same server.

The Agents Window's manifest is named `metaphor-grok`, and shows as Metaphor. Its marketplace needs unique names, and the Metaphor plugin for Cursor is `metaphor` there.

The two manifests' `keywords` differ, because two marketplaces read them and use them differently (both read on 30 December 2026):

- **`.cursor-plugin/plugin.json`**, and the entry in `.cursor-plugin/marketplace.json` at the root of `metaphor-sdk`: the words people search for, such as "memory". The [plugin reference](https://docs.grok.com/build/agents-window/reference/plugins) calls them "Search tags".
- **`.grok-plugin/plugin.json`**: only words that name Metaphor. xAI's catalog for the terminal UI [asks for that](https://github.com/xai-org/plugin-marketplace/blob/main/CONTRIBUTING.md), because there they make Grok suggest the plugin by itself, and a general word would do so at the wrong time.

Grok Bot reads `.cursor-plugin/plugin.json` too. Its docs say it installs packaged skills and don't mention rules (read on 30 December 2026), so there the skill carries them.

## Sign in

The plugin holds no key. Grok signs you in with OAuth the first time it reaches the server: Metaphor's sign-in opens in your browser, and Grok keeps the tokens.

## Install

Once it is listed:

- **Grok Build**: open `/plugins`, search for **Metaphor** and install it.
- **Grok Bot**: open **Connect apps**, search for **Metaphor** and add it.

Until then, Grok Bot and grok.com take the server alone as a custom connector, without the skill or the rule:

- **Grok Bot**: in the desktop app, open **Connect apps**, choose **Add a custom connector**, pick **Remote HTTPS** and enter `https://mcp.metaphorlabs.io/mcp`. Leave **Client ID** empty: the server registers Grok itself.
- **grok.com**: go to `grok.com/connectors`, click **New Connector**, choose **Custom** and enter the same URL.

If you added the connector first, remove it once the plugin is in and signed in. Otherwise Grok has two connections to the same memory.

## Platform features

What each Grok surface offers a plugin, and whether this one uses it. Read on 8 December 2026.

| Feature                                                            | Used               | Why                                                                                                                                                                                                                          | Doc                                                                                                                                                              |
| ------------------------------------------------------------------ | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Remote MCP server, OAuth with PKCE and dynamic client registration | Yes                | The tools, with no key in the plugin                                                                                                                                                                                         | [Agents Window MCP](https://docs.grok.com/build/agents-window/mcp), [terminal UI MCP](https://docs.grok.com/build/features/mcp-servers)                          |
| Tool annotations                                                   | Yes                | `recall` is marked read-only, `remember` and `forget` are not, so a run mode can let recall through without asking                                                                                                           | [Agents Window MCP](https://docs.grok.com/build/agents-window/mcp)                                                                                               |
| Skills                                                             | Yes                | `metaphor-memory` carries the rules on both surfaces. The terminal UI also offers it as `/metaphor-memory`                                                                                                                   | [Agents Window skills](https://docs.grok.com/build/agents-window/skills), [terminal UI skills](https://docs.grok.com/build/features/skills-plugins-marketplaces) |
| Rules (`.mdc`)                                                     | Yes, Agents Window | Always on, so Grok recalls before it is asked to. The terminal UI doesn't load `.mdc` rules, so there the skill carries them                                                                                                 | [Rules](https://docs.grok.com/build/agents-window/rules), [AGENTS.md](https://docs.grok.com/build/features/project-rules)                                        |
| MCP server instructions                                            | Sent               | The server sends the same rules. Neither surface's docs say whether Grok reads them, so the skill and the rule carry them too                                                                                                | [Agents Window MCP](https://docs.grok.com/build/agents-window/mcp)                                                                                               |
| Hooks                                                              | None               | The Agents Window runs Cursor's hooks, byte for byte, so the Metaphor plugin for Cursor captures there. The terminal UI's hook input carries no prompt or reply text, so it has no capture. Neither has been run in Grok yet | [Agents Window hooks](https://docs.grok.com/build/agents-window/hooks), [terminal UI hooks](https://docs.grok.com/build/features/hooks)                          |
| Commands                                                           | No                 | The skill already shows as a slash command where Grok offers one                                                                                                                                                             | [Plugins reference](https://docs.grok.com/build/agents-window/reference/plugins)                                                                                 |
| Subagents                                                          | No                 | No part of memory works better in a separate agent                                                                                                                                                                           | [Plugins reference](https://docs.grok.com/build/agents-window/reference/plugins)                                                                                 |
| Variables                                                          | No                 | Grok signs in with OAuth, so there is no key to configure                                                                                                                                                                    | [Plugins reference](https://docs.grok.com/build/agents-window/reference/plugins)                                                                                 |
| Logo                                                               | Yes, Agents Window | `assets/logo.svg`, the same mark as the Cursor plugin's. The terminal UI's docs name no logo field                                                                                                                           | [Plugins reference](https://docs.grok.com/build/agents-window/reference/plugins)                                                                                 |
| MCP prompts, resources, elicitation and Apps                       | No                 | The Agents Window supports them, but the server offers none: three tools cover remember, recall and forget                                                                                                                   | [Agents Window MCP](https://docs.grok.com/build/agents-window/mcp)                                                                                               |
| LSP servers                                                        | No                 | Memory has nothing to do with a language server                                                                                                                                                                              | [Terminal UI plugins](https://docs.grok.com/build/features/skills-plugins-marketplaces)                                                                          |

## Network and authentication

- `https://mcp.metaphorlabs.io/mcp`: the MCP tools, over Streamable HTTP.
- `https://mcp.metaphorlabs.io/auth`: OAuth 2.1 with PKCE (S256). Grok registers itself by Dynamic Client Registration and gets a refresh token. Scopes: `memory` and `offline_access`.
- `https://app.metaphorlabs.io`: where you sign in and approve Grok.

The plugin reads no local files, secrets or environment variables. What it sends is the text Grok passes to `remember`, and the queries it passes to `recall` and `forget`. Metaphor stores memories in the EU. See the [privacy notice for the service](https://metaphorlabs.io/privacy/service/) and the [Terms of Service](https://metaphorlabs.io/terms/).

## Support

Email support@metaphorlabs.io, or see [metaphorlabs.io/contact](https://metaphorlabs.io/contact).

## License

Apache-2.0, in `LICENSE`. Use of the hosted service is governed by the [Terms of Service](https://metaphorlabs.io/terms/).

## Submitting to the xAI marketplace

The listing is xAI's Grok Build catalog, [xai-org/plugin-marketplace](https://github.com/xai-org/plugin-marketplace). Its rules are in that repository's `CONTRIBUTING.md` and pull request template, read on 8 December 2026. The operator submits; nothing here has been sent to xAI.

Add this entry to `.grok-plugin/marketplace.json`, with the commit of `trymetaphor/metaphor-sdk` that holds this folder:

```json
{
  "name": "metaphor",
  "source": {
    "source": "url",
    "url": "https://github.com/trymetaphor/metaphor-sdk.git",
    "path": "plugins/grok",
    "sha": "<40-character commit from git ls-remote>"
  },
  "description": "Long-term memory for Grok, backed by Metaphor: remember, recall and forget across sessions and agents.",
  "category": "productivity",
  "homepage": "https://metaphorlabs.io",
  "keywords": ["metaphor", "metaphor memory", "metaphor mcp"],
  "domains": ["metaphorlabs.io"]
}
```

Then run `python3 scripts/generate-plugin-index.py`, `python3 scripts/validate-catalog.py` and `python3 scripts/generate-plugin-index.py --check`, and open the pull request with its template filled in.

### Checklist

| Rule                                                                        | Status                                                                                       |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Only submit a plugin you own or have the right to distribute                | Met: Metaphor AI Inc. owns it                                                                |
| Source from your official org, not a personal account                       | Met: `trymetaphor/metaphor-sdk`                                                              |
| The source repo is public, and the pinned commit is reachable               | Met: `metaphor-sdk` is public. The commit exists once this folder syncs                      |
| Pin a full 40-character lowercase commit `sha`, not a branch or tag         | Left to the operator: take it from `git ls-remote` after the sync                            |
| Exactly one entry in `marketplace.json`, valid JSON, unique kebab-case name | Met by the entry above. The operator checks `metaphor` is still free                         |
| `plugin-index.json` regenerated and committed, never hand-edited            | Left to the operator: run the script in their fork                                           |
| `validate-catalog.py` and `generate-plugin-index.py --check` pass           | Left to the operator: they passed with this folder added as a local entry on 8 December 2026 |
| A `homepage` and a clear `description`                                      | Met                                                                                          |
| Brand-scoped `keywords` and `domains`, not generic terms                    | Met: every keyword in `.grok-plugin/plugin.json` and the entry above names Metaphor          |
| A `category` where it helps                                                 | Met: `productivity`. The operator may pick another from the catalog                          |
| A `README.md` and a `.grok-plugin/plugin.json` manifest                     | Met. There is a `.cursor-plugin/plugin.json` for the Agents Window too                       |
| The plugin is licensed and the license is stated                            | Met: Apache-2.0                                                                              |
| No `curl \| bash`, remote download and run, `eval` or `postinstall` scripts | Met: no scripts                                                                              |
| No reading or sending of secrets, tokens, `.env` or environment variables   | Met: no local access. Grok holds the OAuth tokens                                            |
| Least-privilege hooks and MCP scope                                         | Met: no hooks; three memory tools, no shell                                                  |
| No obfuscated payloads, unsourced bundles or typosquatted dependencies      | Met: JSON, Markdown and one SVG logo, no dependencies                                        |
| No prompt injection in skills or descriptions                               | Met: the skill and rule are the server's own rules, checked word for word by a test          |
| Network endpoints and credentials declared in the README                    | Met: see Network and authentication                                                          |
| The author has read the security expectations and complies                  | Left to the operator: tick it in the pull request                                            |
| Sign-in works in Grok Build                                                 | Left to the operator: statically checked, not yet tried in Grok. Needs a Metaphor account    |
