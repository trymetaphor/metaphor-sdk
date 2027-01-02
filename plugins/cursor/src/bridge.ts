// The memory tools as a local MCP server, once setup has signed in (setup.ts). Cursor starts it and
// holds both ends of its pipe: a message is one line of JSON on stdin, and an answer one line on
// stdout. It passes the messages the tools need to Metaphor's MCP server with the tools' own grant,
// and the answers back.
//
// It opens no port, so nothing but the Cursor that started it can reach it. The token is read from
// the keychain for each message and sent to Metaphor alone: never in an argument, the environment,
// an answer or a log. It sends to one address and follows no redirect.
//
// Each message asks again whether this Cursor may use the sign-in, before and after the token is
// read. Setup marks a sign-in before it keeps the grant, so one made meanwhile is caught.

import {
  CaptureError,
  type Fetch,
  type GrantStore,
  PRODUCTION_ORIGIN,
  request,
} from "@metaphorlabs/claude-code-plugin/core";
import {
  markedBy,
  mayUseTools,
  PLUGIN_VERSION,
  signedOutText,
  toolsToken,
} from "@metaphorlabs/claude-code-plugin/setup";
import { MCP_PROTOCOL_VERSION } from "@metaphorlabs/plugin-core/recall";
import { cursorSetup } from "./setup.ts";

/** The longest message taken: what Metaphor's server takes (apps/mcp-core, MAX_MCP_BODY). */
export const MAX_MESSAGE_BYTES = 640 * 1024;
/** The longest line read. One over MAX_MESSAGE_BYTES is read for its ID, to refuse it by. */
export const MAX_LINE_BYTES = 8 * 1024 * 1024;
/** How long an answer may take. A memory given up on may still be kept, then saved again. */
const ANSWER_MS = 60_000;

/**
 * Never `metaphor-<agent>/`, which the server takes for the plugin's own recall: it then gives each
 * memory as one line. What the agent asks for comes as any other agent's does.
 */
const TOOLS_AGENT = `cursor-metaphor-tools/${PLUGIN_VERSION}`;

/** How often a refused token is renewed. A server that refuses each new one gets no more. */
const REFUSED_MS = 60_000;

/** The messages passed on. Any other is answered here, so a new one is a choice. */
const PASSED: ReadonlySet<string> = new Set(["initialize", "tools/list", "tools/call"]);

const VERSION = /^\d{4}-\d{2}-\d{2}$/;

const TOO_OLD =
  "Metaphor was set up after this Cursor started. Quit Cursor and open it again to use it.";
/** Where Cursor's start can't be found, only what started after the computer did is surely new. */
const RESTART =
  "Metaphor can't tell if this Cursor started before setup. Restart your computer to use it.";
/** Where nothing says when anything started, a restart wouldn't help either. */
const CANT_TELL = `Metaphor can't tell when Cursor started here. Run ${cursorSetup.command} off, then sign in from Cursor's MCP settings.`;
const UNREACHABLE = "Metaphor couldn't be reached. Try again later.";
const UNAVAILABLE = "Metaphor is not available. Try again later.";

export interface BridgeContext {
  readonly dataDir: string;
  /** What said when this Cursor started: itself, the computer's start, or nothing. */
  readonly startedFrom: "cursor" | "computer" | undefined;
  /** The tools' sign-in. */
  readonly store: GrantStore;
  /** Starts the detached renewer (tools-refresh-main.ts). */
  readonly startRenewal: (refused?: number) => void;
  /** Takes one line for Cursor. */
  readonly write: (line: string) => void;
  readonly fetch?: Fetch;
  readonly origin?: string;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

type Id = string | number;

const own = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null && Object.hasOwn(value, name)
    ? Reflect.get(value, name)
    : undefined;

const isId = (value: unknown): value is Id =>
  typeof value === "string" || (typeof value === "number" && Number.isFinite(value));

const failure = (id: Id | null, code: number, message: string): string =>
  JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } });

/** JSON-RPC's codes for a message that isn't JSON, isn't a request, and names no known method. */
const NOT_JSON = -32700;
const NOT_A_REQUEST = -32600;
const NO_SUCH_METHOD = -32601;
/** The first of the codes it leaves to a server. */
const NOT_SERVED = -32000;

