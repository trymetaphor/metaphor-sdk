// metaphor-setup: adds Metaphor's MCP server to the agents a developer already uses, or takes
// it out again. It shows every change first, asks once, then makes them.

import { PRODUCTION_MCP_ADDRESS } from "./addresses.ts";
import {
  AGENT_NAMES,
  AGENTS,
  type AgentId,
  commandLine,
  ENTRY_WORDS,
  SERVER_NAME,
  SIGN_IN,
} from "./agents.ts";
import { printable, showDiff } from "./diff.ts";
import type { Host } from "./host.ts";
import { type Change, detectAgents, planAgent, planRemove } from "./plan.ts";
import { writeSettings } from "./settings-file.ts";

export interface Io {
  out(text: string): void;
  err(text: string): void;
  /** Asks the person a question; undefined when there is no terminal to ask in. */
  readonly ask: ((question: string) => Promise<string>) | undefined;
}

const USAGE = `Usage: metaphor-setup [options]

Adds Metaphor's MCP server to Claude Code, Codex, Cursor, OpenCode, VS Code,
Windsurf and Gemini CLI. It shows every change first and asks before making
them. Agents sign in with OAuth, so no key is written anywhere.

Options:
  --agent <name>  Set up only this agent: ${AGENTS.join(", ")}.
                  Repeatable.
  --remove        Take Metaphor's server out instead.
  --dry-run       Show the changes and make none.
  -y, --yes       Make the changes without asking.
  -h, --help      Show this help.
`;

interface Options {
  readonly agents: AgentId[];
  readonly remove: boolean;
  readonly dryRun: boolean;
  readonly yes: boolean;
  readonly help: boolean;
}

export async function main(argv: readonly string[], terminal: Io, host: Host): Promise<number> {
  // Paths, file contents and errors all reach the terminal, so nothing is printed raw.
  const io: Io = {
    out: (text) => terminal.out(printable(text)),
    err: (text) => terminal.err(printable(text)),
    ask: terminal.ask,
  };
  const options = parseOptions(argv);
  if (typeof options === "string") {
    io.err(`${options}\n\n${USAGE}`);
    return 2;
  }
  if (options.help) {
    io.out(USAGE);
    return 0;
  }
  const address = PRODUCTION_MCP_ADDRESS;
  const named = options.agents.length > 0;
  const agents = named ? options.agents : await detectAgents(host);
  if (options.remove) {
    // An entry outlives its agent, and `--agent` adds one without finding the agent, so a bare
    // remove looks in every agent's settings. For an agent it didn't find, it reports only an
    // entry it can take out.
    const changes: Change[] = [];
    for (const agent of named ? agents : AGENTS) {
      const change = await planRemove(agent, host);
      const removable = change.kind === "file" || change.kind === "run";
      if (named || agents.includes(agent) || removable) changes.push(change);
    }
    if (changes.length === 0) {
      io.out("Setup found none of the agents it knows, so there is nothing to remove.\n");
      return 0;
    }
    return apply(changes, address, options, host, io);
  }
  if (agents.length === 0) {
    io.out(
      [
        "Setup found none of the agents it knows. To add Metaphor to another MCP agent, give it:",
        `  name     ${SERVER_NAME}`,
        `  address  ${address}`,
        "It signs in with OAuth, so it needs no key.",
        "",
      ].join("\n"),
    );
    return 0;
  }

  const changes: Change[] = [];
  for (const agent of agents) changes.push(await planAgent(agent, address, host));
  return apply(changes, address, options, host, io);
}

