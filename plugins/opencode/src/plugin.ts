// The OpenCode plugin: OpenCode's hooks, wired to core.ts.
//
// This is the only file that knows OpenCode's V2 plugin API (@opencode/plugin 2.4). It reads each
// hook's values, hands them to the core, and puts the core's answer where OpenCode reads it.
//
// - MCP: Metaphor's server is added under `metaphor`, unless the person configured one there.
// - `prompt`: capture keeps the prompt, and recall's lines are kept in the message's metadata.
// - `context`: each prompt's recalled lines go to the agent as a text part of that prompt, never
//   as a system part, since they are the person's data and not instructions.
// - `experimental.idle`: the turn's final reply goes to capture. Capture rests on this hook, so
//   setup fails, loudly, where OpenCode no longer offers it.
// - The session's instructions say which of capture and recall run in it.

import { homedir } from "node:os";
import { useHost } from "@metaphorlabs/claude-code-plugin/core";
import { pluginDataDir } from "@metaphorlabs/plugin-core/data-dir";
import { MAX_INJECTED_CHARS, RECALLED_TAG } from "@metaphorlabs/plugin-core/recall";
import { Core, type CoreOptions, type Entry, type Session } from "./core.ts";
import { OPENCODE } from "./host.ts";
import type {
  ContextMessage,
  Plugin,
  PluginContext,
  Registration,
  SessionEntry,
  SessionInfo,
} from "./opencode-types.ts";

/** The name Metaphor's MCP server is added under. */
export const MCP_NAME = "metaphor";

/** Production's MCP server. tooling/checks/mcp-address.test.ts holds it to production. */
export const MCP_ADDRESS = "https://mcp.metaphorlabs.io/mcp";

/** The key the plugin keeps its part of a message's metadata under. */
export const METADATA_KEY = "metaphor";

/** The hook capture rests on. */
export const IDLE_HOOK = "experimental.idle" as const;

/** Why setup stops where OpenCode has no idle hook. */
export const NO_IDLE_HOOK =
  "Metaphor can't capture in this version of OpenCode: its experimental.idle hook is gone, so the plugin can't tell when a turn ends. Update the Metaphor plugin, or remove it from your OpenCode config.";

/**
 * The shape recall writes: two newlines, then the block, whose lines hold no angle bracket
 * (recall's `neutral`). Anything else could close the block early or open a tag of its own.
 */
const RECALLED = new RegExp(`^\\n\\n<${RECALLED_TAG}>\\n[^<>]*\\n</${RECALLED_TAG}>$`);

/** The recalled text a message's metadata holds, only when it is in the shape recall writes. */
export function recalledOf(metadata: Record<string, unknown> | undefined): string | undefined {
  const ours = metadata?.[METADATA_KEY];
  if (typeof ours !== "object" || ours === null) return undefined;
  const text: unknown = Reflect.get(ours, "recalled");
  if (typeof text !== "string") return undefined;
  // Recall writes at most its block's cap and the two newlines before it.
  if (text.length > 2 + MAX_INJECTED_CHARS) return undefined;
  return RECALLED.test(text) ? text : undefined;
}

/** A message with its recalled lines added as a last text part, or the message as it was. */
export function withRecalled(message: ContextMessage): ContextMessage {
  if (typeof message !== "object" || message === null || message.role !== "user") return message;
  if (!Array.isArray(message.content)) return message;
  const text = recalledOf(message.metadata);
  if (text === undefined) return message;
  return { ...message, content: [...message.content, { type: "text", text }] };
}

/** Metadata without the plugin's own key: only the prompt hook puts a recalled block there. */
function withoutOurs(metadata: Record<string, unknown>): Record<string, unknown> {
  if (!Object.hasOwn(metadata, METADATA_KEY)) return metadata;
  const { [METADATA_KEY]: _, ...rest } = metadata;
  return rest;
}

/** Whether OpenCode answered a hook with a registration that can be undone. */
function isRegistration(value: unknown): value is Registration {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "dispose") === "function"
  );
}

