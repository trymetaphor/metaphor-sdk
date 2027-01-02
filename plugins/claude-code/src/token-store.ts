// Where the plugin keeps its capture grant (docs/auto-capture-design.md, section 2).
//
// The grant is one JSON record: the refresh token, the current access token and the endpoints
// it was issued by. It is kept, in order of preference:
//
// - macOS: the login keychain, through /usr/bin/security.
// - Linux: the Secret Service (GNOME Keyring, KWallet), through secret-tool, when it is
//   installed and a keyring answers.
// - Anywhere else, or when neither works: `grant.json` in the plugin's data directory, 0600 in a
//   0700 directory. Windows lands here: its Credential Manager has no command that takes a
//   secret other than as an argument. The person is warned once, through the warning sink.
//
// A secret never goes in a process's arguments, where other programs of the same user can read
// it. secret-tool reads it from stdin. `security` takes a password only as an argument, so it is
// given its commands on stdin in its interactive mode (`security -i`), as go-keyring does; the
// command holds only fixed names and the record in hex, so nothing in it can be read as another
// argument. Neither is ever run through a shell.
//
// `security -i` exits 0 even when a command fails, so every write is read back and compared.
//
// A keychain is the computer user's, and one user may have several data folders, one for each
// CLAUDE_CONFIG_DIR. Each folder has its own sign-in, in entries only it names (keychain-entry.ts).
// One that an earlier version kept in the keychain names no folder, so it is never used here. An off
// ends it, only where that version was signed in to in this folder. One it kept in this folder's file is this folder's, and goes on.

import { execFile } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { delimiter, join } from "node:path";
import { CLAUDE_CODE, host } from "./host.ts";
import { claimEntry, entryOf, entryUnclear } from "./keychain-entry.ts";
import { GRANT_FILE, noted, OFF_FILE, OLDER_SIGNED_IN_FILE, SIGNED_IN_FILE } from "./policy.ts";
import { mayUseClient, signInMark } from "./signed-in-since.ts";
import { writeAtomic } from "./spool.ts";

/** The capture grant, as the sign-in got it and each refresh updates it. */
export interface Grant {
  /** The MCP host the grant is for, such as https://mcp.metaphorlabs.io. */
  readonly origin: string;
  readonly clientId: string;
  readonly tokenEndpoint: string;
  readonly revocationEndpoint: string | undefined;
  readonly refreshToken: string;
  readonly accessToken: string;
  /** When the access token ends, in milliseconds since the epoch. */
  readonly accessExpiresAt: number;
  /** When the person said yes, in milliseconds since the epoch. The grant ends 90 days on. */
  readonly grantedAt: number;
}

/** Every grant ends this long after the person said yes, however often it is refreshed (D6). */
export const MAX_GRANT_AGE_MS = 90 * 24 * 60 * 60 * 1000;

/** The file the grant falls back to, in the plugin's data directory. */
export { GRANT_FILE };

/** Present once the person has been warned that the grant is kept in a file. */
const WARNED_FILE = "grant-file-warned";

/**
 * Which grant a store keeps. Capture's grant holds the `capture` scope and sends turns. Recall's
 * holds `memory`, for a plugin that recalls before a prompt, and is kept apart: its own keychain
 * account, file and marker, so turning capture off never revokes it and signing in for recall
 * never marks capture signed in. The memory tools' holds `memory` too, and is kept apart from
 * recall's for the same reason (one-allow.ts).
 */
export type Slot = "capture" | "recall" | "tools";

export const RECALL_GRANT_FILE = "recall-grant.json";
export const RECALL_SIGNED_IN_FILE = "recall-sign-in";
/** The name earlier versions use. */
export const OLDER_RECALL_SIGNED_IN_FILE = "recall-signed-in";
const RECALL_WARNED_FILE = "recall-grant-file-warned";

export const TOOLS_GRANT_FILE = "tools-grant.json";
export const TOOLS_SIGNED_IN_FILE = "tools-signed-in";

/** Whether setup signed the memory tools in here, by its note. */
export const toolsSignedIn = (dataDir: string): boolean =>
  existsSync(join(dataDir, TOOLS_SIGNED_IN_FILE));
const TOOLS_WARNED_FILE = "tools-grant-file-warned";

export const CAPTURE_LOST_FILE = "capture-lost";
export const RECALL_LOST_FILE = "recall-lost";

