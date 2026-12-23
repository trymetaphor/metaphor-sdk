// A process that stands for a hook's: prints what agent-process.ts says of each PID it is given.
// "parent" is its own parent, and "grandparent" the parent of that.
import { execFileSync } from "node:child_process";
import { agentStartedAt } from "../src/agent-process.ts";

const parentOf = (pid: number) =>
  execFileSync("/bin/ps", ["-o", "ppid=", "-p", String(pid)], { encoding: "utf8" }).trim();
const said = process.argv.slice(2).map((word) => {
  if (word === "parent") return agentStartedAt(String(process.ppid));
  if (word === "grandparent") return agentStartedAt(parentOf(process.ppid));
  return agentStartedAt(word);
});
process.stdout.write(JSON.stringify(said.map((at) => at ?? null)));