function sessionOf(info: SessionInfo): Session {
  const directory = info.location?.directory;
  const created = info.time?.created;
  return {
    id: info.id,
    parentID: typeof info.parentID === "string" ? info.parentID : undefined,
    directory: typeof directory === "string" ? directory : undefined,
    created: typeof created === "number" ? created : undefined,
  };
}

function entriesOf(context: ReadonlyArray<SessionEntry>): Entry[] {
  if (!Array.isArray(context)) return [];
  return context.map((entry) => ({
    id: entry.id,
    type: entry.type,
    finish: entry.finish,
    content: entry.content,
  }));
}

/** The plugin, with what a test may set in place of this machine's. */
export function pluginFor(options: Partial<CoreOptions> = {}): Plugin {
  return {
    id: "metaphor",
    async setup(context: PluginContext) {
      const home = options.home ?? homedir();
      const dataDir =
        "dataDir" in options ? options.dataDir : pluginDataDir("opencode", process.env);
      const core = new Core({ env: process.env, ...options, home, dataDir });
      useHost({ ...OPENCODE, remotes: (root) => core.knownRemotes(root) });
      const registered: Registration[] = [];
      let disposed: Promise<void> | undefined;
      // Each registration is undone once, however often OpenCode asks, and one that fails, even
      // by throwing at once, never stops the others.
      const dispose = (): Promise<void> => {
        if (disposed === undefined) {
          disposed = Promise.allSettled(
            registered.map(async (registration) => registration.dispose()),
          ).then(() => undefined);
        }
        return disposed;
      };
      try {
        registered.push(
          await context.mcp.transform((editor) => {
            if (editor.get(MCP_NAME) === undefined) {
              editor.set(MCP_NAME, { type: "remote", url: MCP_ADDRESS });
            }
          }),
        );
        registered.push(
          await context.session.hook("prompt", async (event) => {
            const startedAt = performance.now();
            if (event.metadata !== undefined) event.metadata = withoutOurs(event.metadata);
            try {
              const session = sessionOf(await context.session.get({ sessionID: event.sessionID }));
              const told = tell(context, core, session).catch(() => core.countError());
              const part = await core.onPrompt({
                session,
                messageID: event.messageID,
                text: event.prompt.text,
                startedAt,
              });
              await told;
              if (part !== undefined) {
                event.metadata = { ...event.metadata, [METADATA_KEY]: { recalled: part } };
              }
            } catch {
              core.countError();
            }
          }),
        );
        registered.push(
          await context.session.hook("context", (event) => {
            try {
              event.messages = event.messages.map(withRecalled);
            } catch {
              core.countError();
            }
          }),
        );
        let idle: unknown;
        try {
          idle = await context.session.hook(IDLE_HOOK, async (event) => {
            const turn = core.idleTurn(event.sessionID, event.background);
            if (turn === undefined) return;
            try {
              const [info, entries] = await Promise.all([
                context.session.get({ sessionID: event.sessionID }),
                context.session.context({ sessionID: event.sessionID }),
              ]);
              core.onReply({ session: sessionOf(info), turn, entries: entriesOf(entries) });
            } catch {
              core.countError();
            } finally {
              core.doneReading(event.sessionID);
            }
          });
        } catch (error) {
          throw new Error(NO_IDLE_HOOK, { cause: error });
        }
        // An OpenCode that answers no registration doesn't run the hook either.
        if (!isRegistration(idle)) throw new Error(NO_IDLE_HOOK);
        registered.push(idle);
      } catch (error) {
        await dispose();
        throw error;
      }
      return dispose;
    },
  };
}

/** Puts or removes the session's line saying which of capture and recall run in it. */
async function tell(context: PluginContext, core: Core, session: Session): Promise<void> {
  const change = core.instructionsFor(session);
  if (change === undefined) return;
  const entry = context.session.instructions.entry;
  if ("put" in change)
    await entry.put({ sessionID: session.id, key: METADATA_KEY, value: change.put });
  else await entry.remove({ sessionID: session.id, key: METADATA_KEY });
}