interface SlotPlaces {
  readonly grantFile: string;
  readonly signedInFile: string;
  /** The name of an earlier version's note, which is always empty, where it has the use. */
  readonly olderSignedInFile?: string;
  readonly warnedFile: string;
  /** Written by the person's off, and removed only once a new sign-in is kept. */
  readonly endedFile: string;
  /** Written when a renewal found the sign-in over, until the person is told or signs in again. */
  readonly lostFile: string;
  /** Written to turn the use off, where a file alone does. */
  readonly offFile?: string;
  /** Read when the store is made, after the entry point named its host. */
  readonly account: () => string;
  readonly label: string;
  readonly warning: () => string;
}

const SLOTS: Readonly<Record<Slot, SlotPlaces>> = {
  capture: {
    grantFile: GRANT_FILE,
    signedInFile: SIGNED_IN_FILE,
    olderSignedInFile: OLDER_SIGNED_IN_FILE,
    offFile: OFF_FILE,
    endedFile: "capture-ended",
    lostFile: CAPTURE_LOST_FILE,
    warnedFile: WARNED_FILE,
    account: () => host().keychainAccount,
    label: "Metaphor capture",
    warning: () => fileWarningOf(host().command),
  },
  recall: {
    grantFile: RECALL_GRANT_FILE,
    signedInFile: RECALL_SIGNED_IN_FILE,
    olderSignedInFile: OLDER_RECALL_SIGNED_IN_FILE,
    endedFile: "recall-ended",
    lostFile: RECALL_LOST_FILE,
    warnedFile: RECALL_WARNED_FILE,
    account: () => `${host().keychainAccount}-recall`,
    label: "Metaphor recall",
    warning: () => fileWarningOf(host().command, "recall"),
  },
  tools: {
    grantFile: TOOLS_GRANT_FILE,
    signedInFile: TOOLS_SIGNED_IN_FILE,
    endedFile: "tools-ended",
    lostFile: "tools-lost",
    warnedFile: TOOLS_WARNED_FILE,
    account: () => `${host().keychainAccount}-tools`,
    label: "Metaphor memory tools",
    warning: () =>
      "This machine has no system keychain, so the Metaphor sign-in is kept in files only your " +
      "user can read, in the plugin's data directory.",
  },
};

/** Whether a recall grant is kept, without opening the keychain. */
export const recallSignedIn = (dataDir: string): boolean =>
  noted(dataDir, RECALL_SIGNED_IN_FILE, OLDER_RECALL_SIGNED_IN_FILE, RECALL_GRANT_FILE);

/** The lock the memory tools' grant is renewed and replaced under. A page's sign-in holds it too. */
export const TOOLS_LOCK = "tools.lock";

/**
 * The keychain item's service, and Claude Code's account. Each agent keeps its grant under its
 * own account (host.ts), a fixed name made of letters and `-`, safe to put in a command.
 */
export const KEYCHAIN_SERVICE = "io.metaphorlabs.capture";
export const KEYCHAIN_ACCOUNT = CLAUDE_CODE.keychainAccount;

/** How long one keychain command may take. A locked keychain that prompts is a failure. */
const KEYCHAIN_TIMEOUT_MS = 10_000;

/** Runs a program with arguments and optional stdin, never through a shell. */
export type Runner = (
  file: string,
  args: readonly string[],
  stdin?: string,
) => Promise<{ readonly code: number; readonly stdout: string; readonly stderr?: string }>;

export const runFile: Runner = (file, args, stdin) =>
  new Promise((resolve) => {
    const child = execFile(
      file,
      [...args],
      { timeout: KEYCHAIN_TIMEOUT_MS, encoding: "utf8", maxBuffer: 1024 * 1024, shell: false },
      (error, stdout, stderr) => {
        const code = error === null ? 0 : typeof error.code === "number" ? error.code : Number.NaN;
        resolve({
          code,
          stdout: typeof stdout === "string" ? stdout : "",
          stderr: typeof stderr === "string" ? stderr : "",
        });
      },
    );
    child.stdin?.on("error", () => {
      // The program exited before reading; its exit code says so.
    });
    child.stdin?.end(stdin ?? "");
  });

/**
 * What reading one place gives. `missing` means the place surely holds no grant; any other
 * failure (a locked keychain, a timeout, a file that can't be read) is `unreadable`, and says
 * nothing about whether the person is signed in.
 */
export type Kept =
  | { readonly status: "kept"; readonly record: string }
  | { readonly status: "missing" }
  | { readonly status: "unreadable" };

const MISSING: Kept = { status: "missing" };
const UNREADABLE: Kept = { status: "unreadable" };

