# Security

## Reporting a vulnerability

Report a vulnerability privately, never in a public issue, pull request or discussion. Open a private report at [github.com/trymetaphor/metaphor-sdk/security/advisories/new](https://github.com/trymetaphor/metaphor-sdk/security/advisories/new), or email [support@metaphorlabs.io](mailto:support@metaphorlabs.io). Include:

- what is affected: a package and its version, a plugin, or a hosted endpoint
- how to reproduce it, with the smallest example you have
- what an attacker could do with it

Don't send real credentials or someone else's data. If you found a live key or token, say where it is and we will revoke it.

We will confirm we got your report, keep you told while we fix it, and credit you when the fix is out unless you ask us not to. Please give us a chance to fix it before you publish.

## What secret masking does not promise

The plugins and `@metaphorlabs/secrets` hide the passwords and keys they recognise. No set of rules recognises every one. Don't rely on them to keep a secret out of Metaphor: don't put it in. If one was saved, change it first, then forget what holds it.

A secret that the rules miss is worth reporting, with a made-up value of the same shape.

## Security incidents

If a breach of security affects a business's data, we tell that business without undue delay, and within 72 hours of becoming aware of it. The [security policy](https://metaphorlabs.io/security/) says what else we do, and what we don't promise.

## What this covers

- the code in this repository: the SDKs, the API contract, the MCP tool definitions, the connectors, the secret-masking rules and the agent plugins
- Metaphor's hosted service, which these clients reach: `api.metaphorlabs.io`, `mcp.metaphorlabs.io` and `app.metaphorlabs.io`

## Supported versions

Fixes go into the next release of each package and plugin. Only the latest release is supported, so update to it.
