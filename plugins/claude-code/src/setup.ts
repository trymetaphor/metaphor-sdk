// Setup's surface for another agent's plugin, beside the core's (core.ts): the one sign-in for the
// memory tools, recall and capture, who may use it, and the tools' token. A host that uses it names
// its setup (Host.setup).

export { type AppAgent, computerStarted, startedAbove, startedAhead } from "./agent-process.ts";
export type { AgentSetup } from "./agent-setup.ts";
export { asideLeft } from "./aside.ts";
export { signInKept } from "./grant-locks.ts";
export { startSend } from "./send.ts";
export { signInOnce } from "./set-up.ts";
export { runSetupCommand, type SetupContext } from "./setup-command.ts";
export { type SetupLine, signedOutLine, signedOutText } from "./setup-line.ts";
export { markedBy, mayUseSignIn, mayUseTools, noteBegun, signInMark } from "./signed-in-since.ts";
export { REFUSED_ENV, refusedIn, renewTools, toolsToken } from "./tools.ts";
export { toolsOwned } from "./tools-owner.ts";
export { PLUGIN_VERSION } from "./version.ts";
