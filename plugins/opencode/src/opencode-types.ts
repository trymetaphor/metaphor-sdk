// The parts of OpenCode's V2 plugin API this plugin uses, written out by hand.
//
// The plugin is built for @opencode/plugin 2.4, but imports nothing from it: OpenCode hands `setup`
// its context, and these types are only for checking. Keeping them here means the workspace never
// installs OpenCode's SDK, which brings some 180 packages. They are checked against the published
// 2.4 types before a release (README, "Develop").
//
// Only plugin.ts uses them. core.ts takes plain values, so a V1 adapter could call it unchanged.

export interface Registration {
  readonly dispose: () => Promise<void>;
}

/** `prompt`: a person's message, before it is stored. Its metadata is stored with it. */
export interface SessionPrompt {
  readonly sessionID: string;
  readonly messageID: string;
  prompt: { text: string };
  metadata?: Record<string, unknown>;
}

export interface ContextPart {
  readonly type: string;
  readonly text?: string | null | undefined;
}

/** A message as hooks see it. Its parts are read-only, so the hook replaces the message whole. */
export interface ContextMessage {
  readonly role: string;
  readonly content: ReadonlyArray<ContextPart>;
  readonly metadata?: Record<string, unknown> | undefined;
}

/** `context`: the messages about to go to the agent, which the hook may replace. */
export interface SessionContext {
  readonly sessionID: string;
  messages: ContextMessage[];
}

/** `experimental.idle`: the session stopped, with the background work still running. */
export interface SessionIdle {
  readonly sessionID: string;
  readonly background: ReadonlyArray<unknown>;
}

export interface SessionHooks {
  readonly prompt: SessionPrompt;
  readonly context: SessionContext;
  readonly "experimental.idle": SessionIdle;
}

/** What `session.get` answers. A child session, a subagent's, has a parent. */
export interface SessionInfo {
  readonly id: string;
  readonly parentID?: string | undefined;
  readonly location?: { readonly directory?: string | undefined } | undefined;
  /** When it was created, in milliseconds. */
  readonly time?: { readonly created?: number | undefined } | undefined;
}

/** One entry of `session.context`: what the session holds, in order. */
export interface SessionEntry {
  readonly id: string;
  readonly type: string;
  readonly text?: string;
  readonly finish?: string;
  readonly content?: ReadonlyArray<ContextPart>;
}

export interface McpRemote {
  readonly type: "remote";
  readonly url: string;
}

export interface McpEditor {
  get(name: string): unknown;
  set(name: string, config: McpRemote): void;
}

export interface PluginContext {
  readonly session: {
    readonly hook: <Name extends keyof SessionHooks>(
      name: Name,
      callback: (input: SessionHooks[Name]) => Promise<void> | void,
    ) => Promise<Registration>;
    readonly get: (input: { sessionID: string }) => Promise<SessionInfo>;
    readonly context: (input: { sessionID: string }) => Promise<ReadonlyArray<SessionEntry>>;
    readonly instructions: {
      readonly entry: {
        readonly put: (input: { sessionID: string; key: string; value: string }) => Promise<void>;
        readonly remove: (input: { sessionID: string; key: string }) => Promise<void>;
      };
    };
  };
  readonly mcp: {
    readonly transform: (callback: (editor: McpEditor) => void) => Promise<Registration>;
  };
}

/** What `setup` may answer: a cleanup OpenCode runs when it unloads the plugin. */
export type Cleanup = () => Promise<void> | void;

export interface Plugin {
  readonly id: string;
  readonly setup: (context: PluginContext) => Promise<Cleanup | undefined>;
}
