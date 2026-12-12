---
description: Turn Metaphor's automatic capture or recall on or off, see where they stand, or forget what a session captured.
argument-hint: "[status | on | allow | off | forget-session | recall [status | on | allow | off]]"
disable-model-invocation: true
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/dist/command-main.mjs" *)
---

!`node "${CLAUDE_PLUGIN_ROOT}/dist/command-main.mjs" --data "${CLAUDE_PLUGIN_DATA}" --session "${CLAUDE_SESSION_ID}" -- '$0' '$1'`

Show the person the text above as it is, and nothing more. Don't run any command yourself, and never turn capture or recall on.
