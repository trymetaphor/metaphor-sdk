// Recall's sign-in, kept apart from capture's. Another agent's plugin may ask for the `memory`
// scope so it can recall before a prompt. That grant has its own slot: its own keychain account,
// file and marker. Capture's on, off and sender never read, write or revoke it, and recall's
// sign-in never marks capture signed in.

import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { connectCapture, disconnectCapture } from "../src/account.ts";
import {
  CAPTURE_SCOPE,
  RECALL_REQUESTED_SCOPE,
  RECALL_SCOPE,
  REQUESTED_SCOPE,
  refresh,
  signIn,
} from "../src/oauth.ts";
import { CONFIG_FILE, SIGNED_IN_FILE, signedIn } from "../src/policy.ts";
import {
  GRANT_FILE,
  type Grant,
  GrantStore,
  KEYCHAIN_ACCOUNT,
  RECALL_GRANT_FILE,
  RECALL_SIGNED_IN_FILE,
  type Runner,
  recallSignedIn,
  systemBackend,
} from "../src/token-store.ts";
import { browser, type FakeServer, fakeServer } from "./fake-server.ts";
import { j } from "./fixtures.ts";

let server: FakeServer;
let dataDir: string;

beforeEach(async () => {
  server = await fakeServer();
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), "recall-grant-")));
});

