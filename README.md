# Metaphor SDK

Open-source clients, tools and the API contract for Metaphor, a long-term memory engine for agents.

This repository is a read-only copy of the `open/` directory in Metaphor's main repository, synced on every change. Open issues here; pull requests are ported by hand.

## Packages

| Path                   | Package                    | What it is                                                          |
| ---------------------- | -------------------------- | ------------------------------------------------------------------- |
| `contract/`            | `@metaphorlabs/contract`   | Zod schemas and the OpenAPI document for the public API             |
| `sdk-ts/`              | `@metaphorlabs/sdk`        | TypeScript client                                                   |
| `sdk-py/`              | `metaphor-sdk` on PyPI     | Python client                                                       |
| `mcp/`                 | `@metaphorlabs/mcp`        | MCP tool definitions and the rules agents follow                    |
| `ai-sdk/`              | `@metaphorlabs/ai-sdk`     | Vercel AI SDK middleware                                            |
| `connectors/`          | `@metaphorlabs/connectors` | Slack, GitHub, Gmail, Google Calendar, Docs and Directory, meetings |
| `brand/`               | `@metaphorlabs/brand`      | Design tokens                                                       |
| `secrets/`             | `@metaphorlabs/secrets`    | The rules that mask credentials before text is stored or sent       |
| `bench/`               | `@metaphorlabs/bench`      | The published benchmark and its runner                              |
| `brain/`               | `@metaphorlabs/brain`      | Imports a folder of markdown into a space                           |
| `plugins/claude-code/` |                            | Claude Code plugin: the remote MCP server and automatic capture     |
| `plugins/chatgpt/`     |                            | ChatGPT plugin: the package OpenAI's plugin directory takes         |
| `plugins/grok/`        |                            | Grok Build plugin: the remote MCP server                            |
| `examples/`            |                            | Runnable examples                                                   |

## Development

You need Node.js 26.15.1 or later with Corepack. The Python SDK also needs [uv](https://docs.astral.sh/uv/).

```sh
corepack enable
pnpm install
pnpm build
```

`pnpm typecheck` and `pnpm test` run the checks. `pnpm-workspace.yaml` and `pnpm-lock.yaml` are generated from the main repository, so dependency versions match what it tests.

## Releases

Versions are set in the main repository. When a sync brings a version that isn't on its registry yet, `.github/workflows/publish.yml` publishes it: npm packages with provenance, and the Python SDK to PyPI. Both use trusted publishing, so no tokens are stored.

## Moved from `@metaphoriclabs`

The packages were published as `@metaphoriclabs/*` until December 2026, and are now `@metaphorlabs/*`. Only `@metaphoriclabs/brand` was ever on npm; it is deprecated and points here. To move, change the scope in your imports and `package.json`:

```sh
npm uninstall @metaphoriclabs/brand
npm install @metaphorlabs/brand
```

## Security

Report a vulnerability privately, as `SECURITY.md` says, never in a public issue.

## License

Apache-2.0. See `LICENSE`.
