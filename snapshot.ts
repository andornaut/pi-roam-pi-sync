// Pi Roam's settings as the server reads them now: the session defaults, the offered models, the picker's filters and
// the compaction thresholds. The filter and compaction plugins are optional: without one, its part is absent.

import { CompactionSettingsKind } from "@andornaut/pi-roam-context-autocompact/contract";
import { ModelFiltersKind } from "@andornaut/pi-roam-model-filter/contract";
import {
  filterModelRows,
  filtersOf,
} from "@andornaut/pi-roam-model-filter/filters";
import {
  type Ctx,
  idOf,
  type KindName,
  type PiRoamPrincipal,
  ThingsList,
  until,
  withTicks,
  type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import {
  type ProviderRows,
  SessionModels,
} from "@earendil-works/pi-roam/v1/providers";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { nearestDefaults } from "@earendil-works/pi-roam/v1/server/sessions";

import type { RoamSnapshot, SyncModel } from "./settings.ts";

const TOKENS_PER_KIB = 1024;

type ServerCtx = Ctx<PiRoamPrincipal>;

/** The one thing of `kind` in Pi, or none when its plugin is away or it is not the only one. */
async function onlyRow(
  kind: { readonly name: KindName },
  pi: WorkspaceId,
  ctx: ServerCtx,
) {
  const list = await ctx.get(ThingsList, {
    workspace: pi,
    kind: kind.name,
    from: "here",
  });
  const watch = await list.list.watch(ctx);
  const { rows } = watch.value;
  await watch.stop();
  return rows.length === 1 ? rows[0] : undefined;
}

async function readFilters(pi: WorkspaceId, ctx: ServerCtx) {
  const row = await onlyRow(ModelFiltersKind, pi, ctx);
  const thing = row === undefined ? undefined : idOf(ModelFiltersKind, row);
  if (thing === undefined) {
    return undefined;
  }
  const ref = await ctx.get(ModelFiltersKind.contract, {
    workspace: pi,
    thing,
  });
  const filters = withTicks(ref, "read")?.filters.value;
  return filters === undefined ? undefined : filtersOf({ filters });
}

async function readThresholds(pi: WorkspaceId, ctx: ServerCtx) {
  const row = await onlyRow(CompactionSettingsKind, pi, ctx);
  const thing =
    row === undefined ? undefined : idOf(CompactionSettingsKind, row);
  if (thing === undefined) {
    return undefined;
  }
  const read = withTicks(
    await ctx.get(CompactionSettingsKind.contract, { workspace: pi, thing }),
    "read",
  );
  return read === undefined
    ? undefined
    : {
        softTargetTokens: read.backgroundKiB.value * TOKENS_PER_KIB,
        hardTargetTokens: read.blockingKiB.value * TOKENS_PER_KIB,
      };
}

/** The settings now. Waits until every offered provider has its models, so a list is never written half read. */
export async function readSnapshot(ctx: ServerCtx): Promise<RoamSnapshot> {
  const pi = await (await ctx.get(Things, {})).pi({}, ctx);
  const offered = withTicks(
    await ctx.get(SessionModels, { workspace: pi, agents: "new" }),
    "worker",
  );
  if (offered === undefined) {
    throw new Error("Pi Roam does not give the server its model list");
  }
  await until(offered.complete, (complete) => complete, ctx);
  const rows = await offered.list({}, ctx);

  // A row names its provider by its thing's id. The models' definitions carry the id that Pi uses too.
  const types = new Map<string, string>();
  await Promise.all(
    rows.map(async ({ models, provider }) => {
      const [first] = models;
      if (first === undefined) {
        return;
      }
      const definition = await offered.definition(
        { provider, model: first.model },
        ctx,
      );
      const { provider: type } = definition as { readonly provider?: unknown };
      if (typeof type === "string") {
        types.set(provider, type);
      }
    }),
  );
  const modelsOf = (from: readonly ProviderRows[]): SyncModel[] =>
    from.flatMap(({ models, provider }) => {
      const type = types.get(provider);
      return type === undefined
        ? []
        : models.map(({ contextWindow, model }) => ({
            provider: type,
            model,
            contextWindow,
          }));
    });

  const { model } = await nearestDefaults(pi, ctx);
  const defaultType = model === null ? undefined : types.get(model.provider);
  const filters = await readFilters(pi, ctx);
  const thresholds = await readThresholds(pi, ctx);
  return {
    models: modelsOf(rows),
    ...(model !== null &&
      defaultType !== undefined && {
        defaultModel: {
          provider: defaultType,
          model: model.model,
          thinking: model.thinking,
        },
      }),
    ...(filters !== undefined && {
      visible: modelsOf(filterModelRows(rows, filters, null)),
    }),
    ...(thresholds !== undefined && { thresholds }),
  };
}
