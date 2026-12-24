// What Pi's settings.json should hold for a snapshot of Pi Roam's settings. Pure: no file and no Pi Roam object.

import {
  policyForContext,
  type PolicyThresholds,
} from "@andornaut/pi-roam-context-autocompact/policy";

/** One model with the provider id that Pi knows it by, such as `mistral`. */
export type SyncModel = {
  readonly provider: string;
  readonly model: string;
  readonly contextWindow: number;
};

/** Pi Roam's settings. An absent part is unknown or unset, and leaves Pi's own value as it is. */
export type RoamSnapshot = {
  /** Pi sync's own destination override; empty or absent uses the environment/default. */
  readonly agentDir?: string;
  readonly defaultModel?: {
    readonly provider: string;
    readonly model: string;
    readonly thinking: string;
  };
  /** Every offered model, filtered or not. */
  readonly models: readonly SyncModel[];
  /** The models Pi Roam's picker shows. */
  readonly visible?: readonly SyncModel[];
  readonly thresholds?: PolicyThresholds;
};

type JsonObject = { readonly [key: string]: unknown };

const keyOf = ({ model, provider }: SyncModel) => `${provider}/${model}`;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Pi's per-model compaction settings. Pi compacts only while blocking, so it starts where Pi Roam's background
 * compaction does: the reserve is everything above that point.
 */
function modelOverrides(
  models: readonly SyncModel[],
  thresholds: PolicyThresholds,
): JsonObject {
  const overrides: [string, JsonObject][] = [];
  for (const model of models) {
    const policy = policyForContext(model.contextWindow, thresholds);
    if (policy !== undefined) {
      overrides.push([
        keyOf(model),
        {
          reserveTokens: policy.reserveTokens + policy.backgroundTokens,
          keepRecentTokens: policy.keepRecentTokens,
        },
      ]);
    }
  }
  return Object.fromEntries(overrides.sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** `current`, Pi's settings, with the keys this plugin owns taken from `roam`. Every other key keeps its value. */
export function mergedSettings(
  current: JsonObject,
  roam: RoamSnapshot,
): JsonObject {
  const next: { [key: string]: unknown } = { ...current };
  if (roam.defaultModel !== undefined) {
    next.defaultProvider = roam.defaultModel.provider;
    next.defaultModel = roam.defaultModel.model;
    next.defaultThinkingLevel = roam.defaultModel.thinking;
  }
  // An empty list would mean every model to Pi, the opposite of what the filters say.
  if (roam.visible !== undefined && roam.visible.length > 0) {
    next.enabledModels = [...new Set(roam.visible.map(keyOf))];
  }
  if (roam.thresholds !== undefined && roam.models.length > 0) {
    next.compaction = {
      ...(isObject(current.compaction) ? current.compaction : {}),
      modelOverrides: modelOverrides(roam.models, roam.thresholds),
    };
  }
  return next;
}

/** The new text of settings.json, or none when `text` already says it. Throws when `text` is not a JSON object. */
export function updatedText(
  text: string,
  roam: RoamSnapshot,
): string | undefined {
  const current: unknown = JSON.parse(text);
  if (!isObject(current)) {
    throw new Error("Pi's settings.json does not hold a JSON object");
  }
  const next = mergedSettings(current, roam);
  return JSON.stringify(next) === JSON.stringify(current)
    ? undefined
    : `${JSON.stringify(next, null, 2)}\n`;
}
