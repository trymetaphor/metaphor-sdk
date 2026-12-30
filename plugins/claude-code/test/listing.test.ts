// What Anthropic's plugin directory and Claude Code's /plugin screens read: the manifest's listing
// fields and the README's install lines. The marketplace in metaphor-sdk that lists the plugin
// sits outside this package, so tooling/checks/claude-marketplace.test.ts holds it.
//
// Field rules are from Claude Code's plugin manifest and marketplace references, read on
// 2026-12-08 (README, "Listing checklist").
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PRODUCTION_ORIGIN } from "../src/oauth.ts";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
const manifest = JSON.parse(read("../.claude-plugin/plugin.json"));
const readme = read("../README.md");

const REPO = "trymetaphor/metaphor-sdk";
const MARKETPLACE = "metaphor";

describe("the manifest's listing fields", () => {
  it("names the product, its maker and where its source lives", () => {
    expect(manifest).toMatchObject({
      name: "metaphor",
      displayName: "Metaphor",
      author: { name: "Metaphor AI Inc." },
      license: "Apache-2.0",
      repository: `https://github.com/${REPO}`,
    });
    expect(manifest.description.length).toBeGreaterThan(0);
    expect(manifest.keywords).toEqual(
      expect.arrayContaining(["memory", "long-term memory", "mcp"]),
    );
  });

  it("links the pages the directory shows, each over https", () => {
    expect(manifest).toMatchObject({
      homepage: "https://metaphorlabs.io",
      documentationUrl: "https://docs.metaphorlabs.io",
      privacyPolicyUrl: "https://metaphorlabs.io/privacy/service/",
      termsOfServiceUrl: "https://metaphorlabs.io/terms",
    });
  });

  it("declares every host the plugin reaches, the MCP server's alone", () => {
    expect(manifest.network).toEqual({ hosts: [new URL(PRODUCTION_ORIGIN).host] });
  });

  it("sets no engines, which Claude Code before 2.1.76 refuses", () => {
    expect(manifest.engines).toBeUndefined();
  });

  // The directory takes a square PNG or JPEG of 512 to 2048 px, under 2 MB, and never SVG. It
  // reads the file once, when the plugin is first saved in the developer portal.
  it("points at a square PNG icon the directory accepts, carrying no metadata", () => {
    expect(manifest.icon).toBe("./assets/icon.png");
    const png = readFileSync(new URL(`../${manifest.icon}`, import.meta.url));
    expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    expect(png.length).toBeLessThan(2 * 1024 * 1024);
    const width = png.readUInt32BE(16);
    expect(png.readUInt32BE(20)).toBe(width);
    expect(width).toBeGreaterThanOrEqual(512);
    expect(width).toBeLessThanOrEqual(2048);
    const chunks: string[] = [];
    for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) {
      chunks.push(png.toString("latin1", at + 4, at + 8));
    }
    expect(new Set(chunks)).toEqual(new Set(["IHDR", "sRGB", "IDAT", "IEND"]));
  });
});

describe("the README", () => {
  it("installs the plugin from metaphor-sdk's marketplace", () => {
    expect(readme).toContain(`/plugin install ${manifest.name} --marketplace ${REPO}`);
    expect(readme).toContain(`/plugin marketplace add ${REPO}`);
    expect(readme).toContain(`/plugin install ${manifest.name}@${MARKETPLACE}`);
  });

  it("names every host the plugin reaches, and links the privacy policy", () => {
    for (const host of manifest.network.hosts) expect(readme).toContain(host);
    expect(readme).toContain(manifest.privacyPolicyUrl);
  });

  it("gives at least three example prompts", () => {
    const examples = readme.split("## Examples")[1]?.split("\n## ")[0] ?? "";
    expect(examples.match(/^- "/gm)?.length ?? 0).toBeGreaterThanOrEqual(3);
  });
});
