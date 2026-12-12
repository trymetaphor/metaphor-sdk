// Reading Codex's settings for Metaphor's server, without changing them: Codex's own command
// does the writing.

import { describe, expect, it } from "vitest";
import { codexServer } from "../src/toml.ts";

const ADDRESS = "https://mcp.metaphorlabs.io/mcp";

describe("codexServer", () => {
  it("finds no server in a file without one", () => {
    expect(codexServer("")).toEqual({ kind: "none" });
    expect(codexServer('model = "o4"\n[mcp_servers.github]\nurl = "https://x.test"\n')).toEqual({
      kind: "none",
    });
  });

  it("reads the server's address", () => {
    const text = `[mcp_servers.other]\nurl = "https://x.test"\n\n[mcp_servers.metaphor] # mine\nenabled = true\nurl = "${ADDRESS}" # here\n\n[profiles.a]\nurl = "https://y.test"\n`;
    expect(codexServer(text)).toEqual({ kind: "url", url: ADDRESS });
  });

  it("reads a quoted table name", () => {
    expect(codexServer(`[ mcp_servers."metaphor" ]\nurl = '${ADDRESS}'\n`)).toEqual({
      kind: "url",
      url: ADDRESS,
    });
  });

  it("reads the url however TOML names the server", () => {
    const url = { kind: "url", url: ADDRESS };
    for (const text of [
      `[mcp_servers]\nmetaphor = { url = "${ADDRESS}" }\n`,
      `[mcp_servers]\nmetaphor.url = "${ADDRESS}"\n`,
      `mcp_servers = { metaphor = { url = "${ADDRESS}", tools = [ "*" ] } }\n`,
      `mcp_servers = { metaphor.url = '${ADDRESS}' }\n`,
      `mcp_servers.metaphor.url = "${ADDRESS}" # added by hand\n`,
      `[ "mcp_servers" . 'metaphor' ]\nurl = "${ADDRESS}"\n`,
    ]) {
      expect(codexServer(text), text).toEqual(url);
    }
  });

  it("says a server it can't read is there", () => {
    expect(codexServer('[mcp_servers.metaphor]\ncommand = "npx"\n')).toEqual({ kind: "other" });
    expect(codexServer('mcp_servers = { metaphor = { command = "npx" } }\n')).toEqual({
      kind: "other",
    });
    // A string with an escape is never taken for the address.
    expect(codexServer('[mcp_servers.metaphor]\nurl = "https:\\u002F/x"\n')).toEqual({
      kind: "other",
    });
  });

  it("takes no url from a table inside the server's", () => {
    const text = `[mcp_servers.metaphor.env]\nurl = "${ADDRESS}"\n`;
    expect(codexServer(text)).toEqual({ kind: "other" });
    expect(codexServer(`mcp_servers = { other = { url = "${ADDRESS}" } }\n`)).toEqual({
      kind: "none",
    });
  });

  it("ends the server's table at an array of tables", () => {
    const text = `[mcp_servers.metaphor]\nurl = "https://x.test/mcp"\n[[hooks]]\nurl = "${ADDRESS}"\n`;
    expect(codexServer(text)).toEqual({ kind: "url", url: "https://x.test/mcp" });
  });

  it("reads nothing inside a multi-line string", () => {
    for (const quote of ['"""', "'''"]) {
      const text = `note = ${quote}\n[mcp_servers.metaphor]\nurl = "${ADDRESS}"\n${quote}\n`;
      expect(codexServer(text)).toEqual({ kind: "none" });
    }
    const escaped = `note = """ a \\""" b\n[mcp_servers.metaphor]\nurl = "${ADDRESS}"\n"""\n`;
    expect(codexServer(escaped)).toEqual({ kind: "none" });
  });

  it("reads a server after a multi-line string ends", () => {
    const text = `note = """\nx\n"""\n[mcp_servers.metaphor]\nurl = "${ADDRESS}" # ok\n`;
    expect(codexServer(text)).toEqual({ kind: "url", url: ADDRESS });
  });

  it("is not misled by a hash or quotes inside a string", () => {
    const text = `a = "# not a comment \\" ''' "\n[mcp_servers.metaphor]\nurl = "${ADDRESS}"\n`;
    expect(codexServer(text)).toEqual({ kind: "url", url: ADDRESS });
  });

  it("finds a server that only has tables inside it", () => {
    for (const text of [
      '[mcp_servers.metaphor.env]\nTOKEN = "x"\n[mcp_servers.metaphor.http_headers]\nA = "b"\n',
      '[mcp_servers]\n[mcp_servers.metaphor.env]\nurl = "https://x.test"\n',
      '[[mcp_servers.metaphor.tools]]\nname = "x"\n',
    ]) {
      expect(codexServer(text), text).toEqual({ kind: "other" });
    }
    const later = `[mcp_servers.metaphor.env]\nA = "1"\n[mcp_servers.metaphor]\nurl = "${ADDRESS}"\n`;
    expect(codexServer(later)).toEqual({ kind: "url", url: ADDRESS });
    for (const text of [
      '[mcp_servers.other.env]\nA = "1"\n',
      '[[mcp_servers.other.tools]]\nname = "x"\n',
      '[mcp_servers.metaphor-old.env]\nA = "1"\n',
    ]) {
      expect(codexServer(text), text).toEqual({ kind: "none" });
    }
  });

  it("says the server is there, but reads no url, when its header has junk after it", () => {
    for (const text of [
      `[mcp_servers.metaphor] junk\nurl = "${ADDRESS}"\n`,
      `[mcp_servers.metaphor] url = "${ADDRESS}"\n`,
      `[mcp_servers.metaphor]]\nurl = "${ADDRESS}"\n`,
      `[mcp_servers.metaphor\nurl = "${ADDRESS}"\n`,
      `[[mcp_servers.metaphor]\nurl = "${ADDRESS}"\n`,
      `[mcp_servers.metaphor.env] x\n`,
    ]) {
      expect(codexServer(text), text).toEqual({ kind: "other" });
    }
    // Junk after a later header ends the server's table there.
    for (const header of ["[mcp_servers.metaphor.env] junk", "[other] junk"]) {
      const text = `[mcp_servers.metaphor]\nurl = "${ADDRESS}"\n${header}\nurl = "https://x.test"\n`;
      expect(codexServer(text), text).toEqual({ kind: "url", url: ADDRESS });
    }
    expect(codexServer('[mcp_servers.other] junk\nurl = "https://x.test"\n')).toEqual({
      kind: "none",
    });
  });

  it("never takes an array's lines for a table", () => {
    const text = `[mcp_servers.metaphor]\nargs = [\n  ["a"],\n  [ "b" ]\n]\nurl = "${ADDRESS}"\n`;
    expect(codexServer(text)).toEqual({ kind: "url", url: ADDRESS });
  });
});
