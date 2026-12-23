// The changes that start another sync: of any value in Pi Roam that was read, and of Pi's settings file.

import { watch } from "node:fs";
import { basename, dirname } from "node:path";

import {
  awaitWithContext,
  type Context,
  type Watchable,
} from "@earendil-works/pi-roam/v1";

/** Reads a value now, and notes that a later change of it matters. */
export type Follow = <T>(source: Watchable<T>, ctx: Context) => Promise<T>;

/** A `Follow`, and `changed`, which settles at the first change of anything it read. */
export function followed(): {
  readonly changed: (ctx: Context) => Promise<void>;
  readonly follow: Follow;
} {
  const change = Promise.withResolvers<true>();
  return {
    changed: async (ctx) => {
      await awaitWithContext(change.promise, ctx);
    },
    follow: async (source, ctx) => {
      const watching = await source.watch(ctx);
      const { value } = watching;
      // A failure counts too: the next read says what is left.
      watching.start(async () => change.resolve(true));
      void watching.closed.then(() => change.resolve(true));
      return value;
    },
  };
}

/**
 * Calls `changed` once the file at `path` has been still for `settleMs` after a change, until `signal` aborts. It
 * watches the folder, so a file that is replaced or made later counts. Throws when there is no folder.
 */
export function watchFile(
  path: string,
  settleMs: number,
  signal: AbortSignal | undefined,
  changed: () => void,
): void {
  let timer: NodeJS.Timeout | undefined;
  const watcher = watch(
    dirname(path),
    { persistent: false, ...(signal !== undefined && { signal }) },
    (_event, name) => {
      if (name === basename(path)) {
        clearTimeout(timer);
        timer = setTimeout(changed, settleMs);
      }
    },
  );
  watcher.on("close", () => clearTimeout(timer));
  // The folder going away ends the watch; the next start of the plugin watches again.
  watcher.on("error", () => watcher.close());
}
