// The rule for the configured Pi agent directory: Pi and Pi Roam must resolve it alike from any working directory.
import { isAbsolute } from "node:path";

import {
  type Ctx,
  idOf,
  type PiRoamPrincipal,
  PluginError,
  withTicks,
  type WorkspaceId,
} from "@earendil-works/pi-roam/v1";

import { type Follow, onlyRow } from "./changes.ts";
import { PiSyncSettingsKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { piSyncPlugin } from "./plugin.ts";

type ServerCtx = Ctx<PiRoamPrincipal>;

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

export async function readAgentDir(
  pi: WorkspaceId,
  follow: Follow,
  ctx: ServerCtx,
) {
  const row = await onlyRow(PiSyncSettingsKind, pi, follow, ctx);
  const thing = row === undefined ? undefined : idOf(PiSyncSettingsKind, row);
  if (thing === undefined) {
    return undefined;
  }
  const read = withTicks(
    await ctx.get(PiSyncSettingsKind.contract, { workspace: pi, thing }),
    "read",
  );
  return read === undefined ? undefined : await follow(read.agentDir, ctx);
}
