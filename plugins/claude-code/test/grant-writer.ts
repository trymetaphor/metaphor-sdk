// One process that keeps, renews or sends under Ada's sign-in, for one-allow-killed.test.ts. Just
// before the <step>th change it makes, it dies as in a crash, or stalls: its locks go stale, Ben
// runs setup to the end and types a turn, and it wakes and goes on. A change is a call that writes,
// moves or deletes a file, or one side of a request. It prints `done` when it got to the end, and
// `stalled` before that if it stalled. No request leaves the process: each goes to <log>, as JSON.
//
//   node test/grant-writer.ts <job file> <step>

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { flushCompileCache, syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import type { Grants } from "../src/one-allow.ts";
import type { Grant, Slot } from "../src/token-store.ts";

export interface Job {
  readonly does:
    | "setup"
    | "capture allow"
    | "recall allow"
    | "renew recall"
    | "renew tools"
    | "send";
  readonly how: "dies" | "stalls";
  readonly dataDir: string;
  readonly home: string;
  /** The folder a turn is typed in. */
  readonly cwd: string;
  /** Where each request is noted: its path, token and body. */
  readonly log: string;
  /** What Ada's own sign-in kept, or is about to. */
  readonly grants: Grants & Readonly<Record<Slot, Grant>>;
  /** The job file of Ben's setup, run during a stall. */
  readonly meanwhile?: string;
  /** A turn typed once this process is done: whose words, and in which session. */
  readonly types?: { readonly text: string; readonly session: string };
}

const [jobFile, stepText] = process.argv.slice(2);
if (jobFile === undefined) throw new Error("usage: <job file> <step>");
const job: Job = JSON.parse(fs.readFileSync(jobFile, "utf8"));
const { dataDir } = job;
const LOCKS = ["tools.lock", "recall.lock", "send.lock"];

const append = fs.appendFileSync;
const age = fs.utimesSync;
let left = Number(stepText);
const step = (): void => {
  left -= 1;
  if (left !== 0) return;
  if (job.how === "dies") process.kill(process.pid, "SIGKILL");
  if (job.meanwhile === undefined) throw new Error("nothing to stall for");
  const longAgo = new Date(Date.now() - 60 * 60 * 1000);
  for (const name of LOCKS) {
    const path = join(dataDir, name);
    if (fs.existsSync(path)) age(path, longAgo, longAgo);
  }
  const said = execFileSync(process.execPath, [import.meta.filename, job.meanwhile, "0"], {
    encoding: "utf8",
  });
  if (said.trim() !== "done") throw new Error(`Ben's setup: ${said}`);
  console.log("stalled");
};

for (const name of [
  "appendFileSync",
  "chmodSync",
  "linkSync",
  "mkdirSync",
  "openSync",
  "renameSync",
  "rmSync",
  "unlinkSync",
  "utimesSync",
  "writeFileSync",
  "writeSync",
] as const) {
  const real = fs[name] as (...args: unknown[]) => unknown;
  Reflect.set(fs, name, (...args: unknown[]) => {
    // A stall at a change to a lock is one at the next change too, and there are many.
    if (job.how === "dies" || !String(args[0]).includes(".lock")) step();
    return real(...args);
  });
}
syncBuiltinESMExports();

const { handle, setCapture } = await import("../src/capture.ts");
const { keepOne, RECALL_LOCK } = await import("../src/grant-locks.ts");
const { keepAll } = await import("../src/one-allow.ts");
const { promptIdOf, sessionIdOf } = await import("../src/payload.ts");
const { refreshRecall } = await import("../src/refresh.ts");
const { LOCK_FILE, runSender } = await import("../src/sender.ts");
const { setRecall } = await import("../src/recall.ts");
const { GrantStore } = await import("../src/token-store.ts");
const { renewTools } = await import("../src/tools.ts");
// Kept now for the processes after this one: one that is killed never gets to keep it at its exit.
flushCompileCache();

// The file store: tests never touch the machine's keychain.
const storeOf = (slot: Slot) =>
  new GrantStore(dataDir, { system: undefined, slot, warn: () => {} });
const answer = (input: string | URL | Request, init?: RequestInit): Response => {
  const path = new URL(String(input)).pathname;
  const body = String(init?.body);
  const token = new Headers(init?.headers).get("authorization") ?? "";
  append(job.log, `${JSON.stringify({ path, token, body })}\n`);
  if (path.endsWith("/revoke")) return new Response("", { status: 200 });
  if (path.endsWith("/token")) {
    const spent = new URLSearchParams(body).get("refresh_token") ?? "";
    return Response.json({
      access_token: `${spent.replace("_rt_", "_at_")}-renewed`,
      refresh_token: `${spent}-renewed`,
      token_type: "Bearer",
      expires_in: 3600,
      scope: "memory recall capture offline_access",
    });
  }
  // A last answer, so the sender doesn't wait and try again.
  return Response.json({ error: { code: "forbidden", message: "no" } }, { status: 403 });
};
const fetchFn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  step();
  const answered = answer(input, init);
  step();
  return answered;
};

try {
  switch (job.does) {
    case "setup":
      await keepAll(dataDir, job.grants, {
        storeOf,
        fetch: fetchFn,
        by: { session: sessionIdOf(job.types?.session) },
      });
      break;
    case "capture allow":
      await keepOne(dataDir, storeOf("capture"), job.grants.capture, LOCK_FILE, { fetch: fetchFn });
      break;
    case "recall allow":
      await keepOne(dataDir, storeOf("recall"), job.grants.recall, RECALL_LOCK, { fetch: fetchFn });
      break;
    case "renew recall":
      await refreshRecall({ dataDir, store: storeOf("recall"), fetch: fetchFn });
      break;
    case "renew tools":
      await renewTools({ dataDir, store: storeOf("tools"), fetch: fetchFn });
      break;
    case "send":
      await runSender({
        dataDir,
        origin: job.grants.capture.origin,
        store: storeOf("capture"),
        home: job.home,
        sleep: async () => {},
        random: () => 0.5,
        fetch: fetchFn,
      });
      break;
  }
} catch (error) {
  // A sign-in that gave way, or was refused: the test reads what it left.
  if (!(error instanceof Error) || error.name !== "CaptureError") throw error;
}
if (job.types !== undefined) {
  setCapture(dataDir, true);
  setRecall(dataDir, true);
  const { text } = job.types;
  const session = sessionIdOf(job.types.session);
  const turn = promptIdOf("20000000-0000-4000-8000-000000000001");
  if (session === undefined || turn === undefined) throw new Error("no session");
  const at = {
    env: {
      CLAUDE_PLUGIN_DATA: dataDir,
      CLAUDE_CODE_ENTRYPOINT: "cli",
      CLAUDE_CODE_SESSION_ATTENDED: "1",
    },
    home: job.home,
    now: Date.now(),
  };
  handle({ kind: "prompt", session, turn, cwd: job.cwd, subagent: false, text }, at);
}
console.log("done");
