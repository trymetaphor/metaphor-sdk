#!/bin/sh
# Refuses a tool call to the memory server in mcp.json once setup has run on this Mac: that server
# may still be signed in as whoever used Cursor here last. Setup's own server (local-tools/) serves
# instead. Any other server's call is left to Cursor.
#
# Cursor lets a call through when its hook can't run, so this needs no Node: without it a Node hook
# fails, and the last person's memory answers. Making the hook fail closed instead would block every
# other MCP server of a person who has no Node.
#
# It reads a beforeMCPExecution event on stdin and prints one JSON object. It never answers "allow",
# which could stand in for the person's own yes. The data folder is the one src/data-dir.ts names.
# Setup is for macOS alone, so anywhere else that folder isn't there and nothing is refused.

LC_ALL=C
export LC_ALL

# The address, on any port, and with the dot that may end a full host name. A quote inside the tool's
# input is escaped, so words there can't pass for the address. JSON may put new lines around the colon
# and a backslash before each slash: -z reads the event as one piece, and all of it either way.
url='"(mcp_server_)?url"[[:space:]]*:[[:space:]]*"'
ours="$url"'https?:\\?/\\?/([^/?#"]*@)?mcp\.metaphorlabs\.io\.?(:[0-9]*)?[\/?#"]'
# JSON may also write a plain letter as a code, which nothing needs to. A host written so can't be read
# here, so it counts as ours.
coded="$url"'([^/?#"]*//)?[^/?#"]*\\u00[0-7]'
# When Cursor 3.36 fails to read its servers' settings, it still makes the call, but its event has no
# address: the server's own name stands as the command. This is the name of the one in mcp.json, here
# or in the person's own. Setup's is plugin-metaphor-local-tools-metaphor.
named='"command"[[:space:]]*:[[:space:]]*"(plugin-metaphor-|user-|project-[^"]*-)?metaphor"'
/usr/bin/grep -Eiz -e "$ours" -e "$coded" -e "$named" >/dev/null
# 1 is no match. Anything higher is a search that failed, which says nothing of whose server it is.
[ $? -eq 1 ] && { echo '{}'; exit 0; }

data="$HOME/Library/Application Support/Metaphor/cursor"
owner=
[ -f "$data/tools-owner" ] && read -r owner <"$data/tools-owner"
mark="$data/signed-in-since.json"
if [ "$owner" != plugin ]; then
  # `allow` leaves a mark too, and signs in no tools: this server is then the person's own. The mark is
  # JSON the plugin writes with no spaces, and no text in it is a person's.
  if { [ ! -e "$mark" ] && [ ! -L "$mark" ]; } || /usr/bin/grep -q '"from":"allow"' "$mark" 2>/dev/null; then
    echo '{}'
    exit 0
  fi
fi

if [ -f "$data/tools-signed-in" ]; then
  say='Setup added its own Metaphor tools here. Use those. If there are none, open a folder, or quit Cursor and open it again.'
else
  say="Metaphor is signed out, so it isn't recalling or saving. Run node <plugin>/dist/command.mjs setup to sign in again."
fi
# Cursor 3.36 passes on only the first of the two.
printf '{"permission":"deny","user_message":"%s","agent_message":"%s"}\n' "$say" "$say"