export class Bridge {
  readonly #context: BridgeContext;
  /** The version Cursor and the server settled on, sent with every message after it. */
  #version = MCP_PROTOCOL_VERSION;
  readonly #asked = new Map<Id, AbortController>();
  /**
   * The reads of the token under way, by the token the server refused, if it did. Calls made meanwhile
   * share one, so they start one renewer.
   */
  readonly #reading = new Map<string | undefined, Promise<string | undefined>>();
  /** The last token renewed for being refused, and when. */
  #refused: { readonly token: string; readonly at: number } | undefined;

  constructor(context: BridgeContext) {
    this.#context = context;
  }

  /** Takes one line from Cursor, and writes its answer when it needs one. Never throws. */
  async take(line: string): Promise<void> {
    const answer = await this.#answer(line);
    if (answer !== undefined) this.#context.write(answer);
  }

  async #answer(line: string): Promise<string | undefined> {
    if (line.trim() === "") return undefined;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return failure(null, NOT_JSON, "The message is not JSON");
    }
    const method = own(message, "method");
    const id = own(message, "id");
    if (own(message, "jsonrpc") !== "2.0" || typeof method !== "string") {
      return failure(null, NOT_A_REQUEST, "The message is not a request");
    }
    if (id === undefined) {
      if (method === "notifications/cancelled")
        this.#cancel(own(own(message, "params"), "requestId"));
      return undefined;
    }
    if (!isId(id)) return failure(null, NOT_A_REQUEST, "The message is not a request");
    if (Buffer.byteLength(line) > MAX_MESSAGE_BYTES) {
      return failure(id, NOT_A_REQUEST, "The message is too long");
    }
    if (method === "ping") return JSON.stringify({ jsonrpc: "2.0", id, result: {} });
    if (!PASSED.has(method)) return failure(id, NO_SUCH_METHOD, "Method not found");
    // Two under one ID couldn't be told apart, by Cursor or by a cancel.
    if (this.#asked.has(id)) return failure(id, NOT_A_REQUEST, "The ID is in use");
    const asked = new AbortController();
    this.#asked.set(id, asked);
    try {
      const params = own(message, "params");
      const answer = await this.#pass(id, method, params, asked.signal);
      // Cursor takes no answer to one it cancelled.
      return asked.signal.aborted ? undefined : answer;
    } finally {
      this.#asked.delete(id);
    }
  }

  #cancel(id: unknown): void {
    if (isId(id)) this.#asked.get(id)?.abort();
  }

  /**
   * The tools' token, or what the person has to do to get one. `refused` is one the server has just
   * refused: another is asked for then.
   */
  async #token(refused?: string): Promise<{ readonly token: string } | { readonly said: string }> {
    const { dataDir, store, startedFrom } = this.#context;
    const may = (): boolean => mayUseTools(dataDir, process.env);
    // Signed in, but not for this Cursor. Without setup's mark no Cursor may use the sign-in, however
    // new, so only another setup helps.
    const notUsed = (): string => {
      if (may() || store.notedFor() === undefined || markedBy(dataDir) !== "setup") {
        return signedOutText();
      }
      if (startedFrom === undefined) return CANT_TELL;
      return startedFrom === "cursor" ? TOO_OLD : RESTART;
    };
    try {
      if (!may()) return { said: notUsed() };
      let reading = this.#reading.get(refused);
      if (reading === undefined) {
        reading = this.#read(refused).finally(() => this.#reading.delete(refused));
        this.#reading.set(refused, reading);
      }
      const token = await reading;
      if (token !== undefined && may()) return { token };
      // Still kept, so the server hasn't ended it: its token couldn't be renewed just now.
      const kept = may() && !store.ended() && (await store.read(this.#now())) !== undefined;
      return { said: kept && may() ? UNREACHABLE : notUsed() };
    } catch {
      return { said: "Your keychain is locked. Unlock it, then try again." };
    }
  }

  #now(): number {
    return (this.#context.now ?? Date.now)();
  }

  #read(refused: string | undefined): Promise<string | undefined> {
    const { store, startRenewal, now, sleep } = this.#context;
    return toolsToken({
      store,
      startRenewal,
      refused,
      ...(now === undefined ? {} : { now }),
      ...(sleep === undefined ? {} : { sleep }),
    });
  }

  async #pass(id: Id, method: string, params: unknown, signal: AbortSignal): Promise<string> {
    let got = await this.#token();
    if ("said" in got) return told(id, method, got.said);
    let answer = await this.#ask(id, method, params, signal, got.token);
    // The token may have ended by the server's clock, or the server may have slipped. Nothing ran, so
    // the message goes once more under a new token. A new one refused too waits its minute.
    if (answer === "refused" && this.#mayRenew(got.token)) {
      got = await this.#token(got.token);
      if ("said" in got) return told(id, method, got.said);
      if (signal.aborted) return told(id, method, UNAVAILABLE);
      answer = await this.#ask(id, method, params, signal, got.token);
    }
    return answer === "refused" ? told(id, method, UNAVAILABLE) : answer;
  }

  /** Whether `token`, just refused, may be renewed now. Calls refused together share one renewal. */
  #mayRenew(token: string): boolean {
    const last = this.#refused;
    if (last?.token === token) return true;
    if (last !== undefined && this.#now() - last.at < REFUSED_MS) return false;
    this.#refused = { token, at: this.#now() };
    return true;
  }

  /** The server's answer to a message sent under `token`, or that it refused the token. */
  async #ask(
    id: Id,
    method: string,
    params: unknown,
    signal: AbortSignal,
    token: string,
  ): Promise<string | "refused"> {
    const { origin = PRODUCTION_ORIGIN, fetch: fetchFn = fetch } = this.#context;
    let status: number;
    let json: unknown;
    try {
      ({ status, json } = await request(fetchFn, new URL("/mcp", origin), {
        method: "POST",
        headers: {
          "user-agent": TOOLS_AGENT,
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": this.#version,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id,
          method,
          ...(params === undefined ? {} : { params }),
        }),
        timeoutMs: ANSWER_MS,
        signal,
      }));
    } catch (error) {
      const away = error instanceof CaptureError && error.code === "network";
      return told(id, method, away ? UNREACHABLE : UNAVAILABLE);
    }
    if (status === 401) return "refused";
    const result = own(json, "result");
    const error = own(json, "error");
    if (own(json, "jsonrpc") !== "2.0" || own(json, "id") !== id) {
      return told(id, method, UNAVAILABLE);
    }
    if (result === undefined && error === undefined) return told(id, method, UNAVAILABLE);
    if (method === "initialize") this.#settle(own(result, "protocolVersion"));
    try {
      const answer = JSON.stringify({
        jsonrpc: "2.0",
        id,
        ...(result === undefined ? { error } : { result }),
      });
      // A server that repeats what it was sent never gives the token to the agent.
      return answer.includes(token) ? told(id, method, UNAVAILABLE) : answer;
    } catch {
      // Node 24 can read an answer nested deeper than it can write.
      return told(id, method, UNAVAILABLE);
    }
  }

  #settle(version: unknown): void {
    if (typeof version === "string" && VERSION.test(version)) this.#version = version;
  }
}