afterEach(async () => {
  await server.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const GRANT: Grant = {
  origin: "https://mcp.example",
  clientId: "client-1",
  tokenEndpoint: "https://mcp.example/auth/oauth2/token",
  revocationEndpoint: "https://mcp.example/auth/oauth2/revoke",
  refreshToken: j("mtph", "_rt_", "recall", "0f1e2d3c4b5a6978"),
  accessToken: j("mtph", "_at_", "recall", "a1b2c3d4e5f60718"),
  accessExpiresAt: 2_000_000,
  grantedAt: 1_000_000,
};

describe("recall's sign-in", () => {
  it("asks for memory and a refresh token, under the name it is given", async () => {
    const grant = await signIn({
      origin: server.origin,
      open: browser(),
      scope: RECALL_REQUESTED_SCOPE,
      clientName: "Metaphor recall for Test",
    });
    expect(RECALL_REQUESTED_SCOPE).toBe("memory offline_access");
    expect(server.authorizeUrls[0]?.searchParams.get("scope")).toBe("memory offline_access");
    expect(grant.refreshToken).toBe(server.issued[0]?.refreshToken);
  });

  it("asks for capture alone when no scope is named, as before", async () => {
    await signIn({ origin: server.origin, open: browser() });
    expect(server.authorizeUrls[0]?.searchParams.get("scope")).toBe(REQUESTED_SCOPE);
  });

  it("fails when the person leaves memory out, or the server grants capture instead", async () => {
    server.grantScope = "offline_access";
    await expect(
      signIn({ origin: server.origin, open: browser(), scope: RECALL_REQUESTED_SCOPE }),
    ).rejects.toThrow("memory-not-granted");
    server.grantScope = "capture offline_access";
    await expect(
      signIn({ origin: server.origin, open: browser(), scope: RECALL_REQUESTED_SCOPE }),
    ).rejects.toThrow("memory-not-granted");
  });

  it("refuses a sign-in scope it doesn't know, before the browser opens", async () => {
    let opened = false;
    await expect(
      signIn({
        origin: server.origin,
        open: async () => {
          opened = true;
        },
        scope: "memory capture offline_access",
      }),
    ).rejects.toThrow("bad-scope");
    expect(opened).toBe(false);
  });

  it("signs out a refreshed grant that lost the scope it is for", async () => {
    const answer = (scope: string): typeof fetch =>
      (async () =>
        new Response(
          JSON.stringify({
            access_token: j("mtph", "_at_", "next"),
            refresh_token: j("mtph", "_rt_", "next"),
            token_type: "Bearer",
            expires_in: 3600,
            scope,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        )) as typeof fetch;
    expect((await refresh(answer("capture offline_access"), GRANT, 5, RECALL_SCOPE)).kind).toBe(
      "signed-out",
    );
    expect((await refresh(answer("memory offline_access"), GRANT, 5, RECALL_SCOPE)).kind).toBe(
      "refreshed",
    );
    // Capture's refresh is as it was.
    expect((await refresh(answer("memory offline_access"), GRANT, 5)).kind).toBe("signed-out");
    expect(CAPTURE_SCOPE).toBe("capture");
  });
});

describe("recall's slot", () => {
  it("keeps its grant in its own file and marker, and never marks capture signed in", async () => {
    const recall = new GrantStore(dataDir, { system: undefined, slot: "recall" });
    const capture = new GrantStore(dataDir, { system: undefined });
    expect(await recall.write(GRANT)).toBe("file");
    expect(existsSync(join(dataDir, RECALL_GRANT_FILE))).toBe(true);
    expect(existsSync(join(dataDir, RECALL_SIGNED_IN_FILE))).toBe(true);
    expect(existsSync(join(dataDir, GRANT_FILE))).toBe(false);
    expect(existsSync(join(dataDir, SIGNED_IN_FILE))).toBe(false);
    expect(signedIn(dataDir)).toBe(false);
    expect(recallSignedIn(dataDir)).toBe(true);
    expect(await capture.read(GRANT.grantedAt)).toBeUndefined();
    expect(await recall.read(GRANT.grantedAt)).toEqual(GRANT);
  });

  it("is left alone when capture's grant is written or removed, and the reverse", async () => {
    const recall = new GrantStore(dataDir, { system: undefined, slot: "recall" });
    const capture = new GrantStore(dataDir, { system: undefined });
    const captured = { ...GRANT, refreshToken: j("mtph", "_rt_", "capture") };
    await recall.write(GRANT);
    await capture.write(captured);
    await capture.remove();
    expect(await recall.read(GRANT.grantedAt)).toEqual(GRANT);
    await capture.write(captured);
    await recall.remove();
    expect(await capture.read(GRANT.grantedAt)).toEqual(captured);
    expect(signedIn(dataDir)).toBe(true);
    expect(recallSignedIn(dataDir)).toBe(false);
  });

  it("warns once that its file holds the recall sign-in, and that recall's off deletes it", async () => {
    const warnings: string[] = [];
    const recall = new GrantStore(dataDir, {
      system: undefined,
      slot: "recall",
      warn: (text) => warnings.push(text),
    });
    await recall.write(GRANT);
    await recall.write(GRANT);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("recall sign-in");
    expect(warnings[0]).toContain("Turning recall off deletes it.");
    // The core has no recall verb, so the warning names no command that would only print usage.
    expect(warnings[0]).not.toContain("/metaphor:capture");
    expect(statSync(join(dataDir, RECALL_GRANT_FILE)).mode & 0o777).toBe(0o600);
  });

  it("keeps the keychain item under its own account", async () => {
    const calls: string[][] = [];
    const run: Runner = async (_file, args) => {
      calls.push([...args]);
      return { code: 44, stdout: "" };
    };
    const backend = systemBackend("darwin", {}, run, `${KEYCHAIN_ACCOUNT}-recall`);
    await backend?.read();
    expect(calls[0]).toEqual([
      "find-generic-password",
      "-s",
      "io.metaphorlabs.capture",
      "-a",
      "claude-code-recall",
      "-w",
    ]);
  });
});

describe("turning capture on", () => {
  it("asks for capture under capture's name, whatever scope a caller slips in", async () => {
    const capture = new GrantStore(dataDir, { system: undefined });
    const names: unknown[] = [];
    const watched: typeof fetch = async (input, init) => {
      if (String(input).endsWith("/auth/oauth2/register")) {
        names.push(JSON.parse(String(init?.body)).client_name);
      }
      return fetch(input, init);
    };
    const slipped = {
      origin: server.origin,
      fetch: watched,
      open: browser(),
      store: capture,
      scope: RECALL_REQUESTED_SCOPE,
      clientName: "Metaphor recall for Test",
    } as Parameters<typeof connectCapture>[1];
    await connectCapture(dataDir, slipped);
    expect(server.authorizeUrls[0]?.searchParams.get("scope")).toBe(REQUESTED_SCOPE);
    expect(names).toEqual(["Metaphor capture for Claude Code"]);
    expect(recallSignedIn(dataDir)).toBe(false);
  });
});

describe("turning capture off", () => {
  it("never revokes or deletes the recall grant", async () => {
    writeFileSync(join(dataDir, CONFIG_FILE), JSON.stringify({ on: true }));
    const capture = new GrantStore(dataDir, { system: undefined });
    const recall = new GrantStore(dataDir, { system: undefined, slot: "recall" });
    const captured = await signIn({ origin: server.origin, open: browser() });
    await capture.write(captured);
    const recalled = await signIn({
      origin: server.origin,
      open: browser(),
      scope: RECALL_REQUESTED_SCOPE,
    });
    await recall.write(recalled);

    await disconnectCapture(dataDir, { store: capture, now: () => captured.grantedAt });
    expect(server.revoked).toEqual([captured.refreshToken]);
    expect(await recall.read(recalled.grantedAt)).toEqual(recalled);
    expect(readFileSync(join(dataDir, RECALL_GRANT_FILE), "utf8")).toBe(JSON.stringify(recalled));
  });
});
