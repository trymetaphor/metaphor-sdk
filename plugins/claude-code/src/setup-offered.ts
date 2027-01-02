/**
 * Whether the plugin offers setup here: on macOS only, for now. Elsewhere the plugin can't always
 * tell which windows started after setup, and Claude Code hasn't been seen to run the tools' helper.
 */
export const setupOffered = (platform: NodeJS.Platform = process.platform): boolean =>
  platform === "darwin";
