// The guard every plugin's tests run under (network-guard.ts): each way out of this machine is
// blocked before anything is sent. A test here takes what was blocked, or it would fail.
import { execFileSync, fork, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, get } from "node:http";
import { get as getSecure } from "node:https";
import type { AddressInfo } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCommand } from "../src/command.ts";
import { GrantStore } from "../src/core.ts";
import { openBrowser } from "../src/loopback.ts";
import { runRecallCommand } from "../src/recall-command.ts";
import { allowOwnAddress, takeBlocked } from "./network-guard.ts";

const HOST = "mcp.metaphorlabs.io";

let dataDir: string;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "network-guard-test-"));
});

afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

/** A host that resolves nowhere, so a broken guard reaches no one with it. */
const NOWHERE = "example.invalid";

/** Stops a test before it uses a real default, unless the guard is there to block it. */
async function guardedFetch(): Promise<void> {
  await expect(fetch(`https://${NOWHERE}/`)).rejects.toThrow("blocked a fetch");
  expect(takeBlocked()).toHaveLength(1);
}

describe("the test network guard", () => {
  // No origin, fetch or opener, as a command runs for a person. Only the file store, so the
  // machine's keychain is never touched.
  it("stops `recall allow` before it reaches Metaphor", async () => {
    await guardedFetch();
    const store = new GrantStore(dataDir, { system: undefined, slot: "recall" });
    const said = await runRecallCommand(["allow"], { dataDir, store });
    expect(said).toContain("couldn't be reached");
    expect(takeBlocked()).toEqual([`a fetch to ${HOST}`]);
  });

  it("stops `capture allow` before it reaches Metaphor", async () => {
    await guardedFetch();
    const store = new GrantStore(dataDir, { system: undefined });
    const said = await runCommand(["allow"], { dataDir, session: undefined, store });
    expect(said).toContain("couldn't be reached");
    expect(takeBlocked()).toEqual([`a fetch to ${HOST}`]);
  });

  it("stops the browser from opening", async () => {
    // A path that holds no program: unguarded, this fails without opening anything.
    expect(() => execFileSync("/nowhere/open")).toThrow("blocked the browser opener");
    await expect(openBrowser(new URL(`https://${NOWHERE}/sign-in`))).rejects.toThrow(
      "blocked the browser opener",
    );
    expect(takeBlocked()).toHaveLength(2);
  });

  it.each([
    ["node:http", () => get(`http://${NOWHERE}/`)],
    ["node:https", () => getSecure(`https://${NOWHERE}/`)],
  ])("stops %s", async (_, request) => {
    await expect(
      new Promise((done, fail) => {
        request().on("response", done).on("error", fail);
      }),
    ).rejects.toThrow(`blocked a connection to ${NOWHERE}`);
    expect(takeBlocked()).toEqual([`a connection to ${NOWHERE}`]);
  });

  const reach = `fetch("https://${NOWHERE}/").then(() => process.exit(0), (e) => { console.error(e.message); process.exit(7); })`;

  it.each([
    ["this process's environment", undefined],
    ["an environment of its own", { PATH: process.env.PATH ?? "" }],
  ])("stops a process started with %s", (_, env) => {
    const child = spawnSync(process.execPath, ["-e", reach], {
      encoding: "utf8",
      ...(env === undefined ? {} : { env }),
    });
    expect(child.stderr).toContain("The test network guard blocked");
    expect(child.status).toBe(7);
    expect(takeBlocked()).toEqual([`a fetch to ${NOWHERE}`]);
  });

  it.each([
    ["this process's environment", undefined],
    ["an environment of its own", { PATH: process.env.PATH ?? "" }],
  ])("stops a module forked with %s", async (_, env) => {
    const module = join(dataDir, "reach.mjs");
    writeFileSync(module, reach);
    const child = fork(module, [], {
      stdio: ["ignore", "ignore", "pipe", "ipc"],
      ...(env === undefined ? {} : { env }),
    });
    let said = "";
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      said += chunk;
    });
    const status = await new Promise((done) => child.on("close", done));
    expect(said).toContain("The test network guard blocked");
    expect(status).toBe(7);
    expect(takeBlocked()).toEqual([`a fetch to ${NOWHERE}`]);
  });

  it("starts no worker thread, here or in a process a test started", () => {
    expect(() => new Worker("1", { eval: true })).toThrow("blocked a worker thread");
    const start = 'new (require("node:worker_threads").Worker)("1", { eval: true })';
    const child = spawnSync(process.execPath, ["-e", start], { encoding: "utf8" });
    expect(child.stderr).toContain("blocked a worker thread");
    expect(takeBlocked()).toEqual(["a worker thread", "a worker thread"]);
  });

  it("opens no other host to a test that asks for an address of its own", () => {
    expect(() => allowOwnAddress("203.0.113.1")).toThrow("not an address of this machine");
    expect(() => allowOwnAddress("mcp.metaphorlabs.io")).toThrow("not an address");
  });

  it("lets a server on this machine answer", async () => {
    const server = createServer((_, response) => response.end("here"));
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    try {
      expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("here");
      expect(await (await fetch(`http://localhost:${port}/`)).text()).toBe("here");
    } finally {
      server.closeAllConnections();
      server.close();
    }
    expect(takeBlocked()).toEqual([]);
  });
});

// Two tests that run in turn: what the first is let reach, the second is not.
describe("an address of this machine's own", () => {
  const external = Object.values(networkInterfaces())
    .flat()
    .find((one) => one !== undefined && one.family === "IPv4" && !one.internal);

  it("is open to the test that asks for it", async () => {
    if (external === undefined) return;
    allowOwnAddress(external.address);
    const server = createServer((_, response) => response.end("here"));
    await new Promise<void>((done) => server.listen(0, external.address, done));
    const { port } = server.address() as AddressInfo;
    try {
      expect(await (await fetch(`http://${external.address}:${port}/`)).text()).toBe("here");
    } finally {
      server.closeAllConnections();
      server.close();
    }
    expect(takeBlocked()).toEqual([]);
  });

  it("is not open to the test after it", async () => {
    if (external === undefined) return;
    await expect(fetch(`http://${external.address}:9/`)).rejects.toThrow("blocked a fetch");
    expect(takeBlocked()).toEqual([`a fetch to ${external.address}`]);
  });
});
