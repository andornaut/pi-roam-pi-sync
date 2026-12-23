// The sync on the server. It reads Pi Roam's settings at its start and after each change of them, and writes Pi's file
// when they differ. A change of Pi's file itself is checked against the settings last read. Nothing runs in between.

import {
  type Context,
  contribute,
  defineFacet,
  reportError,
  sleep,
} from "@earendil-works/pi-roam/v1";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { ServerRuntime, thingAs } from "@earendil-works/pi-roam/v1/server";

import { followed, watchFile } from "./changes.ts";
import { piSyncPlugin } from "./plugin.ts";
import { type RoamSnapshot, updatedText } from "./settings.ts";
import { changeSettings, settingsPath } from "./settings-file.ts";
import { readSnapshot } from "./snapshot.ts";

/** How long changes are gathered: one action may change several values. */
const SETTLE_MS = 250;
/** The wait after a failed read, which may have followed nothing that could start the next one. */
const RETRY_MS = 60_000;

export default defineFacet((host) => {
  contribute(host, piSyncPlugin.id("sync"), (self) => {
    const runtime = self.registry(ServerRuntime);
    const asProvider = thingAs(self, ModelProvider);
    let latest: RoamSnapshot | undefined;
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
    const write = async (roam: RoamSnapshot, ctx: Context) => {
      try {
        await changeSettings(settingsPath(), (text) => updatedText(text, roam));
        reported = "";
      } catch (error) {
        report(error, ctx);
      }
    };
    /** Reads and writes the settings once, then waits for a change of anything it read. */
    const round = async (ctx: Context) => {
      try {
        await runtime.value.host.root(async (server) => {
          const { changed, follow } = followed();
          latest = await readSnapshot({ asProvider, follow }, server);
          await write(latest, ctx);
          await changed(server);
        }, ctx);
        await sleep(SETTLE_MS, ctx);
      } catch (error) {
        report(error, ctx);
        if (ctx.abortSignal?.aborted !== true) {
          await sleep(RETRY_MS, ctx);
        }
      }
    };
    self.onLive(async (ctx) => {
      try {
        watchFile(settingsPath(), SETTLE_MS, ctx.abortSignal, () => {
          if (latest !== undefined) {
            void write(latest, ctx);
          }
        });
      } catch (error) {
        report(error, ctx);
      }
      while (ctx.abortSignal?.aborted !== true) {
        // eslint-disable-next-line no-await-in-loop -- each round waits for the change that starts the next one
        await round(ctx);
      }
    });
  });
});
