// The changes that start another sync: of any value in Pi Roam that was read, and of Pi's files.

import { watch } from "node:fs";
import { basename, dirname } from "node:path";

import {
  awaitWithContext,
  type Context,
  type Ctx,
  type KindName,
  type NativeWatchable,
  type PiRoamPrincipal,
  ThingsList,
  type Watchable,
  type WorkspaceId,
} from "@earendil-works/pi-roam/v1";

/** Reads a value now, and notes that a later change of it matters. */
export type Follow = <T>(
  source: Watchable<T> | NativeWatchable<T>,
  ctx: Context,
) => Promise<T>;

/** The one thing of `kind` in Pi, or none when its plugin is away or it is not the only one. */
export async function onlyRow(
  kind: { readonly name: KindName },
  pi: WorkspaceId,
  follow: Follow,
  ctx: Ctx<PiRoamPrincipal>,
) {
  const list = await ctx.get(ThingsList, {
    workspace: pi,
    kind: kind.name,
    from: "here",
  });
  const { rows } = await follow(list.list, ctx);
  return rows.length === 1 ? rows[0] : undefined;
}

/** A `Follow`, and `changed`, which settles at the first change of anything it read. */
export function followed(): {
  readonly changed: (ctx: Context) => Promise<void>;
  readonly changedSinceStart: () => boolean;
  readonly close: () => void;
  readonly follow: Follow;
  readonly notify: () => void;
} {
  const change = Promise.withResolvers<true>();
  const watches: { stop: () => Promise<unknown> }[] = [];
  let changed = false;
  const notify = () => {
    changed = true;
    change.resolve(true);
  };
  return {
    changed: async (ctx) => {
      await awaitWithContext(change.promise, ctx);
    },
    changedSinceStart: () => changed,
    close: () => {
      for (const watch of watches.splice(0)) {
        void watch.stop().catch(() => {});
      }
    },
    notify,
    follow: async (source, ctx) => {
      const watching = await source.watch(ctx);
      const { value } = watching;
      watches.push(watching);
      // A failure counts too: the next read says what is left.
      watching.start(async () => notify());
      void watching.closed.then(notify);
      return value;
    },
  };
}

/**
 * Calls `changed` `settleMs` after the latest relevant event, until `signal` aborts. Events for `path` or with an
 * unspecified filename are relevant. It watches the folder, so a file that is replaced or made later counts. Throws
 * when there is no folder. `onFailure` runs once when the watcher errors or closes without an abort; the returned
 * watcher lets the caller close it.
 */
export function watchFile(
  path: string,
  settleMs: number,
  signal: AbortSignal | undefined,
  changed: () => void,
  onFailure: () => void,
): ReturnType<typeof watch> {
  let timer: NodeJS.Timeout | undefined;
  let failed = false;
  const fail = () => {
    if (failed || signal?.aborted === true) {
      return;
    }
    failed = true;
    clearTimeout(timer);
    onFailure();
  };
  const watcher = watch(
    dirname(path),
    { persistent: false, ...(signal !== undefined && { signal }) },
    (_event, name) => {
      if (name === null || name === basename(path)) {
        clearTimeout(timer);
        timer = setTimeout(changed, settleMs);
      }
    },
  );
  watcher.on("close", () => {
    clearTimeout(timer);
    fail();
  });
  watcher.on("error", () => {
    fail();
    watcher.close();
  });
  return watcher;
}
