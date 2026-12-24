// Pi Roam's settings as the server reads them now: Pi sync's destination, the session defaults, the offered models,
// the picker's filters and the compaction thresholds. The filter and compaction plugins are optional: without one,
// its part is absent.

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
  type ModelProvider,
  type ProviderRows,
  SessionModels,
} from "@earendil-works/pi-roam/v1/providers";
import {
  type InterfaceHolder,
  Things,
} from "@earendil-works/pi-roam/v1/server";
import { SessionDefaultsKind } from "@earendil-works/pi-roam/v1/sessions";

import type { Follow } from "./changes.ts";
import { PiSyncSettingsKind } from "./contract.ts";
import type { RoamSnapshot, SyncModel } from "./settings.ts";

const TOKENS_PER_KIB = 1024;

type ServerCtx = Ctx<PiRoamPrincipal>;

/** How a snapshot is read: a model provider held by its interface, and the changes of every value noted. */
export type Reading = {
  readonly asProvider: InterfaceHolder<typeof ModelProvider>;
  readonly follow: Follow;
};

/** The one thing of `kind` in Pi, or none when its plugin is away or it is not the only one. */
async function onlyRow(
  kind: { readonly name: KindName },
  pi: WorkspaceId,
  follow: Follow,
  ctx: ServerCtx,
) {
  const list = await ctx.get(ThingsList, {
    workspace: pi,
    kind: kind.name,
    from: "here",
  });
  const { rows } = await follow(list.list, ctx);
  return rows.length === 1 ? rows[0] : undefined;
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

async function readDefaultModel(
  pi: WorkspaceId,
  follow: Follow,
  ctx: ServerCtx,
) {
  const row = await onlyRow(SessionDefaultsKind, pi, follow, ctx);
  const thing = row === undefined ? undefined : idOf(SessionDefaultsKind, row);
  if (thing === undefined) {
    return undefined;
  }
  const read = withTicks(
    await ctx.get(SessionDefaultsKind.contract, { workspace: pi, thing }),
    "read",
  );
  return read === undefined
    ? undefined
    : ((await follow(read.defaults, ctx)).model ?? undefined);
}

async function readFilters(pi: WorkspaceId, follow: Follow, ctx: ServerCtx) {
  const row = await onlyRow(ModelFiltersKind, pi, follow, ctx);
  const thing = row === undefined ? undefined : idOf(ModelFiltersKind, row);
  if (thing === undefined) {
    return undefined;
  }
  const read = withTicks(
    await ctx.get(ModelFiltersKind.contract, { workspace: pi, thing }),
    "read",
  );
  return read === undefined
    ? undefined
    : filtersOf({ filters: await follow(read.filters, ctx) });
}

async function readThresholds(pi: WorkspaceId, follow: Follow, ctx: ServerCtx) {
  const row = await onlyRow(CompactionSettingsKind, pi, follow, ctx);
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
        softTargetTokens:
          (await follow(read.backgroundKiB, ctx)) * TOKENS_PER_KIB,
        hardTargetTokens:
          (await follow(read.blockingKiB, ctx)) * TOKENS_PER_KIB,
      };
}

/** The settings now. Waits until every offered provider has its models, so a list is never written half read. */
export async function readSnapshot(
  { asProvider, follow }: Reading,
  ctx: ServerCtx,
): Promise<RoamSnapshot> {
  const pi = await (await ctx.get(Things, {})).pi({}, ctx);
  const offered = withTicks(
    await ctx.get(SessionModels, { workspace: pi, agents: "new" }),
    "worker",
  );
  if (offered === undefined) {
    throw new Error("Pi Roam does not give the server its model list");
  }
  await until(offered.complete, (complete) => complete, ctx);
  const listed = await follow(offered.listed, ctx);
  // Followed before the rows are read, so no change of a provider's models falls between.
  await Promise.all(
    listed.rows.map(async ({ provider }) => {
      const held = await asProvider({ workspace: pi, thing: provider }, ctx);
      await follow(held.models, ctx);
    }),
  );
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

  const agentDir = await readAgentDir(pi, follow, ctx);
  const model = await readDefaultModel(pi, follow, ctx);
  const filters = await readFilters(pi, follow, ctx);
  const thresholds = await readThresholds(pi, follow, ctx);
  const defaultType =
    model === undefined ? undefined : types.get(model.provider);
  return {
    ...(agentDir !== undefined && { agentDir }),
    models: modelsOf(rows),
    ...(model !== undefined &&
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