/**
 * The grant is kept somewhere that couldn't be read just now. It may still be valid, so it is
 * neither used nor deleted. Carries no part of the grant.
 */
export class GrantUnreadableError extends Error {
  constructor() {
    super("The capture sign-in couldn't be read from where it is kept.");
    this.name = "GrantUnreadableError";
  }
}

/** One place a grant can be kept. */
export interface Backend {
  readonly kind: "keychain" | "secret-service" | "file";
  read(): Promise<Kept>;
  /** Whether the record was kept. */
  write(record: string): Promise<boolean>;
  remove(): Promise<void>;
}

const HEX = /^[0-9a-f]*$/;

/** `security`'s exit code for errSecItemNotFound: the only answer that means no item. */
const SECURITY_ITEM_NOT_FOUND = 44;

/** Whether reading back gave exactly `record`. */
function isRecord(kept: Kept, record: string): boolean {
  return kept.status === "kept" && kept.record === record;
}

/** The macOS login keychain, through /usr/bin/security. */
export function macKeychain(
  run: Runner = runFile,
  security = "/usr/bin/security",
  account: string = host().keychainAccount,
): Backend {
  const read = async (): Promise<Kept> => {
    const found = await run(security, [
      "find-generic-password",
      "-s",
      KEYCHAIN_SERVICE,
      "-a",
      account,
      "-w",
    ]);
    if (found.code === SECURITY_ITEM_NOT_FOUND) return MISSING;
    // A locked keychain (36 over SSH), a timeout or anything else says nothing about the item.
    if (found.code !== 0) return UNREADABLE;
    const hex = found.stdout.trim();
    // An item that isn't hex isn't a grant: kept, and refused by grantOf like any bad record.
    if (hex.length === 0 || hex.length % 2 !== 0 || !HEX.test(hex)) {
      return { status: "kept", record: "" };
    }
    return { status: "kept", record: Buffer.from(hex, "hex").toString("utf8") };
  };
  return {
    kind: "keychain",
    read,
    async write(record) {
      const hex = Buffer.from(record, "utf8").toString("hex");
      // Fixed names and hex only, so the line splits into exactly these words.
      const command = `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${account} -w ${hex}\n`;
      await run(security, ["-i"], command);
      return isRecord(await read(), record);
    },
    async remove() {
      await run(security, ["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account]);
    },
  };
}

/** The Secret Service on Linux, through secret-tool, which reads the secret from stdin. */
export function secretService(
  run: Runner,
  secretTool: string,
  account: string = host().keychainAccount,
  label = "Metaphor capture",
): Backend {
  const attributes = ["service", KEYCHAIN_SERVICE, "account", account];
  const read = async (): Promise<Kept> => {
    const found = await run(secretTool, ["lookup", ...attributes]);
    if (found.code === 0 && found.stdout.length > 0)
      return { status: "kept", record: found.stdout };
    // secret-tool exits 1 for both; only a lookup that found nothing does so without a word.
    if (found.code === 1 && found.stdout.length === 0 && (found.stderr ?? "").trim() === "") {
      return MISSING;
    }
    return UNREADABLE;
  };
  return {
    kind: "secret-service",
    read,
    async write(record) {
      await run(secretTool, ["store", `--label=${label}`, ...attributes], record);
      return isRecord(await read(), record);
    },
    async remove() {
      await run(secretTool, ["clear", ...attributes]);
    },
  };
}

/** `grant.json`, or the slot's own file, in the data directory: 0600, written whole. */
export function grantFile(dataDir: string, name: string = GRANT_FILE): Backend {
  const path = join(dataDir, name);
  return {
    kind: "file",
    async read(): Promise<Kept> {
      try {
        // A symlink could point the read at a file the person didn't choose: never a grant.
        if (!lstatSync(path).isFile()) return MISSING;
        return { status: "kept", record: readFileSync(path, "utf8") };
      } catch (error) {
        return codeOf(error) === "ENOENT" ? MISSING : UNREADABLE;
      }
    },
    async write(record) {
      mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      writeAtomic(path, record);
      return true;
    },
    async remove() {
      rmSync(path, { force: true });
    },
  };
}

/** The first `name` on PATH that is a file, or undefined. */
export function onPath(name: string, path: string | undefined): string | undefined {
  for (const dir of (path ?? "").split(delimiter)) {
    if (dir.length === 0) continue;
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

/** The OS keychain for this platform, or undefined when there is none to use. */
export function systemBackend(
  platform: NodeJS.Platform = process.platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
  run: Runner = runFile,
  account: string = host().keychainAccount,
  label = "Metaphor capture",
): Backend | undefined {
  // On macOS the item is named by its account alone: `security -i` takes one line split on spaces,
  // so no label with a space is passed. Recall's account (<account>-recall) tells the two apart.
  if (platform === "darwin") return macKeychain(run, undefined, account);
  if (platform === "linux") {
    const tool = onPath("secret-tool", env.PATH);
    return tool === undefined ? undefined : secretService(run, tool, account, label);
  }
  return undefined;
}

/** Stands for the entry of a folder that has none yet: nothing is kept there. */
const noEntry = (kind: Backend["kind"]): Backend => ({
  kind,
  read: async () => MISSING,
  write: async () => false,
  remove: async () => {},
});

/** What the person is told, once, when the grant is kept in a file. */
export function fileWarningOf(command: string, what: Exclude<Slot, "tools"> = "capture"): string {
  const kept =
    `This machine has no system keychain, so the Metaphor ${what} sign-in is kept in a file only ` +
    "your user can read, in the plugin's data directory.";
  // The core has no recall controls of its own: each plugin that recalls offers its own off.
  return what === "recall"
    ? `${kept} Turning recall off deletes it.`
    : `${kept} Run ${command} off to delete it.`;
}

/** Claude Code's file warning. */
export const FILE_WARNING = fileWarningOf("/metaphor:capture");

/** Parses a stored record, or undefined when it is not a whole grant. */
export function grantOf(text: string): Grant | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const read = (name: string): unknown =>
    Object.hasOwn(raw, name) ? Reflect.get(raw, name) : undefined;
  const text_ = (name: string) => {
    const value = read(name);
    return typeof value === "string" && value.length > 0 ? value : undefined;
  };
  const number = (name: string) => {
    const value = read(name);
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
  };
  const origin = text_("origin");
  const clientId = text_("clientId");
  const tokenEndpoint = text_("tokenEndpoint");
  const refreshToken = text_("refreshToken");
  const accessToken = text_("accessToken");
  const accessExpiresAt = number("accessExpiresAt");
  const grantedAt = number("grantedAt");
  const revocation = read("revocationEndpoint");
  if (
    origin === undefined ||
    clientId === undefined ||
    tokenEndpoint === undefined ||
    refreshToken === undefined ||
    accessToken === undefined ||
    accessExpiresAt === undefined ||
    grantedAt === undefined ||
    !(revocation === undefined || typeof revocation === "string")
  ) {
    return undefined;
  }
  return {
    origin,
    clientId,
    tokenEndpoint,
    revocationEndpoint: revocation,
    refreshToken,
    accessToken,
    accessExpiresAt,
    grantedAt,
  };
}

/** The keychain didn't keep the grant. It is not put in a file instead: see GrantStore. */
export class GrantNotKeptError extends Error {
  constructor() {
    super("The system keychain didn't keep the capture sign-in.");
    this.name = "GrantNotKeptError";
  }
}

/** Someone has signed in since, so a grant of another sign-in isn't kept. */
export class GrantReplacedError extends GrantNotKeptError {
  /** Whether the write went over the other sign-in, so nobody is signed in here now. */
  readonly overwrote: boolean;
  constructor(overwrote = false) {
    super();
    this.overwrote = overwrote;
    this.message = "Another sign-in has replaced this one.";
    this.name = "GrantReplacedError";
  }
}

/** Every grant found in every place, for revoking them all, and whether a place was unreadable. */
export interface AllKept {
  readonly grants: readonly Grant[];
  /** The clients of those past their 90 days, which are over at the server too. */
  readonly past: readonly string[];
  readonly unreadable: boolean;
}

/** Whether a write that failed with `error` may work later: the keychain or the disk refused it. */
export const mayKeepLater = (error: unknown): boolean =>
  !(error instanceof GrantReplacedError) &&
  (error instanceof GrantNotKeptError || typeof codeOf(error) === "string");

const codeOf = (error: unknown): unknown =>
  error instanceof Error ? Reflect.get(error, "code") : undefined;

const isSpent = (grant: Grant, now: number): boolean => now - grant.grantedAt > MAX_GRANT_AGE_MS;

/**
 * Keeps the grant in the OS keychain when the machine has one, and in the file only when it
 * has none. With a keychain the file is never read: anyone who can write the data directory
 * could plant a grant there, and the grant decides whose account the turns go to.
 */
export class GrantStore {
  readonly dataDir: string;
  readonly slot: Slot;
  readonly #dataDir: string;
  /** The keychain entry an earlier version keeps a grant in, for any folder. */
  readonly #older: Backend | undefined;
  /** The entry this folder names, made at `claim`. Undefined where there is no keychain. */
  readonly #own: (claim: boolean) => Backend | undefined;
  /** An entry of its own for a sign-in that isn't kept yet. Undefined where there is no keychain. */
  readonly #apart: (id: string) => Backend | undefined;
  readonly #file: Backend;
  readonly #warn: (message: string) => void;
  readonly #slot: SlotPlaces;

  constructor(
    dataDir: string,
    options: {
      /** Stands in for this folder's keychain entry, for tests. */
      system?: Backend | undefined;
      warn?: (message: string) => void;
      /** Capture's grant unless named. */
      slot?: Slot;
    } = {},
  ) {
    this.dataDir = dataDir;
    this.slot = options.slot ?? "capture";
    this.#dataDir = dataDir;
    this.#slot = SLOTS[this.slot];
    const entry = (account: string): Backend | undefined =>
      systemBackend(process.platform, process.env, runFile, account, this.#slot.label);
    if ("system" in options) {
      this.#own = () => options.system;
      this.#apart = () => undefined;
    } else {
      const account = this.#slot.account();
      const older = entry(account);
      if (this.#slot.olderSignedInFile !== undefined) this.#older = older;
      this.#apart = (id) => (older === undefined ? undefined : entry(`${account}-${id}`));
      // Named when it is used: the folder may be made, or moved, after the store is.
      this.#own = (claim) => {
        if (older === undefined) return undefined;
        const id = claim ? claimEntry(dataDir) : entryOf(dataDir);
        return id === undefined ? noEntry(older.kind) : entry(`${account}-${id}`);
      };
    }
    this.#file = grantFile(dataDir, this.#slot.grantFile);
    this.#warn = options.warn ?? (() => {});
  }

  /** Whether the keychain may hold a grant of this folder's that can't be named, so none is found. */
  unclear(): boolean {
    return this.#own(false) !== undefined && entryUnclear(this.#dataDir);
  }

  /** Where a sign-in that isn't kept yet waits, under a random `id` (aside.ts). */
  entryFor(id: string): Backend {
    return this.#apart(id) ?? grantFile(this.#dataDir, `aside-${this.slot}-${id}.grant`);
  }

  /** The one place this folder's grant is kept. */
  get #place(): Backend {
    return this.#own(false) ?? this.#file;
  }

  /** Whether an earlier version's note stands here. */
  #olderNote(): boolean {
    const name = this.#slot.olderSignedInFile;
    if (name === undefined) return false;
    try {
      lstatSync(join(this.#dataDir, name));
      return true;
    } catch (error) {
      return codeOf(error) !== "ENOENT";
    }
  }

  /** Whether an earlier version was signed in to here, and no off has ended that yet. */
  #olderHere(): boolean {
    return this.#olderNote() || existsSync(this.#olderLeft);
  }

  /** What stands for an earlier version's note once that is taken away, until an off is done. */
  get #olderLeft(): string {
    return join(this.#dataDir, `${this.#slot.olderSignedInFile}-left`);
  }

  /** Whether this version has signed in here. */
  #signedInSince(): boolean {
    return (
      signInMark(this.#dataDir) !== undefined ||
      existsSync(join(this.#dataDir, this.#slot.signedInFile))
    );
  }

  /** Every place a grant of this folder's could be, an earlier version's too if asked. */
  #places(older?: "older too"): readonly Backend[] {
    const all = [
      this.#own(false),
      older !== undefined && this.#olderHere() ? this.#older : undefined,
      this.#file,
    ];
    return [...new Set(all.filter((place) => place !== undefined))];
  }

  /**
   * Whether both versions' notes stand here. A folder has one sign-in for each use, so the use ends.
   */
  #olderSignedIn(): boolean {
    return this.#olderNote() && this.#signedInSince();
  }

  /** Where a grant is kept on this machine. */
  get kind(): Backend["kind"] {
    return this.#place.kind;
  }

  /**
   * The grant kept, or undefined when there surely is none or it is past its 90 days. Throws
   * GrantUnreadableError when it can't be read just now, such as from a locked keychain: the
   * person may well be signed in, so nothing is deleted.
   *
   * A grant of another client than setup's is none, or where setup never ran, than the note's. Once
   * setup has run, so is one with no note.
   *
   * With `past`, one past its 90 days by this computer's clock is given too, for a caller that asks the
   * server before it ends anything: the clock may be wrong.
   */
  async read(now: number, past?: "past too"): Promise<Grant | undefined> {
    const kept = await this.#place.read();
    switch (kept.status) {
      case "unreadable":
        throw new GrantUnreadableError();
      case "missing":
        return undefined;
      case "kept":
        break;
    }
    // One past its days is left there: deleted here, with no lock, it could be one setup has kept
    // since. removeSpent deletes it.
    const grant = grantOf(kept.record);
    if (grant === undefined || (past === undefined && isSpent(grant, now))) return undefined;
    // After the grant is read: setup writes its mark first, so a new grant is never held to an old
    // mark.
    const may = this.#mayUse(grant.clientId);
    if (may === "unreadable") throw new GrantUnreadableError();
    if (!may) return undefined;
    if (this.#olderSignedIn()) return undefined;
    if (signInMark(this.#dataDir) === undefined) return grant;
    // A setup that failed drops its note, whatever it could delete: nobody was told they are signed in.
    return this.noted() ? grant : undefined;
  }

  /** Whether a grant of `client` is this folder's sign-in. An empty note names no client. */
  #mayUse(client: string): boolean | "unreadable" {
    const may = mayUseClient(this.#dataDir, client);
    if (may !== true || signInMark(this.#dataDir) !== undefined) return may;
    const noted = this.notedFor();
    return noted === undefined || noted === "" || noted === client;
  }

  /** Whether what is kept can never be used again: past its 90 days, or no grant at all. */
  async spent(now: number): Promise<boolean> {
    const kept = await this.#place.read();
    if (kept.status !== "kept") return false;
    const grant = grantOf(kept.record);
    return grant === undefined || isSpent(grant, now);
  }

  /** Deletes what `spent` says can never be used again. `held` is as `remove` takes it. */
  async removeSpent(now: number, held?: () => boolean): Promise<void> {
    if (await this.spent(now)) await this.remove(held);
  }

  /**
   * Whether what is kept is a grant of another sign-in than this folder's, which `read` gives as
   * none. A new one is kept just before it is noted, so only a holder of the slot's lock may act on it.
   */
  async refused(now: number): Promise<boolean> {
    if (this.#olderSignedIn()) return (await this.readAll(now)).grants.length > 0;
    const { grants } = await this.#grantsIn([this.#place, this.#file], now);
    return grants.length > 0 && grants.every(({ clientId }) => this.#mayUse(clientId) === false);
  }

  /**
   * Every grant in the keychain and the file, even one the keychain makes the file ignore, so
   * turning off can revoke them all. Expired or malformed ones are skipped.
   */
  async readAll(now: number, older?: "older too"): Promise<AllKept> {
    return this.#grantsIn(this.#places(older), now);
  }

  async #grantsIn(places: readonly Backend[], now: number): Promise<AllKept> {
    const grants: Grant[] = [];
    const past: string[] = [];
    let unreadable = false;
    for (const place of new Set(places)) {
      const kept = await place.read();
      if (kept.status === "unreadable") unreadable = true;
      if (kept.status !== "kept") continue;
      const grant = grantOf(kept.record);
      if (grant === undefined) continue;
      if (isSpent(grant, now)) past.push(grant.clientId);
      else grants.push(grant);
    }
    return { grants, past, unreadable };
  }

  /**
   * Keeps `grant`, replacing any earlier one, and returns where it went. Throws
   * GrantNotKeptError when the keychain didn't keep it: it is never put in the file instead.
   * Throws GrantReplacedError, and leaves what is kept alone, when setup has signed in since. The
   * caller holds the slot's lock, and `held` says whether it still does.
   *
   * A keychain command can stall past the lock, and then this may land over a sign-in someone made
   * meanwhile. So each sign-in is noted by its client, and with the lock lost the note is read again.
   * If it names another client than it did before, `grant` is taken out, the use is off until the
   * next sign-in, and this throws GrantReplacedError. The caller ends `grant`. A lost lock says
   * nothing by itself: a computer that slept through the write loses it to the same person's next
   * send.
   *
   * A renewal passes `before`: the note as it read it before it looked at what is kept, which can
   * stall too. Its `noted` is undefined when there was none, and then none is written: only a new
   * sign-in notes one that nothing noted.
   */
  async write(
    grant: Grant,
    held: () => boolean = () => true,
    before?: { readonly noted: string | undefined; readonly ended: boolean },
  ): Promise<Backend["kind"]> {
    const noted = before === undefined ? this.notedFor() : before.noted;
    const record = JSON.stringify(grant);
    mkdirSync(this.#dataDir, { recursive: true, mode: 0o700 });
    if (mayUseClient(this.#dataDir, grant.clientId) !== true) throw new GrantReplacedError();
    // An empty note names no client, so it says nothing of whose sign-in it is.
    const replaced = (since: string | undefined): boolean =>
      since !== noted && since !== "" && since !== grant.clientId && !held();
    if (replaced(this.notedFor())) throw new GrantReplacedError();
    const place = this.#own(before === undefined) ?? this.#file;
    const kept = await place.write(record);
    const since = this.notedFor();
    if (replaced(since)) throw new GrantReplacedError(await this.#takeOut(grant, since, place));
    if (!kept) throw new GrantNotKeptError();
    // With a keychain, a grant file is only ever a leftover or a plant.
    if (place !== this.#file) await this.#file.remove();
    else this.#warnOnce();
    // A renewal that was on its way when the use was turned off: an off that couldn't wait for it
    // has ended and deleted what it found, so what this one kept goes too.
    if (before !== undefined && !before.ended && this.ended()) {
      throw new GrantReplacedError(await this.#takeOut(grant, since, place));
    }
    // Only a new sign-in names itself. The off that asked for a renewal goes by the note it found.
    if (before === undefined) this.note(grant);
    return place.kind;
  }

  /**
   * Takes `grant` out again, and says whether it was there. Another sign-in found in its place is
   * left. Where that can't be read, nothing is deleted, but the use goes off too: `grant` may be there.
   */
  async #takeOut(grant: Grant, since: string | undefined, place: Backend): Promise<boolean> {
    const found = await place.read();
    if (found.status === "missing") return false;
    const mine =
      found.status === "kept" && grantOf(found.record)?.refreshToken === grant.refreshToken;
    if (found.status === "kept" && !mine) return false;
    if (mine) await place.remove();
    // Signed in once more by now: that one stands.
    if (this.notedFor() !== since) return false;
    if (this.#slot.offFile !== undefined) writeAtomic(join(this.#dataDir, this.#slot.offFile), "");
    this.#unnote();
    // The sign-in it landed over is gone, and nobody asked for that. After an off it says nothing.
    this.markLost();
    return true;
  }

  /**
   * Deletes `grant`, which the caller has ended, if it is still what is kept, and says whether it was.
   * For a caller that has lost the lock: left there, the next `allow` would take it for a sign-in. A
   * locked keychain may still keep it, and the server may not have been reached to end it. So the
   * note that names it goes then too, and nothing uses it.
   */
  async removeEnded(grant: Grant): Promise<boolean> {
    let found = false;
    let unreadable = false;
    for (const place of this.#places()) {
      const kept = await place.read();
      if (kept.status === "unreadable") unreadable = true;
      if (kept.status !== "kept") continue;
      if (grantOf(kept.record)?.refreshToken !== grant.refreshToken) continue;
      await place.remove();
      found = true;
    }
    if ((found || unreadable) && this.notedFor() === grant.clientId) this.#unnote();
    return found;
  }

  /**
   * Deletes the grant from every place it could be. `held` says whether the caller still holds the
   * slot's lock. It is asked in the same turn as each change: once it says no, what is kept may be a
   * newer sign-in, so the rest is left alone and this answers false.
   */
  async remove(held: () => boolean = () => true): Promise<boolean> {
    if (!(await this.#removeKept(held)) || !held()) return false;
    this.#unnote();
    return true;
  }

  /**
   * Deletes the grant, and says whether it is known to be gone. A locked keychain keeps it and says
   * nothing, so it would work again once unlocked, and is still noted as signed in. `held` is as
   * `remove` takes it.
   */
  async removeSurely(
    now: number,
    held: () => boolean = () => true,
    older?: "older too",
  ): Promise<boolean> {
    if (!(await this.#removeKept(held, older))) return false;
    const { grants, unreadable } = await this.readAll(now, older);
    if (unreadable || grants.length > 0 || !held()) return false;
    this.#unnote();
    if (older !== undefined) rmSync(this.#olderLeft, { force: true });
    return true;
  }

  async #removeKept(held: () => boolean, older?: "older too"): Promise<boolean> {
    if (!held()) return false;
    for (const place of this.#places(older)) {
      if (!held()) return false;
      await place.remove();
    }
    return true;
  }

  /** Whether this machine is noted as signed in, which the hooks go by: they open no keychain. */
  noted(): boolean {
    return this.notedFor() !== undefined;
  }

  /**
   * Records that the person turned this use off. Written before the grant is deleted: a delete can
   * fail, and `allow` must not take what stays for the person typing it then.
   */
  markEnded(): void {
    mkdirSync(this.#dataDir, { recursive: true, mode: 0o700 });
    writeAtomic(join(this.#dataDir, this.#slot.endedFile), "");
    this.#unmarkLost();
  }

  /** Records that the sign-in ended without the person turning it off (setup-line.ts says so). */
  markLost(): void {
    if (this.ended()) return;
    mkdirSync(this.#dataDir, { recursive: true, mode: 0o700 });
    writeAtomic(join(this.#dataDir, this.#slot.lostFile), "");
  }

  #unmarkLost(): void {
    rmSync(join(this.#dataDir, this.#slot.lostFile), { force: true });
  }

  /** Whether an off came after the last new sign-in. */
  ended(): boolean {
    return existsSync(join(this.#dataDir, this.#slot.endedFile));
  }

  /** Forgets the off: only for a new sign-in that is kept, never for a renewal. */
  unmarkEnded(): void {
    rmSync(join(this.#dataDir, this.#slot.endedFile), { force: true });
  }

  /** Notes that `grant` is kept, by its client. The caller holds the slot's lock. */
  note(grant: Grant): void {
    // First: the two never stand together after a sign-in here.
    this.#unnoteOlder();
    writeAtomic(join(this.#dataDir, this.#slot.signedInFile), grant.clientId);
    this.#unmarkLost();
  }

  /**
   * The client the note names, undefined with no note. Empty for one that names none, as an earlier
   * version's, or that can't be read.
   */
  notedFor(): string | undefined {
    // Only what it kept in this folder's file is this folder's (see the top).
    if (this.#own(false) === undefined && this.#olderNote()) return "";
    try {
      return readFileSync(join(this.#dataDir, this.#slot.signedInFile), "utf8");
    } catch (error) {
      return codeOf(error) === "ENOENT" ? undefined : "";
    }
  }

  /**
   * Removes the note an off began with, so no hook uses what may stay kept. A note that names another
   * client by now is a newer sign-in's, and stays. An empty one names none, and goes.
   */
  unnote(began: string | undefined): void {
    if (began === undefined) return;
    const now = this.notedFor();
    if (now === began || now === "") this.#unnote();
  }

  #unnote(): void {
    rmSync(join(this.#dataDir, this.#slot.signedInFile), { force: true });
    this.#unnoteOlder();
  }

  #unnoteOlder(): void {
    const older = this.#slot.olderSignedInFile;
    if (older === undefined || !this.#olderNote()) return;
    const note = join(this.#dataDir, older);
    if (this.#older === undefined) rmSync(note, { force: true });
    else renameSync(note, this.#olderLeft);
  }

  #warnOnce(): void {
    const marker = join(this.#dataDir, this.#slot.warnedFile);
    if (existsSync(marker)) return;
    writeAtomic(marker, "");
    this.#warn(this.#slot.warning());
  }
}

/** The waits before each new try at keeping a renewed grant, while a person waits on the command. */
export const SHORT_KEEP_WAITS_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000, 15_000];
/**
 * The same in a process nobody waits on: about five minutes. A Mac that slept in the middle of a
 * renewal wakes with its keychain locked until someone types the password. Sleep stops this clock.
 */
export const KEEP_WAITS_MS: readonly number[] = [
  ...SHORT_KEEP_WAITS_MS,
  ...Array.from({ length: 18 }, () => 15_000),
];

/**
 * Keeps `next`, the grant a renewal gave, as GrantStore.write does. The token it was renewed from is
 * spent, and the server would take a second use for theft. So while the keychain won't take the new
 * one, this holds it and tries again after each of `waits`, then throws GrantNotKeptError.
 */
export async function keepRenewal(
  store: GrantStore,
  next: Grant,
  held: () => boolean,
  before: { readonly noted: string | undefined; readonly ended: boolean },
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  waits: readonly number[] = KEEP_WAITS_MS,
): Promise<void> {
  for (const wait of [...waits, undefined]) {
    try {
      await store.write(next, held, before);
      return;
    } catch (error) {
      if (!mayKeepLater(error) || wait === undefined) throw error;
      await sleep(wait);
    }
  }
}
