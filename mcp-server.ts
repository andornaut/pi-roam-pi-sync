// Event-based MCP sync. Every failure is value-free; only a server name and a fixed reason may be reported.
import { dirname } from "node:path";

import {
  type Context,
  contribute,
  type FacetHost,
  type PiRoamPrincipal,
  reportError,
  sleep,
} from "@earendil-works/pi-roam/v1";
import {
  ConfigFiles,
  ServerRuntime,
  ThingKinds,
} from "@earendil-works/pi-roam/v1/server";

import { followed, watchFile } from "./changes.ts";
import { changeMcpFile, McpFileError, mcpPath } from "./mcp-file.ts";
import { McpOwnershipStore, serveMcpOwnership } from "./mcp-ownership.ts";
import { McpFormatError, type McpNote, mergeMcpFile } from "./mcp-settings.ts";
import { InvalidMcpNameError, readMcpSnapshot } from "./mcp-source.ts";
import { piSyncPlugin } from "./plugin.ts";

const SETTLE_MS = 250;

type Issue = {
  readonly key: string;
  readonly message: string;
  readonly reason: string;
};

function noteIssue(note: McpNote): Issue {
  if (note.reason === "sign-in-required") {
    return {
      key: `sign-in:${note.name}`,
      message:
        `andornaut.pi-sync: MCP server ${note.name} was not written because ` +
        "Pi Roam holds its sign-in and Pi has no entry",
      reason: "sign-in required",
    };
  }
  return {
    key: `conflict:${note.name}`,
    message: `andornaut.pi-sync: MCP server ${note.name} was left unchanged because its Pi transport differs`,
    reason: "transport differs",
  };
}

function errorIssue(error: unknown): Issue {
  if (error instanceof InvalidMcpNameError) {
    return {
      key: `invalid-name:${error.serverName}`,
      message: `andornaut.pi-sync: MCP server ${error.serverName} has an invalid destination name; nothing was written`,
      reason: "invalid MCP destination name",
    };
  }
  if (error instanceof McpFormatError) {
    return {
      key: "malformed",
      message:
        "andornaut.pi-sync: Pi's mcp.json is malformed; nothing was written",
      reason: "malformed MCP file",
    };
  }
  if (error instanceof McpFileError) {
    return {
      key: `file-${error.operation}`,
      message: `andornaut.pi-sync: MCP file ${error.operation} failed; the file was not updated`,
      reason: `MCP file ${error.operation} failed`,
    };
  }
  return {
    key: "read",
    message:
      "andornaut.pi-sync: MCP settings could not be read; nothing was written",
    reason: "MCP read failed",
  };
}

export function serveMcpSync(host: FacetHost<PiRoamPrincipal>): void {
  serveMcpOwnership(host);
  contribute(host, piSyncPlugin.id("mcp-sync"), (self) => {
    const runtime = self.registry(ServerRuntime);
    const configFiles = self.registry(ConfigFiles);
    const kinds = self.registry(ThingKinds);
    const ownership = self.get(McpOwnershipStore, {});
    let closeFollows = () => {};
    let wake = () => {};
    let watchedPath: string | undefined;
    let configDetach: (() => void) | undefined;
    // Only a complete nonempty snapshot with an owned entry confirms a later empty list as removal.
    let canConfirmEmpty = false;
    let confirmedPath: string | undefined;
    let stopWatching: AbortController | undefined;
    let activeIssues = new Set<string>();

    const reportIssues = (
      issues: readonly Issue[],
      complete: boolean,
      ctx: Context,
    ) => {
      for (const issue of issues) {
        if (!activeIssues.has(issue.key)) {
          reportError(issue.message, new Error(issue.reason), ctx);
        }
      }
      if (complete) {
        activeIssues = new Set(issues.map(({ key }) => key));
      } else {
        for (const issue of issues) {
          activeIssues.add(issue.key);
        }
      }
    };

    const watch = (path: string, ctx: Context) => {
      if (watchedPath === path) {
        return;
      }
      stopWatching?.abort();
      stopWatching = undefined;
      watchedPath = undefined;
      const controller = new AbortController();
      const signal =
        ctx.abortSignal === undefined
          ? controller.signal
          : AbortSignal.any([ctx.abortSignal, controller.signal]);
      try {
        watchFile(path, SETTLE_MS, signal, () => wake());
        watchedPath = path;
        stopWatching = controller;
      } catch {
        controller.abort();
        reportIssues([errorIssue(new McpFileError("read"))], false, ctx);
      }
    };

    /* eslint-disable no-await-in-loop, require-atomic-updates -- one loop owns each round. */
    self.onLive(async (ctx) => {
      try {
        while (ctx.abortSignal?.aborted !== true) {
          closeFollows();
          const { changed, changedSinceStart, close, follow, notify } =
            followed();
          closeFollows = close;
          wake = notify;
          try {
            const snapshot = await readMcpSnapshot({
              runtime,
              configFiles,
              kinds,
              follow,
              // A retained attachment from an earlier round wakes this round.
              notify: () => wake(),
              onAttach: (detach) => {
                const previous = configDetach;
                configDetach = detach;
                previous?.();
              },
              changedSinceStart,
              ctx,
            });
            if (snapshot !== undefined) {
              const current = snapshot;
              const path = mcpPath(process.env, current.agentDir);
              if (confirmedPath !== path) {
                canConfirmEmpty = false;
              }
              const emptyConfirmed =
                current.servers.length === 0 && canConfirmEmpty;
              if (current.servers.length > 0 || emptyConfirmed) {
                watch(path, ctx);
                await follow(ownership.revision, ctx);
                const owned = await ownership.names(
                  { agentDir: dirname(path) },
                  ctx,
                );
                const result = await changeMcpFile(path, (text) => {
                  if (
                    changedSinceStart() ||
                    !runtime.value.config.current(
                      "mcp.json",
                      current.generation,
                    )
                  ) {
                    return undefined;
                  }
                  const merge = mergeMcpFile(
                    text,
                    current.servers,
                    owned,
                    emptyConfirmed,
                  );
                  return { text: merge.text, value: merge };
                });
                if (result !== undefined) {
                  await ownership.replace(
                    {
                      agentDir: dirname(path),
                      names: [...result.value.ownedNames],
                    },
                    ctx,
                  );
                  reportIssues(result.value.notes.map(noteIssue), true, ctx);
                  canConfirmEmpty =
                    current.servers.length > 0 &&
                    result.value.ownedNames.length > 0;
                  confirmedPath = path;
                }
              }
            }
          } catch (error) {
            reportIssues([errorIssue(error)], false, ctx);
          }
          await changed(ctx);
          await sleep(SETTLE_MS, ctx);
        }
      } finally {
        closeFollows();
        configDetach?.();
      }
    });
    /* eslint-enable no-await-in-loop, require-atomic-updates */
  });
}
