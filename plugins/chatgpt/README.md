# Metaphor for ChatGPT

This folder is the package that lists Metaphor in ChatGPT's plugin directory. It connects ChatGPT to Metaphor's MCP server, with the `remember`, `recall` and `forget` tools, and signs the person in with OAuth. It holds no key and no credential.

| File              | What it holds                                                                      |
| ----------------- | ---------------------------------------------------------------------------------- |
| `plugin.json`     | The listing: name, descriptions, links, default prompts, and the review test cases |
| `mcp.json`        | The server's address and how ChatGPT signs in to it                                |
| `assets/logo.svg` | The logo and composer icon                                                         |
| `LICENSE`         | Apache 2.0, as for every open package                                              |

A check in Metaphor's own repository holds the package to OpenAI's limits and to the addresses, scopes and tools the server serves.

## Submit it

Only an owner of Metaphor's OpenAI organization can submit. Each step that needs the operator is marked in the checklist below.

1. **Verify the organization** in OpenAI's organization settings, and choose the verified developer identity the directory shows. `developerName` in `plugin.json` must match it.
2. **Prepare the reviewer's account.** OpenAI's reviewers sign in with a login and password, with no MFA, email codes or magic links. Metaphor has neither passwords nor such an account yet, so this waits on the operator's choice. Once it exists, seed its space with these memories, which the test cases recall:
   - Flies from Lisbon.
   - Travels with carry-on luggage only.
   - Is learning Italian.
   - The launch date was set for 15 January.
3. **Record a demo** of the five positive test cases on that account, and add its address to `plugin.json` as `extensions["com.openai"].review.demo_recording_url`. OpenAI requires it for review of an MCP plugin.
4. **Build the ZIP** from this folder, with the files at its root:

   ```sh
   cd open/plugins/chatgpt
   zip -r metaphor-chatgpt.zip plugin.json mcp.json assets LICENSE
   ```

5. **Create the draft** in the OpenAI dashboard and upload the ZIP. The dashboard then gives a domain challenge token.
6. **Serve the token.** Set `OPENAI_APPS_CHALLENGE` to it in the production variables of the MCP Worker, in a pull request, and release it. The token is public, as OpenAI reads it from the open web. A value set in the Cloudflare dashboard is lost at the next deploy. Check it:

   ```sh
   curl https://mcp.metaphorlabs.io/.well-known/openai-apps-challenge
   ```

   The route answers 404 until the token is set.

7. **Verify the domain and scan the tools** in the dashboard. The scan reads `tools/list` as a signed-in client.
8. **Fill in the review details:** the reviewer's login and password, which go in the dashboard and never in the package; the countries; and the policy attestations.
9. **Submit.** Only one review can be open at a time.

## Checklist

OpenAI's rules, read on 2026-12-08 from:

