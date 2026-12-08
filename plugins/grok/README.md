# Metaphor for Grok

This plugin connects Grok Build to Metaphor, so what you settle in one session can be recalled in the next, and by your other agents. It holds one thing: **Metaphor's MCP server**, with the `remember`, `recall` and `forget` tools, at `https://mcp.metaphorlabs.io/mcp`.

It has no skills, hooks, commands, scripts or local executables, and installs no dependencies.

## Sign in

The plugin holds no key. Grok signs you in with OAuth the first time it reaches the server: Metaphor's sign-in opens in your browser, and Grok keeps the tokens. During the pilot, only email addresses we have invited can sign in.

## Install

Once xAI lists it, open `/plugin` in Grok Build, search for **Metaphor** and install it.

Grok Bot and grok.com take the same server as a custom connector, with no plugin:

- **Grok Bot**: in the desktop app, open **Connect apps**, choose **Add a custom connector**, pick **Remote HTTPS** and enter `https://mcp.metaphorlabs.io/mcp`. Leave **Client ID** empty: the server registers Grok itself.
- **grok.com**: go to `grok.com/connectors`, click **New Connector**, choose **Custom** and enter the same URL.

## Network and authentication

- `https://mcp.metaphorlabs.io/mcp`: the MCP tools, over Streamable HTTP.
- `https://mcp.metaphorlabs.io/auth`: OAuth 2.1 with PKCE (S256). Grok registers itself by Dynamic Client Registration and gets a refresh token. Scopes: `memory` and `offline_access`.
- `https://app.metaphorlabs.io`: where you sign in and approve Grok.

The plugin reads no local files, secrets or environment variables. What it sends is the text Grok passes to `remember`, and the queries it passes to `recall` and `forget`. Metaphor stores memories in the EU. See the [privacy notice for the service](https://metaphorlabs.io/privacy/service/) and the [Terms of Service](https://metaphorlabs.io/terms/).

## Support

Email support@metaphorlabs.io, or see [metaphorlabs.io/support](https://metaphorlabs.io/support/).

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
| Brand-scoped `keywords` and `domains`, not generic terms                    | Met: every keyword names Metaphor                                                            |
| A `category` where it helps                                                 | Met: `productivity`. The operator may pick another from the catalog                          |
| A `README.md` and a `.grok-plugin/plugin.json` manifest                     | Met                                                                                          |
| The plugin is licensed and the license is stated                            | Met: Apache-2.0                                                                              |
| No `curl \| bash`, remote download and run, `eval` or `postinstall` scripts | Met: no scripts                                                                              |
| No reading or sending of secrets, tokens, `.env` or environment variables   | Met: no local access. Grok holds the OAuth tokens                                            |
| Least-privilege hooks and MCP scope                                         | Met: no hooks; three memory tools, no shell                                                  |
| No obfuscated payloads, unsourced bundles or typosquatted dependencies      | Met: two JSON files, no dependencies                                                         |
| No prompt injection in skills or descriptions                               | Met: no skills; plain descriptions                                                           |
| Network endpoints and credentials declared in the README                    | Met: see Network and authentication                                                          |
| The author has read the security expectations and complies                  | Left to the operator: tick it in the pull request                                            |
| Sign-in works in Grok Build                                                 | Left to the operator: statically checked, not yet tried in Grok. Needs an invited account    |
