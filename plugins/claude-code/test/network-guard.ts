// Keeps a test run on this machine: no connection to another host, and no browser. Each
// plugin's tests load it (network-guard.setup.ts), and so does every process they start,
// through NODE_OPTIONS. Both are blocked before anything is sent, and written to a log the
// setup reads, so a test that tried fails even when the code under test caught the error.
import childProcess from "node:child_process";
import { appendFileSync, readFileSync, renameSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import { networkInterfaces } from "node:os";
import { basename } from "node:path";
import workerThreads from "node:worker_threads";

/** Where what was blocked is written, one line each. Child processes inherit it. */
const LOG_ENV = "METAPHOR_TEST_NETWORK_LOG";
const LOCAL: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "::1"]);
/** What the platforms open a browser with (src/loopback.ts). */
const OPENERS: ReadonlySet<string> = new Set(["open", "xdg-open", "rundll32", "rundll32.exe"]);
const PRELOAD = `--import=${import.meta.url}`;
const INSTALLED = Symbol.for("metaphor.test.network-guard");

function block(what: string): Error {
  const log = process.env[LOG_ENV];
  if (log !== undefined) appendFileSync(log, `${what}\n`);
  return new Error(
    `The test network guard blocked ${what}. A test gives its own fetch, origin and opener.`,
  );
}

/** What was blocked since this was last read, by this process and those it started. */
export function takeBlocked(): string[] {
  const log = process.env[LOG_ENV];
  if (log === undefined) return [];
  // Moved aside, then read: what a child process writes meanwhile starts a new log for the next
  // read, rather than being emptied unread.
  const taken = `${log}.taken`;
  try {
    renameSync(log, taken);
  } catch (error) {
    if (error instanceof Error && Reflect.get(error, "code") === "ENOENT") return [];
    throw error;
  }
  const text = readFileSync(taken, "utf8");
  rmSync(taken);
  return text.split("\n").filter((line) => line.length > 0);
}

/** Addresses of this machine a test asked to reach, until it ends. */
const own = new Set<string>();

const isLocal = (host: string): boolean => {
  const name = host.replace(/^\[|\]$/g, "").toLowerCase();
  return LOCAL.has(name) || own.has(name);
};

/**
 * Lets the running test connect to `address`, one of this machine's own, as a test of what a
 * server refuses from another interface must. Any other address is refused here.
 */
export function allowOwnAddress(address: string): void {
  const mine = Object.values(networkInterfaces()).some((list) =>
    list?.some((one) => one.address === address),
  );
  if (!mine) throw new Error(`${address} is not an address of this machine`);
  own.add(address.toLowerCase());
}

/** Takes back every address a test was let reach. */
export function forgetOwnAddresses(): void {
  own.clear();
}

/** The host a call to Socket.connect names, or undefined for a local socket's path. */
function hostOf(args: readonly unknown[]): string | undefined {
  // net.connect hands Socket.connect its arguments as one array.
  const first: unknown = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (typeof first === "object" && first !== null) {
    if (typeof Reflect.get(first, "path") === "string") return undefined;
    const host: unknown = Reflect.get(first, "host");
    return typeof host === "string" ? host : "localhost";
  }
  if (typeof first === "number" || (typeof first === "string" && /^\d+$/.test(first))) {
    return typeof args[1] === "string" ? args[1] : "localhost";
  }
  return undefined;
}

/** Every outgoing TCP connection passes here: node:http, node:https, tls, undici and fetch. */
function guardSockets(): void {
  const connect: unknown = Reflect.get(net.Socket.prototype, "connect");
  if (typeof connect !== "function") throw new Error("net.Socket has no connect to guard");
  Reflect.set(net.Socket.prototype, "connect", function (this: net.Socket, ...args: unknown[]) {
    const host = hostOf(args);
    if (host !== undefined && !isLocal(host)) throw block(`a connection to ${host}`);
    return Reflect.apply(connect, this, args);
  });
}

/** fetch is guarded on its own too, so its error names the host rather than "fetch failed". */
function guardFetch(): void {
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if ((url.protocol === "http:" || url.protocol === "https:") && !isLocal(url.hostname)) {
      throw block(`a fetch to ${url.hostname}`);
    }
    return await real(input, init);
  };
}

const withPreload = (options: unknown): string => {
  const given = typeof options === "string" ? options : "";
  return given.includes(PRELOAD) ? given : `${given} ${PRELOAD}`.trim();
};

/** A call's arguments, with the guard added to an environment it gives its child in place of ours. */
function guarded(args: readonly unknown[]): unknown[] {
  return args.map((arg, i) => {
    if (i === 0 || typeof arg !== "object" || arg === null || Array.isArray(arg)) return arg;
    const env: unknown = Reflect.get(arg, "env");
    if (typeof env !== "object" || env === null) return arg;
    return {
      ...arg,
      env: {
        ...env,
        NODE_OPTIONS: withPreload(Reflect.get(env, "NODE_OPTIONS")),
        [LOG_ENV]: process.env[LOG_ENV],
      },
    };
  });
}

/** Blocks a browser opener however it is started, and passes the guard to child processes. */
function guardChildren(): void {
  const names = ["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync", "fork"];
  for (const name of names) {
    const real: unknown = Reflect.get(childProcess, name);
    if (typeof real !== "function") throw new Error(`child_process has no ${name} to guard`);
    const stand = (...args: unknown[]): unknown => {
      // exec takes a whole command line, the others a file.
      const [first = ""] = String(args[0]).split(
        name.startsWith("exec") && !name.includes("File") ? " " : "\n",
      );
      const file = basename(first.replaceAll("\\", "/")).toLowerCase();
      if (OPENERS.has(file)) throw block(`the browser opener ${file}`);
      return Reflect.apply(real, childProcess, guarded(args));
    };
    // util.promisify(execFile) reads its own form off the function.
    for (const key of Object.getOwnPropertySymbols(real)) {
      Reflect.set(stand, key, Reflect.get(real, key));
    }
    Reflect.set(childProcess, name, stand);
  }
  // So `import { spawn } from "node:child_process"` sees the guarded one.
  syncBuiltinESMExports();
}

/** A worker thread loads modules of its own, which none of this reaches, so none is started. */
function guardWorkers(): void {
  Reflect.set(workerThreads, "Worker", function Worker(): never {
    throw block("a worker thread");
  });
  syncBuiltinESMExports();
}

/** Guards this process, once, and writes what it blocks to `log`. */
export function guardNetwork(log: string): void {
  process.env[LOG_ENV] = log;
  process.env.NODE_OPTIONS = withPreload(process.env.NODE_OPTIONS);
  if (Reflect.get(globalThis, INSTALLED) === true) return;
  Reflect.set(globalThis, INSTALLED, true);
  guardSockets();
  guardFetch();
  guardChildren();
  guardWorkers();
}

// Preloaded in a process a test started: the log it inherited is where it writes.
const inherited = process.env[LOG_ENV];
if (inherited !== undefined) guardNetwork(inherited);