- [Upload and submit your plugin](https://developers.openai.com/plugins/deploy/submission) (also served at `/apps-sdk/deploy/submission`)
- [Plugin guidelines](https://developers.openai.com/apps-sdk/app-submission-guidelines)
- [Package your plugin](https://developers.openai.com/plugins/build/plugins)
- [Reference](https://developers.openai.com/plugins/reference)

None of the pages carries a date. Read them again before each submission.

### Package and manifest

| Rule                                                                                          | Status                                         |
| --------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `plugin.json` and `mcp.json` at the ZIP's root, assets under `./assets/` with `./` paths      | Met                                            |
| `name` of at most 64 lowercase letters, numbers and hyphens; `version` in semver              | Met                                            |
| `description` and `longDescription` at most 4,000 characters                                  | Met                                            |
| `displayName` and `shortDescription` at most 30 characters each                               | Met                                            |
| `developerName` at most 80 characters, matching the verified identity                         | Met, the identity is the operator's to confirm |
| At most 20 `capabilities` of 120 characters, at most 25 `keywords`                            | Met                                            |
| At most 3 `defaultPrompt`s, different, at most 128 characters, with no `@` mention            | Met                                            |
| Website, support, privacy and terms links on HTTPS, at most 1,024 characters, no credentials  | Met                                            |
| `brandColor` at least 2:1 on white, `brandColorDark` at least 2:1 on `#212121`                | Met: 17.9:1 and 14.1:1                         |
| Logo and composer icon: square, at least 48 px, at most 5 MiB, SVG with a square `viewBox`    | Met                                            |
| No app references (`apps`, `.app.json`) and no lifecycle hooks in the ZIP                     | Met                                            |
| One MCP server                                                                                | Met                                            |
| No secrets, API keys, header values, `test_credentials` or `reviewer_instructions` in the ZIP | Met                                            |
| `review.demo_recording_url` for MCP review                                                    | Left to the operator (step 3)                  |

### Sign-in

| Rule                                                                                               | Status                        |
| -------------------------------------------------------------------------------------------------- | ----------------------------- |
| OAuth with HTTPS endpoints; no API keys or fixed headers                                           | Met                           |
| `auth.type` is `oauth`, with `authorizationUrl`, `tokenUrl` and `client.mode`                      | Met                           |
| A `dcr` client names `registrationUrl`, and `client` holds `mode` alone                            | Met                           |
| Authorization code flow with PKCE, `S256` published in the server's metadata                       | Met                           |
| Protected resource metadata at `/.well-known/oauth-protected-resource`                             | Met                           |
| Default scopes ask for no more than the tools need: `memory` and `offline_access`, never `capture` | Met                           |
| A reviewer account with a login and password, without MFA                                          | Left to the operator (step 2) |

### Domain challenge

| Rule                                                                                    | Status                                         |
| --------------------------------------------------------------------------------------- | ---------------------------------------------- |
| The exact token, as plain text, at `/.well-known/openai-apps-challenge` on the MCP host | Met: the route serves it once the token is set |
| The challenge passes before the tool scan                                               | Left to the operator (steps 6 and 7)           |

### Tools

| Rule                                                                                     | Status                                                                                                         |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Every tool has a description                                                             | Met                                                                                                            |
| `readOnlyHint`, `destructiveHint` and `openWorldHint` as explicit booleans on every tool | Met: recall is read-only, forget is destructive though it can be undone for a while, none reaches the open web |
| `openai/toolInvocation/invoking` and `invoked` at most 64 characters                     | Met                                                                                                            |
| `outputSchema` on every tool that returns `structuredContent`                            | Met: no tool returns it                                                                                        |
| A retried write keeps one copy                                                           | Met: `remember` takes an idempotency key                                                                       |
| No tool asks for or returns a whole conversation                                         | Met: held by `mcp/test/no-conversation.test.ts`                                                                |

The MCP server's tests check the served `tools/list` for each of these, for every kind of client.

### Test cases

| Rule                                                                                   | Status                                                  |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Exactly 5 positive and 3 negative cases                                                | Met                                                     |
| A positive case has `description`, `prompt`, `tools_triggered` and `expected_behavior` | Met                                                     |
| `tools_triggered` is a comma-separated string of served tool names                     | Met                                                     |
| A negative case has `description` and `prompt`, and says why no tool should run        | Met                                                     |
| The cases pass on the reviewer's account                                               | Left to the operator: seed the sample memories (step 2) |

### Listing, privacy and policy

| Rule                                                                                   | Status                                                                                                                         |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Not a generic one-word name; no "MCP" or "Plugin" suffix; no comparisons or pricing    | Met: "Metaphor" is the product's name. OpenAI may still judge it generic                                                       |
| A working product, not a trial or a demo                                               | Left to the operator: production's sign-in is invite-only during the pilot                                                     |
| A privacy policy that names the data, its purposes, recipients, retention and controls | Left to the operator: the service notice does not yet give a retention period for every processor, or name ChatGPT as a client |
| Support contact that people can reach                                                  | Met: `metaphorlabs.io/contact` and `support@metaphorlabs.io`                                                                   |
| No payment card, health or government ID data, and no credentials                      | Met: the tools are told never to keep a secret, key or password                                                                |
| No tracking beyond what the tools need                                                 | Met                                                                                                                            |
| Suitable for people aged 13 to 17                                                      | Met                                                                                                                            |
| A verified organization, the policy attestations and the countries                     | Left to the operator (steps 1 and 8)                                                                                           |

## Platform features

What ChatGPT offers a plugin, and whether Metaphor uses it, read on 2026-12-08 from [Build your MCP server](https://developers.openai.com/plugins/build/mcp-server), [Build a ChatGPT UI](https://developers.openai.com/plugins/build/chatgpt-ui), [Authentication](https://developers.openai.com/plugins/build/auth), [Optimize metadata](https://developers.openai.com/plugins/guides/optimize-metadata) and the [Reference](https://developers.openai.com/plugins/reference).

| Feature                                        | Used    | Why                                                                                                                                                 |
| ---------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| OAuth 2.1 with DCR, PKCE and resource metadata | Yes     | ChatGPT registers itself and signs the person in. Nothing to copy, and no key to leak.                                                              |
| Server `instructions`                          | Yes     | ChatGPT reads them beside the tools. They carry the person's rules: when to recall, when to remember, what never to keep.                           |
| Tool titles, descriptions and annotations      | Yes     | Descriptions say when to call each tool. Annotations tell ChatGPT that recall only reads and that forget removes.                                   |
| `openai/toolInvocation/invoking` and `invoked` | Yes     | ChatGPT shows "Recalling" and "Recalled" while the tool runs. They are hidden from the model, so they cost no tokens.                               |
| Default prompts                                | Yes     | Three prompts show a new user what to ask.                                                                                                          |
| Idempotent writes                              | Yes     | A retried `remember` finds the memory the first call made.                                                                                          |
| `structuredContent` and `outputSchema`         | No      | The model reads `structuredContent` as it is, beside the text. Recall's text is already its compact form, so both would spend the tokens twice.     |
| A widget (MCP Apps UI)                         | Not yet | A card of what was remembered, with Undo, would help. It needs a UI resource and an undo tool on the MCP server, so it is a change of its own.      |
| Per-tool `securitySchemes`                     | No      | Every tool needs the person signed in, so ChatGPT signs in when it connects. Per-tool schemes serve servers that mix signed-in and anonymous tools. |
| Profile tool (`openai/profile`)                | No      | It serves several accounts in one connection. A connection is one Metaphor account.                                                                 |
| Company knowledge (`search` and `fetch`)       | No      | Those are for document stores. Metaphor's read is `recall`.                                                                                         |
| File inputs (`openai/fileParams`)              | No      | The tools take text only.                                                                                                                           |
| Elicitation                                    | No      | Every tool has what it needs in its call.                                                                                                           |
| MCP prompts and resources                      | No      | ChatGPT uses resources only for widgets, and the pages describe no use of prompts.                                                                  |

### Measured

- **Recall's answer:** at most its budget, 2,000 tokens unless the call asks for up to 10,000. Each line ends with the ID of the memory it came from, about 40 bytes, so forget can name it. Twelve lines of about 20 words came to 1,753 bytes. A remember answers in 48 bytes.
- **What ChatGPT reads before any call:** the instructions, 1,378 characters, and the three tool descriptions, 646, 475 and 552 characters. OpenAI asks that the instructions put what matters most in their first 512 characters. The rule on when to recall starts at character 474, after the rule on how Metaphor sits beside another memory. Moving it first is the operator's choice, since the rules are in the operator's words and every client reads them.
