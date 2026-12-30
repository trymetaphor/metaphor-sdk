---
description: Sign in to Metaphor once, and choose whether it saves and recalls by itself. Or turn everything off.
argument-hint: "[off]"
disable-model-invocation: true
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/dist/setup-main.mjs" *)
---

!`node "${CLAUDE_PLUGIN_ROOT}/dist/setup-main.mjs" --data "${CLAUDE_PLUGIN_DATA}" --session "${CLAUDE_SESSION_ID}" --typed`

Show the person the text above as it is, and nothing more. Don't run any command yourself, and never run setup for them.