/** `text` as the answer to a message that wasn't passed on: a call's words reach the agent. */
function told(id: Id, method: string, text: string): string {
  if (method !== "tools/call") return failure(id, NOT_SERVED, text);
  const result = { content: [{ type: "text", text }], isError: true };
  return JSON.stringify({ jsonrpc: "2.0", id, result });
}

/** Splits what comes on stdin into lines, holding no more than one line's worth. */
export class Lines {
  #held: Buffer[] = [];
  #size = 0;
  #over = false;
  readonly #take: (line: string) => void;

  constructor(take: (line: string) => void) {
    this.#take = take;
  }

  push(chunk: Buffer): void {
    let from = 0;
    for (let at = chunk.indexOf(10); at !== -1; at = chunk.indexOf(10, from)) {
      this.#hold(chunk.subarray(from, at));
      this.#end();
      from = at + 1;
    }
    this.#hold(chunk.subarray(from));
  }

  #hold(part: Buffer): void {
    this.#size += part.byteLength;
    // What is kept is no longer JSON, so it is refused, and the rest of the line is let go.
    if (this.#over) return;
    this.#held.push(part);
    this.#over = this.#size > MAX_LINE_BYTES;
  }

  #end(): void {
    const line = Buffer.concat(this.#held).toString("utf8");
    this.#held = [];
    this.#size = 0;
    this.#over = false;
    this.#take(line);
  }
}
