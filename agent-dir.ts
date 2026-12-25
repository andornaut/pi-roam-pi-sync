// The rule for the configured Pi agent directory: Pi and Pi Roam must resolve it alike from any working directory.
import { isAbsolute } from "node:path";

import { PluginError } from "@earendil-works/pi-roam/v1";

import { messages } from "./messages.ts";
import { piSyncPlugin } from "./plugin.ts";

/** `agentDir` trimmed. Throws unless it is blank, absolute, `~` or below `~/`. */
export function checkedAgentDir(agentDir: string): string {
  const path = agentDir.trim();
  if (
    path === "" ||
    path === "~" ||
    path.startsWith("~/") ||
    isAbsolute(path)
  ) {
    return path;
  }
  throw new PluginError(
    piSyncPlugin.id("relative-agent-dir"),
    "pi-sync: the Pi agent directory must be an absolute path, ~, or ~/...",
    { message: messages.message("agentDirRelative") },
  );
}
