// The sync on the server. It reads Pi Roam's settings at its start and after each change of them, and writes Pi's file
// when they differ. A change of Pi's file itself is checked against the settings last read. Nothing runs in between.

import {
  type Context,
  contribute,
  type Ctx,
  defineFacet,
  type PiRoamPrincipal,
  reportError,
  sleep,
  ThingsList,
} from "@earendil-works/pi-roam/v1";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import {
  ServerRuntime,
  thingAs,
  Things,
  thingServer,
} from "@earendil-works/pi-roam/v1/server";

import { checkedAgentDir } from "./agent-dir.ts";
import { followed, watchFile } from "./changes.ts";
import {
  PiSyncSettingsKind,
  PiSyncSettingsValue,
  SETTINGS_NAME,
} from "./contract.ts";
import { serveMcpSync } from "./mcp-server.ts";
import { piSyncPlugin } from "./plugin.ts";
import { type RoamSnapshot, updatedText } from "./settings.ts";
import { changeSettings, settingsPath } from "./settings-file.ts";
import { readSnapshot } from "./snapshot.ts";

/** How long changes are gathered: one action may change several values. */
const SETTLE_MS = 250;
/** The wait after a failed read, which may have followed nothing that could start the next one. */
const RETRY_MS = 60_000;
const PREVIOUS_SETTINGS_NAME = "Pi sync settings";

class SettingsWatcherError extends Error {
  constructor() {
    super("settings watcher failed");
    this.name = "SettingsWatcherError";
  }
}

type ServerCtx = Ctx<PiRoamPrincipal>;

const DEFAULT_SETTINGS: PiSyncSettingsValue = { agentDir: "" };
const SettingsValue = piSyncPlugin.thingValue(PiSyncSettingsKind, "value", {
  version: 1,
  schema: PiSyncSettingsValue,
  empty: DEFAULT_SETTINGS,
});

/**
 * Rename only the original seeded label, preserving any customized name.
 * False retries when no singleton is visible.
 */
async function renameSettingsThing(ctx: ServerCtx): Promise<boolean> {
  const things = await ctx.get(Things, {});
  const pi = await things.pi({}, ctx);
  const list = await ctx.get(ThingsList, {
    workspace: pi,
    kind: PiSyncSettingsKind.name,
    from: "here",
  });
  const watching = await list.list.watch(ctx);
  const { rows } = watching.value;
  await watching.stop();
  const row = rows.length === 1 ? rows[0] : undefined;
  if (row === undefined) {
    return false;
  }
  if (row.name === PREVIOUS_SETTINGS_NAME) {
    await things.rename({ thing: row.thing, name: SETTINGS_NAME }, ctx);
  }
  return true;
}

export default defineFacet((host) => {
  serveMcpSync(host);
  thingServer(host, PiSyncSettingsKind, {
    values: [SettingsValue],
    implement: ({ self, thing }) => {
      const value = SettingsValue.at(self, thing);
      const stored = value.value;
      return {
        agentDir: () => self.derive([stored], ([now]) => now.agentDir),
        configure: async (change, ctx) => {
          const agentDir =
            change.agentDir === undefined
              ? undefined
              : checkedAgentDir(change.agentDir);
          let written = { ...DEFAULT_SETTINGS };
          await value.update((now) => {
            written = { agentDir: agentDir ?? now.agentDir };
            return written;
          }, ctx);
          return written;
        },
      };
    },
    making: async ({ input, thing }, ctx) => {
      await SettingsValue.start(
        thing,
        { agentDir: checkedAgentDir(input.agentDir ?? "") },
        ctx,
      );
    },
  });

  contribute(host, piSyncPlugin.id("sync"), (self) => {
    const runtime = self.registry(ServerRuntime);
    const asProvider = thingAs(self, ModelProvider);
    let nameChecked = false;
    let latest: RoamSnapshot | undefined;
    let watchedPath: string | undefined;
    let stopWatching: AbortController | undefined;
    let watchFailure: SettingsWatcherError | undefined;
    let wake = () => {};
    let watcherReported = false;
    /** The last failure reported, so one that lasts is reported once. */
    let reported = "";
    const report = (error: unknown, ctx: Context) => {
      const failure = String(error);
      if (ctx.abortSignal?.aborted !== true && failure !== reported) {
        reported = failure;
        reportError(
          "andornaut.pi-sync: Pi's settings were not synced",
          error,
          ctx,
        );
      }
    };
    const reportWatcher = (ctx: Context) => {
      if (ctx.abortSignal?.aborted !== true && !watcherReported) {
        watcherReported = true;
        reportError(
          "andornaut.pi-sync: Pi's settings watcher failed",
          new Error("settings watcher failed"),
          ctx,
        );
      }
    };
    const pathFor = (roam: RoamSnapshot) =>
      settingsPath(process.env, roam.agentDir);
    const write = async (roam: RoamSnapshot, ctx: Context) => {
      try {
        await changeSettings(pathFor(roam), (text) => updatedText(text, roam));
        reported = "";
      } catch (error) {
        report(error, ctx);
      }
    };
    /** Watch the selected file, replacing the watcher when the directory setting changes. */
    const watch = (path: string, ctx: Context, onFailure: () => void) => {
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
        watchFile(
          path,
          SETTLE_MS,
          signal,
          () => {
            if (latest !== undefined) {
              void write(latest, ctx);
            }
          },
          () => {
            if (stopWatching !== controller) {
              return;
            }
            controller.abort();
            watchedPath = undefined;
            stopWatching = undefined;
            onFailure();
          },
        );
        watchedPath = path;
        stopWatching = controller;
        watcherReported = false;
      } catch {
        controller.abort();
        watchedPath = undefined;
        stopWatching = undefined;
        throw new SettingsWatcherError();
      }
    };
    /** Reads and writes the settings once, then waits for a change of anything it read. */
    const round = async (ctx: Context) => {
      try {
        const pendingFailure = watchFailure;
        watchFailure = undefined;
        if (pendingFailure !== undefined) {
          reportWatcher(ctx);
        }
        await runtime.value.host.root(async (server) => {
          if (!nameChecked) {
            // eslint-disable-next-line require-atomic-updates -- only this onLive loop checks and sets nameChecked
            nameChecked = await renameSettingsThing(server);
          }
          const { changed, follow, notify } = followed();
          wake = notify;
          const failWatcher = () => {
            const failure = new SettingsWatcherError();
            watchFailure = failure;
            reportWatcher(ctx);
            wake();
          };
          const current = await readSnapshot({ asProvider, follow }, server);
          if (watchFailure !== undefined) {
            throw watchFailure;
          }
          latest = current;
          watch(pathFor(current), ctx, failWatcher);
          if (watchFailure !== undefined) {
            throw watchFailure;
          }
          await write(current, ctx);
          if (watchFailure !== undefined) {
            throw watchFailure;
          }
          await changed(server);
          if (watchFailure !== undefined) {
            throw watchFailure;
          }
        }, ctx);
        await sleep(SETTLE_MS, ctx);
      } catch (error) {
        if (watchFailure === error) {
          watchFailure = undefined;
        }
        if (error instanceof SettingsWatcherError) {
          reportWatcher(ctx);
        } else {
          report(error, ctx);
        }
        if (ctx.abortSignal?.aborted !== true) {
          await sleep(RETRY_MS, ctx);
        }
      }
    };
    self.onLive(async (ctx) => {
      while (ctx.abortSignal?.aborted !== true) {
        // eslint-disable-next-line no-await-in-loop -- each round waits for the change that starts the next one
        await round(ctx);
      }
    });
  });
});