/** Shows the planned changes, asks once, then makes them. Returns the exit code. */
async function apply(
  changes: readonly Change[],
  address: string,
  options: Options,
  host: Host,
  io: Io,
): Promise<number> {
  io.out(
    options.remove
      ? `Taking out Metaphor's MCP server, ${SERVER_NAME}.\n\n`
      : `Metaphor's MCP server: ${address}\n\n`,
  );
  for (const change of changes) io.out(describe(change, address, host.home, options.remove));
  // Sign-in follows only an add.
  const next = (done: readonly Change[]) => (options.remove ? "" : signIn(done));

  const pending = changes.filter(
    (change) => change.kind === "file" || (change.kind === "run" && change.runnable),
  );
  // An agent setup could only describe is not set up, so the run did not finish.
  const byHand = changes.some((change) => change.kind === "manual");
  if (pending.length === 0) {
    io.out(next(changes.filter((change) => change.kind === "run")));
    return byHand ? 1 : 0;
  }
  if (options.dryRun) {
    io.out("Dry run: nothing was changed.\n");
    return byHand ? 1 : 0;
  }
  if (!options.yes) {
    if (io.ask === undefined) {
      io.err("There is no terminal to ask in. Run again with --yes to make these changes.\n");
      return 1;
    }
    const answer = await io.ask("Make these changes? [y/N] ");
    if (!/^\s*y(es)?\s*$/i.test(answer)) {
      io.out("Nothing was changed.\n");
      return 1;
    }
  }

  const done: Change[] = changes.filter((change) => change.kind === "run" && !change.runnable);
  let failed = false;
  for (const change of pending) {
    const name = AGENT_NAMES[change.agent];
    try {
      if (change.kind === "file") {
        await writeSettings(change.path, change.before, change.after);
        io.out(
          `${name}: ${change.before === undefined ? "made" : "updated"} ${tilde(change.path, host.home)}.\n`,
        );
      } else if (change.kind === "run") {
        for (const step of change.steps) {
          const code = await host.run(step.path, step.args);
          if (code !== 0)
            throw new Error(`${commandLine(step.program, step.args)} exited with ${code}.`);
        }
        io.out(`${name}: ${options.remove ? "removed" : "added"}.\n`);
      }
      done.push(change);
    } catch (error) {
      failed = true;
      io.err(`${name}: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  }
  io.out(next(done));
  return failed || byHand ? 1 : 0;
}

function parseOptions(argv: readonly string[]): Options | string {
  const agents: AgentId[] = [];
  let remove = false;
  let dryRun = false;
  let yes = false;
  let help = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    if (arg === "--agent" || arg.startsWith("--agent=")) {
      let value = arg.slice("--agent=".length);
      if (arg === "--agent") {
        index += 1;
        value = argv[index] ?? "";
      }
      if (value === "") return "--agent needs an agent's name.";
      if (!isAgent(value)) return `Setup doesn't know the agent ${JSON.stringify(value)}.`;
      if (!agents.includes(value)) agents.push(value);
    } else if (arg === "--remove") remove = true;
    else if (arg === "--dry-run") dryRun = true;
    else if (arg === "--yes" || arg === "-y") yes = true;
    else if (arg === "--help" || arg === "-h") help = true;
    else return `Setup doesn't know the option ${JSON.stringify(arg)}.`;
  }
  return { agents, remove, dryRun, yes, help };
}

function isAgent(value: string): value is AgentId {
  return AGENTS.some((agent) => agent === value);
}

function describe(change: Change, address: string, home: string, remove: boolean): string {
  const lines = [AGENT_NAMES[change.agent]];
  switch (change.kind) {
    case "same":
      lines.push(
        remove
          ? `  Nothing to remove: ${change.reason}.`
          : `  Already set up: ${change.reason.replace(/^Already added$/, "the server is there")}.`,
      );
      break;
    case "run":
      lines.push(change.runnable ? "  Runs:" : "  Run it yourself:");
      for (const step of change.steps) lines.push(`    ${commandLine(step.program, step.args)}`);
      for (const note of change.notes) lines.push(`  ${note}`);
      break;
    case "file":
      lines.push(`  Changes ${tilde(change.path, home)}:`);
      for (const line of showDiff(change.before, change.after, [address, ...ENTRY_WORDS])) {
        lines.push(`    ${line}`);
      }
      break;
    case "manual":
      lines.push(
        `  Setup can't change this one: ${change.reason}. ${remove ? "Do this" : "Add this"} yourself:`,
      );
      for (const line of change.snippet.split("\n")) lines.push(`    ${line}`);
      break;
  }
  return `${lines.join("\n")}\n\n`;
}

function signIn(changes: readonly Change[]): string {
  if (changes.length === 0) return "";
  const lines = ["Next, sign in to Metaphor in each agent:"];
  for (const change of changes)
    lines.push(`  ${AGENT_NAMES[change.agent]}: ${SIGN_IN[change.agent]}`);
  return `\n${lines.join("\n")}\n`;
}

function tilde(path: string, home: string): string {
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}
