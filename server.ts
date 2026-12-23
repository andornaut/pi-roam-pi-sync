// The sync on the server: every 30 seconds it reads Pi Roam's settings and writes Pi's file when they differ.
import { setInterval } from "node:timers/promises";

import {
  type Context,
  contribute,
  defineFacet,
  reportError,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";

import { piSyncPlugin } from "./plugin.ts";
import { updatedText } from "./settings.ts";
import { changeSettings, settingsPath } from "./settings-file.ts";
import { readSnapshot } from "./snapshot.ts";

const POLL_MS = 30_000;

export default defineFacet((host) => {
  contribute(host, piSyncPlugin.id("sync"), (self) => {
    const runtime = self.registry(ServerRuntime);
    /** The last failure reported, so one that lasts is reported once. */
    let reported = "";
    const sync = async (ctx: Context) => {
      try {
        const roam = await runtime.value.host.root(readSnapshot, ctx);
        await changeSettings(settingsPath(), (text) => updatedText(text, roam));
        reported = "";
      } catch (error) {
        const failure = String(error);
        if (ctx.abortSignal?.aborted === true || failure === reported) {
          return;
        }
        reportError(
          "andornaut.pi-sync: Pi's settings were not synced",
          error,
          ctx,
        );
        reported = failure;
      }
    };
    self.onLive(async (ctx) => {
      await sync(ctx);
      const signal = ctx.abortSignal;
      const ticks = setInterval(POLL_MS, sync, { signal });
      try {
        for await (const tick of ticks) {
          await tick(ctx);
        }
      } catch (error) {
        // The interval ends by throwing when the plugin stops.
        if (signal?.aborted !== true) {
          throw error;
        }
      }
    });
  });
});
